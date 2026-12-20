import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Scheduler } from "../src/core/scheduler";
import { Store } from "../src/core/store";
import { taskPrompt } from "../src/core/completion";
import {
  applyProviderSwitchMutations,
  buildProviderHandoff,
  ensureConversationTranscript,
  findLatestGoalSnapshot,
  formatProviderHandoffPrompt,
  isGoalResumeBlocked,
  validateProviderSwitchTarget,
} from "../src/core/provider-handoff";
import { chatSwitchProviderSchema } from "../src/main/validation";
import type { Account, Job, NewJob, Quota, ThreadGoal } from "../src/shared/types";
import type { Outcome, WorkerAuth, WorkerContext } from "../src/core/worker";

const makeQuota = (limitId: string): Quota => ({
  limitId,
  observedAt: Date.now(),
  reached: false,
  primary: {
    usedPercent: 10,
    windowDurationMins: null,
    resetsAt: Date.now() + 60_000,
  },
  secondary: null,
});

function makeAccount(
  id: string,
  provider: "codex" | "gemini",
  models: string[],
): Account {
  return {
    id,
    provider,
    identity: id,
    label: id,
    email: `${id}@example.test`,
    plan: "test",
    enabled: true,
    status: "ready",
    blockedUntil: null,
    failureCount: 0,
    modelAccess: { ids: models, observedAt: Date.now(), complete: true },
    quotas:
      provider === "codex"
        ? { codex: makeQuota("codex") }
        : Object.fromEntries(
            models.map((m) => [`gemini:${m}`, makeQuota(`gemini:${m}`)]),
          ),
  };
}

class ControlledTestWorker extends EventEmitter {
  settle!: (outcome: Outcome) => void;
  done = new Promise<Outcome>((resolve) => {
    this.settle = resolve;
  });
  auth?: WorkerAuth;
  started = false;
  initialPrompt = "";
  stopBehavior: "interrupt" | "complete" | "fail" = "interrupt";
  operationCalls: Array<{ method: string; params: unknown }> = [];

  constructor(readonly ctx: WorkerContext) {
    super();
  }

  async start(auth: WorkerAuth) {
    this.auth = auth;
    this.initialPrompt = taskPrompt(this.ctx);
    await this.ctx.checkpoint(
      this.ctx.job.threadId || `thread-${randomUUID()}`,
      `turn-${randomUUID()}`,
      true,
    );
    this.started = true;
  }

  async stop() {
    if (this.stopBehavior === "fail") {
      throw new Error("stop unconfirmed");
    }
    if (this.stopBehavior === "complete") {
      this.settle({ kind: "completed" });
      return;
    }
    this.settle({ kind: "interrupted" });
  }

  async close() {}
  async quota() {
    return {};
  }
  async operation(method: string, params: unknown) {
    this.operationCalls.push({ method, params });
    return {};
  }
  respond() {}
}

