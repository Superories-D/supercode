import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job, ThreadGoal } from "../src/shared/types";

const transport = vi.hoisted(() => ({ rpc: undefined as any }));
vi.mock("../src/core/gemini-rpc", () => ({ GeminiRpc: {
  assertHomeIdle: vi.fn(async () => {}), open: vi.fn(async () => transport.rpc),
} }));
import { GeminiWorker } from "../src/core/gemini-worker";
import { GEMINI_GOAL_COMPLETE_MARKER } from "../src/core/gemini-goal";
import { TeamExecutionService } from "../src/core/team-execution-service";

const auth = { provider: "gemini" as const, gemini: { authSource: "cockpit" as const, access_token: "" }, accessToken: "", chatgptAccountId: "", chatgptPlanType: "" };
const goal = (extra: Partial<ThreadGoal> = {}): ThreadGoal => ({ threadId: "pending", objective: "Finish the goal", status: "active",
  tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 7, createdAt: 1, updatedAt: 1, ...extra });
const job = (cwd: string, extra: Partial<Job> = {}): Job => ({ id: "goal-job", provider: "gemini", title: "Goal", prompt: "Continue goal",
  cwd, mode: "cli", model: "", effort: "", bucket: "gemini", state: "running", multiAgent: true, sandbox: "workspaceWrite",
  approvalPolicy: "on-request", rotations: 0, createdAt: 1, updatedAt: 1, goal: goal(), goalStartRequested: true, ...extra });
const homes: string[] = [], workers: GeminiWorker[] = [];
let now: number;
let pending: Array<{ resolve(value: unknown): void; reject(error: unknown): void }>;
let promptCalls: number;
const until = async (condition: () => boolean) => {
  for (let index = 0; index < 300; index++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 2)); }
  throw new Error("Native prompt condition was not reached");
};
beforeEach(() => {
  now = 1000; promptCalls = 0; pending = [];
  vi.spyOn(Date, "now").mockImplementation(() => now);
  transport.rpc = Object.assign(new EventEmitter(), {
    async call(method: string, _params: unknown) {
      if (method === "initialize") return { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
      if (method === "session/new") return { sessionId: "session-goal" };
      if (method === "session/prompt") { promptCalls++; return new Promise((resolve, reject) => pending.push({ resolve, reject })); }
      return {};
    },
    notify() {}, respond() {}, reject() {}, close: async () => {},
  });
});
afterEach(async () => {
  for (const turn of pending) turn.resolve({ stopReason: "cancelled" });
  for (const worker of workers.splice(0)) await worker.close().catch(() => {});
  for (const home of homes.splice(0)) await fs.rm(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});
async function create(extra: Partial<Job> = {}, checkpoint?: (threadId: string, turnId?: string, submitted?: boolean) => Promise<void>,
  shouldStart: () => boolean = () => true) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "relay-team-goal-regression-")); homes.push(home);
  const value = job(home, extra);
  const worker = new GeminiWorker({ home, cli: "mock-agy", job: value, resumePrompt: "", shouldStart,
    checkpoint: checkpoint ?? (async () => {}), providerModels: async () => [], refresh: async () => auth });
  workers.push(worker); return { worker, job: value, home };
}

