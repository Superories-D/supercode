import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Scheduler } from "../src/core/scheduler";
import { Store } from "../src/core/store";
import { reconcileModelQuotaFailures } from "../src/core/quota";
import { taskPrompt } from "../src/core/completion";
import type { Outcome, Worker, WorkerContext } from "../src/core/worker";
import type { Account, NewJob, Quota } from "../src/shared/types";

class FakeWorker extends EventEmitter implements Worker {
  submitted = "";
  steer = vi.fn(async () => {});
  agentControl = vi.fn(async () => ({}));
  operation = vi.fn(async () => ({}));
  settle!: (o: Outcome) => void;
  done = new Promise<Outcome>((resolve) => {
    this.settle = resolve;
  });
  started = false;
  constructor(public ctx: WorkerContext) {
    super();
  }
  async start() {
    this.submitted = taskPrompt(this.ctx);
    await this.ctx.checkpoint(this.ctx.job.threadId || "thread-1", this.ctx.job.turnId ?? "turn-1");
    this.started = true;
  }
  async stop() {
    this.settle({ kind: "interrupted" });
  }
  async close() {}
  async quota() {
    return {};
  }
  respond() {}
}

const codexQuota = (usedPercent = 10, resetsAt = Date.now() + 60_000): Quota => ({
  limitId: "codex",
  primary: { usedPercent, windowDurationMins: 300, resetsAt },
  secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: Date.now() + 7 * 86_400_000 },
  observedAt: Date.now(),
  reached: false,
});

const geminiQuotas = (usedByModel: Record<string, number>, resetsAt = Date.now() + 60_000): Record<string, Quota> => {
  const out: Record<string, Quota> = {};
  for (const [model, usedPercent] of Object.entries(usedByModel)) {
    out[`gemini:${model}`] = {
      limitId: `gemini:${model}`,
      primary: { usedPercent, windowDurationMins: null, resetsAt },
      secondary: null,
      observedAt: Date.now(),
      reached: usedPercent >= 100,
    };
  }
  return out;
};

function makeCodexAccount(id: string): Account {
  return {
    provider: "codex",
    id,
    identity: id,
    label: id.toUpperCase(),
    email: `${id}@example.test`,
    plan: "plus",
    enabled: true,
    status: "ready",
    quotas: { codex: codexQuota(10) },
    blockedUntil: null,
    failureCount: 0,
  };
}

function makeGeminiAccount(id: string, models = ["model-x", "model-y"]): Account {
  return {
    provider: "gemini",
    id,
    identity: id,
    label: id.toUpperCase(),
    email: `${id}@example.test`,
    plan: "free",
    enabled: true,
    status: "ready",
    quotas: geminiQuotas(Object.fromEntries(models.map((m) => [m, 10]))),
    blockedUntil: null,
    failureCount: 0,
    modelAccess: { ids: models, observedAt: Date.now(), complete: true },
  };
}

const baseInput: NewJob = {
  title: "Priority test",
  prompt: "Run task",
  cwd: "",
  mode: "cli",
  model: "model-x",
  effort: "",
  bucket: "codex",
  approvalPolicy: "on-request",
  sandbox: "workspaceWrite",
};

const until = async (fn: () => boolean | Promise<boolean>) => {
  try { await vi.waitFor(async () => expect(await fn()).toBe(true), { timeout: 5000, interval: 5 }); } catch(e) { throw new Error(String(fn) + JSON.stringify(store.data.jobs.map(j=>({state:j.state,stage:j.stage,error:j.lastError,model:j.model,account:j.accountId}))), {cause:e}); }
};

let root: string;
let store: Store;
let scheduler: Scheduler;
let workers: FakeWorker[];
let mockCodexInspect: Record<string, Quota>;
let mockGeminiInspect: Record<string, Record<string, Quota>>;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-priority-"));
  store = new Store(root);
  await store.load();
  workers = [];
  mockCodexInspect = {};
  mockGeminiInspect = {};
  const accounts = {
    busy: new Set<string>(),
    inspect: vi.fn(async (id: string) => {
      const a = store.data.accounts.find((x) => x.id === id)!;
      const now = Date.now();
      if (a.provider === "gemini") {
        const fresh = mockGeminiInspect[id] ?? structuredClone(a.quotas);
        for (const q of Object.values(fresh)) q.observedAt = now;
        reconcileModelQuotaFailures(a, "gemini:", (key) => fresh[key], now);
        a.quotas = fresh;
        return { auth: { tokens: {access_token: "synthetic"}, provider: "gemini", gemini: { access_token: "synthetic", refresh_token: "synthetic", project_id: "test-project" } }, quotas: a.quotas, models: [] };
      }
      const nextCodex = mockCodexInspect[id] ? structuredClone(mockCodexInspect[id]) : structuredClone(a.quotas.codex);
      nextCodex.observedAt = now;
      reconcileModelQuotaFailures(a, "codex:", () => nextCodex, now);
      a.quotas = { codex: nextCodex };
      return { auth: { tokens: { access_token: "synthetic" } }, quotas: a.quotas, models: [] };
    }),
    cancelLogin: async () => {},
  };
  const factory = (ctx: WorkerContext) => {
    const w = new FakeWorker(ctx);
    workers.push(w);
    return w;
  };
  scheduler = new Scheduler(store, accounts as any, { cli: factory, desktop: factory });
  scheduler.runtimeReady = () => true;
});