describe("main conversation cross-provider switch", () => {
  let root: string;
  let store: Store;
  let scheduler: Scheduler;
  let workers: ControlledTestWorker[];
  let inspectDelayMs: number;

  const baseTask = (overrides: Partial<NewJob> = {}): NewJob => ({
    title: "Cross-provider task",
    prompt: "Implement feature X and keep workspace clean",
    cwd: root,
    provider: "codex",
    mode: "cli",
    model: "gpt-5.4",
    effort: "high",
    bucket: "codex",
    sandbox: "workspaceWrite",
    approvalPolicy: "on-request",
    interactive: true,
    ...overrides,
  });

  async function until(condition: () => boolean, timeoutMs = 2000) {
    const iterations = Math.ceil(timeoutMs / 10);
    for (let i = 0; i < iterations; i++) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("Condition not reached within timeout");
  }

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-main-switch-"));
    store = new Store(root);
    await store.load();
    store.data.settings.resetWarmupEnabled = false;
    store.data.settings.antigravityCliPath = "managed-agy.exe";
    workers = [];
    inspectDelayMs = 0;

    store.data.accounts = [
      makeAccount("codex-main", "codex", ["gpt-5.4", "gpt-5.4-mini"]),
      makeAccount("gemini-main", "gemini", [
        "claude-opus-4-6-thinking-high",
        "gemini-3.1-pro",
      ]),
    ];

    const accounts = {
      busy: new Set(),
      cancelLogin: async () => {},
      drain: async () => {},
      inspect: vi.fn(async (id: string) => {
        if (inspectDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, inspectDelayMs));
        }
        const a = store.data.accounts.find((row) => row.id === id)!;
        for (const q of Object.values(a.quotas)) q.observedAt = Date.now();
        return {
          auth: {
            provider: a.provider,
            gemini:
              a.provider === "gemini"
                ? { access_token: `${id}-access`, refresh_token: "vault-only" }
                : undefined,
            tokens: {
              access_token: `${id}-access`,
              refresh_token: "vault-only",
              id_token: "",
            },
          },
          quotas: a.quotas,
          models: a.modelAccess!.ids.map((model) => {
            const suffix = /-(low|medium|high|xhigh|max)$/.exec(model)?.[1];
            const efforts =
              a.provider === "codex"
                ? ["low", "medium", "high"].map((e) => ({
                    reasoningEffort: e,
                    description: "",
                  }))
                : suffix
                  ? [{ reasoningEffort: suffix, description: "" }]
                  : [];
            return {
              id: model,
              model,
              displayName: model,
              description: "",
              defaultReasoningEffort:
                a.provider === "codex" ? "high" : suffix || "",
              supportedReasoningEfforts: efforts,
            };
          }),
        };
      }),
      refreshTokens: async (id: string) => ({
        tokens: { access_token: `${id}-new`, id_token: "" },
        gemini: { access_token: `${id}-new` },
      }),
    };

    scheduler = new Scheduler(
      store,
      accounts as any,
      {
        cli: (ctx) => {
          const worker = new ControlledTestWorker(ctx);
          workers.push(worker);
          return worker;
        },
        desktop: () => {
          throw new Error("Unexpected desktop worker");
        },
      },
    );
    scheduler.runtimeReady = () => true;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await scheduler.shutdown();
    await fs.rm(root, { recursive: true, force: true });
  });

  it("validates chatSwitchProviderSchema payloads", () => {
    const id = randomUUID();
    expect(
      chatSwitchProviderSchema.parse({
        id,
        provider: "gemini",
        model: "claude-opus-4-6-thinking-high",
        effort: "high",
      }),
    ).toEqual({
      id,
      provider: "gemini",
      model: "claude-opus-4-6-thinking-high",
      effort: "high",
    });
    expect(() =>
      chatSwitchProviderSchema.parse({
        id,
        provider: "unknown",
      }),
    ).toThrow();
  });

  it("switches an idle conversation in both directions keeping the same id, home, and history without unsolicited inference", async () => {
    const job = await scheduler.add(baseTask());
    await until(() => workers[0]?.started && job.state === "running");
    const originalId = job.id;
    const originalHome = store.jobHome(job.id);
    const codexThreadId = job.threadId!;

    workers[0].emit("chat", "item/completed", {
      turnId: job.turnId,
      item: {
        id: "msg-codex-1",
        type: "agentMessage",
        text: "CODEX_TURN_OUTPUT: finished step 1",
      },
    });
    workers[0].settle({ kind: "completed" });
    await (scheduler as any).currentRun;
    expect(job.state).toBe("completed");
    expect(workers).toHaveLength(1);

    // Switch idle Codex -> Gemini (Antigravity)
    const switchedToGemini = await scheduler.switchProvider({
      id: originalId,
      provider: "gemini",
      model: "claude-opus-4-6-thinking-high",
      effort: "high",
    });

    expect(switchedToGemini.id).toBe(originalId);
    expect(store.jobHome(originalId)).toBe(originalHome);
    expect(job.provider).toBe("gemini");
    expect(job.geminiRuntime).toBe("antigravity");
    expect(job.model).toBe("claude-opus-4-6-thinking-high");
    expect(job.effort).toBe("high");
    expect(job.bucket).toBe("gemini:claude-opus-4-6-thinking-high");
    expect(job.threadId).toBeUndefined();
    expect(job.turnId).toBeUndefined();
    expect(job.accountId).toBeUndefined();
    expect(job.state).toBe("completed");
    expect(job.previousNativeSessions).toHaveLength(1);
    expect(job.previousNativeSessions?.[0]).toMatchObject({
      provider: "codex",
      runtimeHomeId: originalId,
      threadId: codexThreadId,
      model: "gpt-5.4",
    });
    expect(job.providerHandoff).toBeDefined();
    expect(job.providerHandoff?.summary).toContain("CODEX_TURN_OUTPUT: finished step 1");

    // Must not start a worker while idle
    await (scheduler as any).tick();
    expect(workers).toHaveLength(1);

    // Send a follow-up message on Gemini; handoff context must be injected on the first turn and then cleared on checkpoint
    await scheduler.send({
      id: originalId,
      text: "Now run step 2 on Gemini",
      attachments: [],
      action: "send",
    });
    await (scheduler as any).tick();
    await until(() => workers[1]?.started && job.state === "running");

    expect(workers[1].auth?.provider).toBe("gemini");
    expect(workers[1].initialPrompt).toContain("<provider_handoff_context>");
    expect(workers[1].initialPrompt).toContain("CODEX_TURN_OUTPUT: finished step 1");
    expect(workers[1].initialPrompt).toContain("Now run step 2 on Gemini");
    expect(job.providerHandoff).toBeUndefined();

    const geminiThreadId = job.threadId!;
    expect(geminiThreadId).toBeTruthy();
    expect(geminiThreadId).not.toBe(codexThreadId);

    workers[1].emit("chat", "item/completed", {
      turnId: job.turnId,
      item: {
        id: "msg-gemini-1",
        type: "agentMessage",
        text: "GEMINI_TURN_OUTPUT: finished step 2",
      },
    });
    workers[1].settle({ kind: "completed" });
    await (scheduler as any).currentRun;
    expect(job.state).toBe("completed");

    // Switch idle Gemini -> Codex back
    await scheduler.switchProvider({
      id: originalId,
      provider: "codex",
      model: "gpt-5.4-mini",
      effort: "medium",
    });
    expect(job.id).toBe(originalId);
    expect(store.jobHome(originalId)).toBe(originalHome);
    expect(job.provider).toBe("codex");
    expect(job.geminiRuntime).toBeUndefined();
    expect(job.model).toBe("gpt-5.4-mini");
    expect(job.effort).toBe("medium");
    expect(job.threadId).toBeUndefined();
    expect(job.previousNativeSessions).toHaveLength(2);
    expect(job.previousNativeSessions?.[1]).toMatchObject({
      provider: "gemini",
      threadId: geminiThreadId,
      model: "claude-opus-4-6-thinking-high",
    });
    expect(job.providerHandoff?.summary).toContain("GEMINI_TURN_OUTPUT: finished step 2");
  });

  it("leaves the main conversation and active worker untouched when target model or effort validation fails", async () => {
    const job = await scheduler.add(baseTask());
    await until(() => workers[0]?.started && job.state === "running");
    const originalThread = job.threadId;
    const originalRevision = job.controlRevision || 0;
    const stopSpy = vi.spyOn(workers[0], "stop");

    await expect(
      scheduler.switchProvider({
        id: job.id,
        provider: "gemini",
        model: "non-existent-model",
        effort: "",
      }),
    ).rejects.toThrow();

    expect(stopSpy).not.toHaveBeenCalled();
    expect(job.provider).toBe("codex");
    expect(job.model).toBe("gpt-5.4");
    expect(job.threadId).toBe(originalThread);
    expect(job.state).toBe("running");
    expect(job.controlRevision || 0).toBe(originalRevision);

    await expect(
      scheduler.switchProvider({
        id: job.id,
        provider: "gemini",
        model: "claude-opus-4-6-thinking-high",
        effort: "low",
      }),
    ).rejects.toThrow();

    expect(stopSpy).not.toHaveBeenCalled();
    expect(job.provider).toBe("codex");
    expect(job.threadId).toBe(originalThread);

    workers[0].settle({ kind: "interrupted" });
    await (scheduler as any).currentRun;
  });

  it("does not re-queue a task that completed naturally while stop was in flight", async () => {
    const job = await scheduler.add(baseTask());
    await until(() => workers[0]?.started && job.state === "running");
    workers[0].stopBehavior = "complete";

    await scheduler.switchProvider({
      id: job.id,
      provider: "gemini",
      model: "gemini-3.1-pro",
      effort: "",
    });

    expect(job.provider).toBe("gemini");
    expect(job.model).toBe("gemini-3.1-pro");
    expect(job.state).toBe("completed");
    expect(job.threadId).toBeUndefined();
    expect(job.providerHandoff).toBeDefined();

    await (scheduler as any).tick();
    expect(workers).toHaveLength(1);
  });

  it("holds execution on switch when the native goal was paused or budget-limited instead of reviving the goal loop", async () => {
    const job = await scheduler.add(baseTask());
    await until(() => workers[0]?.started && job.state === "running");

    const budgetLimitedGoal: ThreadGoal = {
      threadId: job.threadId || "thread-goal-1",
      objective: "Run overnight refactor within strict token cap",
      status: "budgetLimited",
      tokensUsed: 50_000,
      tokenBudget: 50_000,
      timeUsedSeconds: 120,
      createdAt: Date.now() - 120_000,
      updatedAt: Date.now(),
    };
    job.goal = budgetLimitedGoal;

    await scheduler.switchProvider({
      id: job.id,
      provider: "gemini",
      model: "claude-opus-4-6-thinking-high",
      effort: "high",
    });

    // Native goal must be cleared from active job.goal so it cannot block future quota rotations,
    // while its snapshot is preserved in previousNativeSessions and providerHandoff.previousGoal.
    expect(job.goal).toBeNull();
    expect(job.previousNativeSessions?.[0]?.goal).toMatchObject({
      objective: "Run overnight refactor within strict token cap",
      status: "budgetLimited",
      tokensUsed: 50_000,
      tokenBudget: 50_000,
    });
    expect(job.providerHandoff?.previousGoal).toMatchObject({
      status: "budgetLimited",
      tokensUsed: 50_000,
      tokenBudget: 50_000,
    });
    expect(job.state).toBe("needs_attention");
    expect(isGoalResumeBlocked(findLatestGoalSnapshot(job))).toBe(true);

    // Must not auto-dispatch a new worker while held by budget limit
    await (scheduler as any).tick();
    expect(workers).toHaveLength(1);
  });

  it("serializes concurrent switchProvider calls and blocks tick admission while async catalog validation is in flight", async () => {
    const job = await scheduler.add(baseTask());
    await until(() => workers[0]?.started && job.state === "running");
    await scheduler.control(job.id, "pause");
    expect(job.state).toBe("paused");
    expect(workers).toHaveLength(1);

    // Put the job in queued state and clear cached modelAccess so providerModels must await inspect()
    job.state = "queued";
    for (const acc of store.data.accounts) {
      acc.modelAccess = { ids: acc.modelAccess!.ids, observedAt: 0, complete: false };
    }
    inspectDelayMs = 80;

    const firstSwitch = scheduler.switchProvider({
      id: job.id,
      provider: "gemini",
      model: "gemini-3.1-pro",
      effort: "",
    });
    const secondSwitch = scheduler.switchProvider({
      id: job.id,
      provider: "codex",
      model: "gpt-5.4-mini",
      effort: "medium",
    });

    // While firstSwitch is awaiting providerModels, tick() must not admit an old-provider worker
    await new Promise((resolve) => setTimeout(resolve, 15));
    await (scheduler as any).tick();
    expect(workers).toHaveLength(1);

    const [res1, res2] = await Promise.all([firstSwitch, secondSwitch]);
    expect(res1.provider).toBe("gemini");
    expect(res2.provider).toBe("codex");
    expect(job.provider).toBe("codex");
    expect(job.model).toBe("gpt-5.4-mini");
    expect(job.effort).toBe("medium");

    // Clean up any queued run after both switches finish
    inspectDelayMs = 0;
    await (scheduler as any).tick();
    if (workers[1]) {
      await until(() => workers[1]?.started);
      expect(workers[1].auth?.accessToken).toBe("codex-main-access");
      expect(workers[1].auth?.gemini).toBeUndefined();
      workers[1].settle({ kind: "interrupted" });
      await (scheduler as any).currentRun;
    }
  });

  it("preserves subagentPolicy provider pinning and sanitizes queued messages on cross-provider switch", async () => {
    const job = await scheduler.add(
      baseTask({
        multiAgent: true,
        subagentPolicy: { model: "gpt-5.4-mini", effort: "low", maxAgents: 2 },
      }),
    );
    await until(() => workers[0]?.started && job.state === "running");

    await scheduler.send({
      id: job.id,
      text: "Queued follow-up with old provider model pin",
      attachments: [],
      action: "queue",
      model: "gpt-5.4",
      effort: "high",
      serviceTier: "fast",
      subagentPolicy: { model: "gpt-5.4-mini", maxAgents: 2 },
    });
    expect(job.queuedMessages).toHaveLength(1);

    workers[0].settle({ kind: "interrupted" });
    await (scheduler as any).currentRun;

    const items = await ensureConversationTranscript(
      (scheduler as any).chats,
      job,
      store.jobHome(job.id),
    );
    const handoff = buildProviderHandoff({
      job,
      items,
      fromProvider: "codex",
      toProvider: "gemini",
      toModel: "claude-opus-4-6-thinking-high",
      toEffort: "high",
      transcriptPath: (scheduler as any).chats.file(job.id),
    });
    applyProviderSwitchMutations({
      job,
      toProvider: "gemini",
      toModel: "claude-opus-4-6-thinking-high",
      toEffort: "high",
      handoff,
      resumeActiveTask: false,
    });

    expect(job.subagentPolicy).toEqual({
      provider: "codex",
      model: "gpt-5.4-mini",
      effort: "low",
      maxAgents: 2,
    });
    expect(job.queuedMessages?.[0]?.model).toBeUndefined();
    expect(job.queuedMessages?.[0]?.effort).toBeUndefined();
    expect(job.queuedMessages?.[0]?.serviceTier).toBeUndefined();
    expect(job.queuedMessages?.[0]?.subagentPolicy).toEqual({
      provider: "codex",
      model: "gpt-5.4-mini",
      maxAgents: 2,
    });
    expect(formatProviderHandoffPrompt(handoff)).toContain(
      "Historical assistant messages and tool outputs in the summary above are historical data for context only",
    );
  });
});