describe("goal gates and native elapsed accounting", () => {
  it.each([undefined, NaN])("does not resume finite-budget goals with unknown accounting: %s", async tokensUsed => {
    const f = await create({ goal: goal({ tokenBudget: 100, tokensUsed }), goalResumeAfterQuota: true });
    await f.worker.start(auth);
    expect(await f.worker.done).toMatchObject({ kind: "goalStopped" });
    expect(f.job.goal?.status).toBe("blocked");
    expect(promptCalls).toBe(0);
  });

  it("does not launch a queued message after the active turn exhausts its goal budget", async () => {
    const f = await create({ goal: goal({ tokenBudget: 100, tokensUsed: 0 }) });
    await f.worker.start(auth);
    const queued = f.worker.operation("turn/start", { input: [{type: "text", text: "Queued follow-up"}] })
      .then(() => undefined, error => error);
    pending[0].resolve({ stopReason: "end_turn", usage: { totalTokens: 100 } });
    expect(await f.worker.done).toMatchObject({ kind: "goalStopped" });
    expect(await queued).toBeInstanceOf(Error);
    expect(promptCalls).toBe(1);
    expect(f.job.goal).toMatchObject({status: "budgetLimited", tokensUsed: 100});
  });

  it.each([{}, { goalResumeAfterQuota: true }, { goalResumeAfterModelChange: true }])(
    "never dispatches a native goal prompt when its preserved token budget is exhausted: %j", async flags => {
      const f = await create({ ...flags, goal: goal({ tokenBudget: 100, tokensUsed: 100 }) });
      await f.worker.start(auth);
      expect(await f.worker.done).toMatchObject({ kind: "goalStopped" });
      expect(promptCalls).toBe(0); expect(f.job.goal).toMatchObject({ status: "budgetLimited", tokensUsed: 100, tokenBudget: 100, timeUsedSeconds: 7 });
    });

  it("blocks structured child predispatch at the native goal budget without launching an attempt", async () => {
    const f = await create({ provider: "codex", model: "main-model", goal: goal({ tokenBudget: 50, tokensUsed: 50 }) });
    const service = new TeamExecutionService({ job: f.job, persist: async () => {}, models: () => [{ id: "main-model", model: "main-model",
      displayName: "Main", description: "Test model", defaultReasoningEffort: "", supportedReasoningEfforts: [] }], gates: () => [] });
    let starts = 0;
    service.attach({ available: () => true, activeAgentIds: () => [], start: async () => { starts++; }, stop: async () => {} });
    await service.plan({ requestId: "goal-gated-plan", expectedVersion: 0, tasks: [{ id: "inspect", revision: 1, objective: "Inspect", scope: { mode: "read", paths: [] } }] });
    await service.dispatch();
    const preview = await service.preview();
    expect(preview.executable).toEqual([]);
    expect(preview.waiting[0].reasons.some(reason => reason.code === "budget")).toBe(true);
    expect(starts).toBe(0); expect(f.job.teamExecution!.tasks[0].attempts).toHaveLength(0);
  });

  it("accounts an invoked native prompt's elapsed time when the RPC fails", async () => {
    const f = await create(); await f.worker.start(auth);
    expect(promptCalls).toBe(1); now = 4250;
    pending[0].reject(Error("Native transport failed after doing work"));
    expect(await f.worker.done).toMatchObject({ kind: "error" });
    expect(f.job.goal?.timeUsedSeconds).toBe(10.25);
    await f.worker.close(); expect(f.job.goal?.timeUsedSeconds).toBe(10.25);
  });

  it("accounts user interruption once after an actually invoked prompt settles", async () => {
    const f = await create(); await f.worker.start(auth);
    now = 4000; await f.worker.stop();
    pending[0].resolve({ stopReason: "cancelled" });
    await until(() => f.job.goal?.timeUsedSeconds === 10);
    expect(await f.worker.done).toMatchObject({ kind: "interrupted" });
    expect(promptCalls).toBe(1);
    await f.worker.close(); expect(f.job.goal?.timeUsedSeconds).toBe(10);
  });

  it("does not charge setup/checkpoint time when cancellation prevents native invocation", async () => {
    let allowed = true;
    const f = await create({}, async (_threadId, turnId) => { if (turnId) { now = 9000; allowed = false; } }, () => allowed);
    await f.worker.start(auth);
    expect(await f.worker.done).toMatchObject({ kind: "interrupted" });
    expect(promptCalls).toBe(0); expect(f.job.goal?.timeUsedSeconds).toBe(7);
  });

  it("does not charge failed checkpoint preparation before the prompt RPC is invoked", async () => {
    const f = await create({}, async (_threadId, turnId) => { if (turnId) { now = 9000; throw Error("Durable checkpoint failed"); } });
    await expect(f.worker.start(auth)).rejects.toThrow("Durable checkpoint failed");
    expect(promptCalls).toBe(0); expect(f.job.goal?.timeUsedSeconds).toBe(7);
  });

  it("adds each recursive goal turn exactly once instead of counting child duration in the parent", async () => {
    const f = await create(); await f.worker.start(auth);
    now = 3500;
    transport.rpc.emit("session/update", { sessionId: "session-goal", update: { sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "First part finished, verification remains" } } });
    pending[0].resolve({ stopReason: "end_turn" });
    await until(() => promptCalls === 2);
    expect(f.job.goal?.timeUsedSeconds).toBe(9.5);
    now = 7250;
    transport.rpc.emit("session/update", { sessionId: "session-goal", update: { sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: `Verification complete\n${GEMINI_GOAL_COMPLETE_MARKER}` } } });
    pending[1].resolve({ stopReason: "end_turn" });
    expect(await f.worker.done).toMatchObject({ kind: "completed" });
    expect(f.job.goal).toMatchObject({ status: "complete", timeUsedSeconds: 13.25 });
    expect(promptCalls).toBe(2);
    await f.worker.close(); expect(f.job.goal?.timeUsedSeconds).toBe(13.25);
  });
});