afterEach(async () => {
  for (const w of workers) w.settle({ kind: "interrupted" });
  await scheduler.shutdown();
  await fs.rm(root, { recursive: true, force: true });
});

async function resumeAfterQuota(job: {id: string}, workerCount: number) {
  await (scheduler as any).active.get(job.id).done;
  await (scheduler as any).tickInFlight;
  await (scheduler as any).tick();
  expect(job).toMatchObject({state: "paused", stopIntent: "pause", rotations: 0});
  expect(workers).toHaveLength(workerCount);
  await scheduler.control(job.id, "resume");
  await (scheduler as any).tick();
}

describe("fixed A -> B -> C account priority and per-model isolation", () => {
  it("routes Codex jobs in configured A -> B -> C order per model, keeps model Y on A when X fails, and waits without model substitution", async () => {
    store.data.accounts = [makeCodexAccount("a"), makeCodexAccount("b"), makeCodexAccount("c")];
    store.data.settings.retrySeconds = 60;
    // Global safety-block preservation is checked after the first worker starts.

    const jobX = await scheduler.add({ ...baseInput, cwd: root, provider: "codex", bucket: "codex", model: "model-x", interactive: true });
    await until(() => workers[0]?.started);
    expect(workers[0].ctx.job.accountId).toBe("a");

    // A hits quota on model-x (preserve pre-existing future blockedUntil if present).
    store.data.accounts[0].blockedUntil = Date.now() + 200;
    const preservedBlock = store.data.accounts[0].blockedUntil;
    mockCodexInspect.a = store.data.accounts[0].quotas.codex;
    workers[0].settle({ kind: "quota", error: "usage limit" });
    await resumeAfterQuota(jobX, 1);
    await until(() => workers[1]?.started);
    expect(workers[1].ctx.job.accountId).toBe("b");
    expect(store.data.accounts[0].blockedUntil).toBe(preservedBlock);
    store.data.accounts[0].blockedUntil = null;

    // Sibling model-y MUST still select A first (not poisoned by model-x failure).
    const jobY = await scheduler.add({ ...baseInput, cwd: root, provider: "codex", bucket: "codex", model: "model-y", interactive: true });
    await until(() => workers[2]?.started);
    expect(workers[2].ctx.job.accountId).toBe("a");

    // B hits quota on model-x -> explicit resume selects C (never touching jobX.model).
    workers[1].settle({ kind: "quota", error: "usage limit" });
    await resumeAfterQuota(jobX, 3);
    await until(() => workers[3]?.started);
    expect(workers[3].ctx.job.accountId).toBe("c");
    expect(jobX.model).toBe("model-x");

    // C also hits quota on model-x -> ALL accounts exhausted => waiting with clear quota message & unchanged model.
    workers[3].settle({ kind: "quota", error: "usage limit" });
    await resumeAfterQuota(jobX, 4);
    await until(() => jobX.state === "waiting" && jobX.stage === "当前没有可用额度");
    expect(jobX.model).toBe("model-x");
    expect(jobX.waitingFor).toBeUndefined();
    expect(jobX.lastError).toContain("当前没有可用额度");
    expect(jobX.lastError).toContain("model-x");
    expect(workers).toHaveLength(4);

    // Persisted modelQuotaFailures survive Store reload; unchanged quota inspect does NOT clear A.
    const reloaded = new Store(root);
    await reloaded.load();
    expect(reloaded.data.accounts[0].modelQuotaFailures?.["codex:model-x"]).toBeDefined();
    await scheduler.accounts.inspect("a");
    await (scheduler as any).tickInFlight;
    for (const pending of store.data.jobs) pending.nextWakeAt = 0;
    await (scheduler as any).tick();
    expect(workers).toHaveLength(4);

    // Active Y worker on A reports unchanged usage -> model-x remains cooldown-blocked.
    workers[2].emit("quota", { codex: { ...store.data.accounts[0].quotas.codex, observedAt: Date.now() } });
    await (scheduler as any).tickInFlight;
    for (const pending of store.data.jobs) pending.nextWakeAt = 0;
    await (scheduler as any).tick();
    expect(workers).toHaveLength(4);

    // Active Y worker on A receives meaningful recovered quota (usedPercent drops 10 -> 0) -> immediately clears codex:model-x!
    workers[2].emit("quota", { codex: codexQuota(0, Date.now() + 300_000) });
    await (scheduler as any).tickInFlight;
    for (const pending of store.data.jobs) pending.nextWakeAt = 0;
    await (scheduler as any).tick();
    await until(() => workers[4]?.started);
    expect(workers[4].ctx.job.id).toBe(jobX.id);
    expect(workers[4].ctx.job.accountId).toBe("a");
    expect(jobX.lastError).toBeUndefined();

    workers[2].settle({ kind: "completed" });
    workers[4].settle({ kind: "completed" });
    await until(() => jobX.state === "completed" && jobY.state === "completed");
  });

  it("distinguishes busy accounts from all-exhausted quota waits", async () => {
    store.data.accounts = [makeCodexAccount("a"), makeCodexAccount("b")];
    // Exhaust model-x on A only, while B is temporarily busy.
    (scheduler as any).accounts.busy.add("b");
    store.data.accounts[0].modelQuotaFailures = {
      "codex:model-x": { until: Date.now() + 60_000, observedAt: Date.now(), snapshot: store.data.accounts[0].quotas.codex },
    };

    const blockedByBusy = await scheduler.add({ ...baseInput, cwd: root, provider: "codex", bucket: "codex", model: "model-x", interactive: true });
    await until(() => blockedByBusy.state === "waiting");
    expect(blockedByBusy.stage).toBe("等待可用账户");
    expect(blockedByBusy.lastError).toBeUndefined();

    (scheduler as any).accounts.busy.delete("b");
    store.data.accounts[1].modelQuotaFailures = {
      "codex:model-x": { until: Date.now() + 60_000, observedAt: Date.now(), snapshot: store.data.accounts[1].quotas.codex },
    };
    await (scheduler as any).tickInFlight;
    for (const pending of store.data.jobs) pending.nextWakeAt = 0;
    await (scheduler as any).tick();
    await until(() => blockedByBusy.stage === "当前没有可用额度");
    expect(blockedByBusy.lastError).toContain("当前没有可用额度");


  });

  it("routes Gemini jobs in configured A -> B -> C order per model, keeps model Y on A, and recovers on fresh inspect", async () => {
    store.data.accounts = [makeGeminiAccount("a"), makeGeminiAccount("b"), makeGeminiAccount("c")];
    store.data.settings.retrySeconds = 60;

    const jobX = await scheduler.add({ ...baseInput, cwd: root, provider: "gemini", bucket: "gemini:model-x", model: "model-x", interactive: true });
    await until(() => workers[0]?.started);
    expect(workers[0].ctx.job.accountId).toBe("a");

    // Exhaust A on model-x -> explicit resume selects B; model-y still runs on A.
    mockGeminiInspect.a = geminiQuotas({ "model-x": 100, "model-y": 10 });
    workers[0].settle({ kind: "quota", error: "429 limit", model: "model-x" });
    await resumeAfterQuota(jobX, 1);
    await until(() => workers[1]?.started);
    expect(workers[1].ctx.job.accountId).toBe("b");

    const jobY = await scheduler.add({ ...baseInput, cwd: root, provider: "gemini", bucket: "gemini:model-y", model: "model-y", interactive: true });
    await until(() => workers[2]?.started);
    expect(workers[2].ctx.job.accountId).toBe("a");

    // Exhaust B and C on model-x -> waits with quota message & preserves requested model.
    mockGeminiInspect.b = geminiQuotas({ "model-x": 100, "model-y": 10 });
    workers[1].settle({ kind: "quota", error: "429 limit", model: "model-x" });
    await resumeAfterQuota(jobX, 3);
    await until(() => workers[3]?.started);
    expect(workers[3].ctx.job.accountId).toBe("c");

    mockGeminiInspect.c = geminiQuotas({ "model-x": 100, "model-y": 10 });
    workers[3].settle({ kind: "quota", error: "429 limit", model: "model-x" });
    await resumeAfterQuota(jobX, 4);
    await until(() => jobX.state === "waiting" && jobX.stage === "当前没有可用额度");
    expect(jobX.model).toBe("model-x");
    expect(jobX.lastError).toContain("当前没有可用额度");

    // Stale/unchanged exhausted inspect keeps A unavailable for model-x.
    await scheduler.accounts.inspect("a");
    await (scheduler as any).tickInFlight;
    for (const pending of store.data.jobs) pending.nextWakeAt = 0;
    await (scheduler as any).tick();
    expect(workers).toHaveLength(4);

    // Fresh non-exhausted inspect on A for model-x restores A first.
    mockGeminiInspect.a = geminiQuotas({ "model-x": 10, "model-y": 10 });
    await scheduler.accounts.inspect("a");
    await (scheduler as any).tickInFlight;
    for (const pending of store.data.jobs) pending.nextWakeAt = 0;
    await (scheduler as any).tick();
    await until(() => workers[4]?.started);
    expect(workers[4].ctx.job.id).toBe(jobX.id);
    expect(workers[4].ctx.job.accountId).toBe("a");

    workers[2].settle({ kind: "completed" });
    workers[4].settle({ kind: "completed" });
    await until(() => jobX.state === "completed" && jobY.state === "completed");
  });
});
