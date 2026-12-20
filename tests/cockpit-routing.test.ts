import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { Accounts } from "../src/core/accounts";
import { probeCockpitAntigravity } from "../src/core/cockpit-antigravity";
import { Scheduler } from "../src/core/scheduler";
import { Store } from "../src/core/store";
import { providerBucket, type Provider, type ProviderModel } from "../src/shared/providers";
import type { Account, Job } from "../src/shared/types";

vi.mock("../src/core/cockpit-antigravity", () => ({ probeCockpitAntigravity: vi.fn() }));

function model(id: string): ProviderModel {
  return { id, model: id, displayName: id, description: "", defaultReasoningEffort: "", supportedReasoningEfforts: [] };
}

function account(provider: Provider, shared: boolean): Account {
  const id = shared ? "shared" : "local";
  const email = id + "@example.test";
  const bucket = providerBucket(provider, id);
  const observedAt = Date.now();
  return {
    id, identity: id, email, provider, label: id, enabled: true, status: "ready", plan: "test",
    blockedUntil: null, failureCount: 0, modelAccess: { ids: [id], complete: true, observedAt },
    quotas: shared && provider === "gemini" ? {} : {
      [bucket]: { limitId: bucket, observedAt, primary: null, secondary: null, unlimited: true, reached: false },
    },
    ...(shared && provider === "codex" ? { cockpitCodex: { owner: id, email } } : {}),
    ...(shared && provider === "gemini" ? { gemini: { authSource: "cockpit" as const } } : {}),
  };
}

function setup(provider: Provider) {
  const store = new Store("cockpit-routing-fixture");
  vi.spyOn(store, "save").mockResolvedValue(undefined);
  const local = account(provider, false), shared = account(provider, true);
  store.data.accounts.push(local, shared);
  const unexpected = () => { throw Error("No worker, credential access or network request expected"); };
  const accounts = new Accounts(store, { encrypt: unexpected, decrypt: unexpected }, () => {}, unexpected);
  const inspect = vi.spyOn(accounts, "inspect").mockImplementation(async id => ({
    auth: { tokens: { access_token: "", id_token: "" } },
    models: [model(id)], quotas: store.data.accounts.find(a => a.id === id)!.quotas,
  }));
  const scheduler = new Scheduler(store, accounts, { cli: unexpected, desktop: unexpected });
  const job: Job = {
    id: randomUUID(), title: "Test account routing", prompt: "test", cwd: store.root, provider,
    mode: "cli", model: local.id, effort: "", bucket: providerBucket(provider, local.id), state: "queued",
    rotations: 0, createdAt: Date.now(), updatedAt: Date.now(), approvalPolicy: "never", sandbox: "readOnly",
  };
  return { scheduler, store, local, shared, inspect, job };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(probeCockpitAntigravity).mockReset();
});

it.each(["codex", "gemini"] as const)("uses only the %s Cockpit catalog for the picker and cached team models", async provider => {
  const { scheduler, local, shared, inspect } = setup(provider);
  shared.enabled = false;
  expect((await scheduler.providerModels(provider)).map(m => m.id)).toEqual([local.id]);
  inspect.mockClear();
  shared.enabled = true;
  expect((await scheduler.providerModels(provider)).map(m => m.id)).toEqual([shared.id]);
  expect(inspect.mock.calls).toEqual([[shared.id, true]]);
  expect(scheduler["observedTeamModels"](provider).map(m => m.id)).toEqual([shared.id]);
  shared.enabled = false;
  expect(scheduler["observedTeamModels"](provider).map(m => m.id)).toEqual([local.id]);
});

it("keeps CLI routing exclusive when the shared account expires, while desktop keeps its local account", async () => {
  const { scheduler, local, shared, job, inspect } = setup("codex");
  shared.expiresAt = Date.now() - 1;
  expect(await scheduler.providerModels("codex")).toEqual([]);
  expect(inspect).not.toHaveBeenCalled();
  expect(scheduler["selectAccount"](job)).toBeNull();
  expect(scheduler["selectAccount"]({ ...job, mode: "desktop" })?.account.id).toBe(local.id);
  shared.enabled = false;
  expect(scheduler["selectAccount"](job)?.account.id).toBe(local.id);
});

it("reports model wait when only a local account has the requested Antigravity model", async () => {
  const { scheduler, store, job, local, shared } = setup("gemini");
  store.data.jobs.push(job);
  await scheduler["tick"]();
  expect(job).toMatchObject({ state: "waiting", waitingFor: "model", stage: "等待支持所选模型的账户" });
  shared.enabled = false;
  expect(scheduler["selectAccount"](job)?.account.id).toBe(local.id);
});

it("uses the shared quota deadline even when a local Codex account is ready", async () => {
  const { scheduler, store, job, shared } = setup("codex");
  const resetsAt = Date.now() + 900_000;
  shared.quotas.codex.primary = { usedPercent: 100, windowDurationMins: 300, resetsAt };
  store.data.jobs.push(job);
  await scheduler["tick"]();
  expect(job).toMatchObject({ state: "waiting", stage: "当前没有可用额度", nextWakeAt: resetsAt + 2000 });
});

it("only re-enables the existing Antigravity card after a successful explicit connection", async () => {
  const { scheduler, store, shared } = setup("gemini");
  const gemini = scheduler.accounts.gemini;
  shared.enabled = false;
  await gemini.reconnectCockpit();
  expect(probeCockpitAntigravity).not.toHaveBeenCalled();
  vi.mocked(probeCockpitAntigravity).mockRejectedValueOnce(Error("offline")).mockResolvedValueOnce([model("updated")]);
  await expect(gemini.connectCockpit()).rejects.toThrow("offline");
  expect(shared.enabled).toBe(false);
  expect(await gemini.connectCockpit()).toBe(shared);
  expect(shared).toMatchObject({ enabled: true, modelAccess: { ids: ["updated"] } });
  expect(store.data.accounts).toHaveLength(2);
});
