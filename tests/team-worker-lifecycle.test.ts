import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { SubagentWorker } from "../src/core/subagent-worker";
import { TeamExecutionService } from "../src/core/team-execution-service";
import { ProcessSafetyError } from "../src/core/process-safety-error";
import { teamReportFingerprint } from "../src/core/team-graph";
import { createTeamBudgetAdapter } from "../src/core/team-budget";
import { buildContextContinuation, confirmContextContinuation, readContextContinuationSource } from "../src/core/context-continuation";
import type { WorkerContext, Outcome, WorkerAuth } from "../src/core/worker";
import type { Job } from "../src/shared/types";
import type { TeamTaskContract } from "../src/shared/team-execution";

const auth: WorkerAuth = { accessToken: "test", chatgptAccountId: "test-account", chatgptPlanType: "plus" };
const catalog = ["main-model", "gemini-model"].map(model => ({ id: model, model, displayName: model, description: "Test model", defaultReasoningEffort: "high",
  supportedReasoningEfforts: [{ reasoningEffort: "high" as const, description: "high" }] }));
const until = async (condition: () => boolean) => {
  for (let index = 0; index < 300; index++) {
    if (condition()) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("Lifecycle condition was not reached");
};
class NativeWorker extends EventEmitter {
  starts = 0;
  stops = 0;
  closes = 0;
  closeError?: Error;
  operations: Array<{ method: string; params: Record<string, unknown> }> = [];
  resolve!: (outcome: Outcome) => void;
  done = new Promise<Outcome>(resolve => { this.resolve = resolve; });
  constructor(readonly ctx: WorkerContext, readonly autoSubmit: boolean) { super(); }
  async start(_auth: WorkerAuth) {
    this.starts++;
    await this.ctx.checkpoint(this.ctx.job.threadId || randomUUID(), this.autoSubmit ? randomUUID() : undefined, this.autoSubmit);
  }
  async close() { this.closes++; if (this.closeError) throw this.closeError; }
  async stop() { this.stops++; this.resolve({ kind: "interrupted" }); }
  respond(_id: string, _value: unknown) {}
  async steer(_text: string) {}
  async quota() { return {}; }
  async operation(method: string, params: Record<string, unknown>) {
    this.operations.push({ method, params });
    return method === "model/list" ? { data: catalog } : {};
  }
}
type Fixture = { directory: string; home: string; job: Job; context: WorkerContext; group: SubagentWorker;
  service: TeamExecutionService; natives: NativeWorker[]; confirms: string[];
  checkpointPause?: { turnId: string; wait: Promise<void> } };
const fixtures: Fixture[] = [];
async function fixture(autoSubmit = true, withBudget = false,
  initialize?: (job: Job, service: TeamExecutionService) => Promise<void>): Promise<Fixture> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "relay-team-lifecycle-"));
  const home = path.join(directory, randomUUID()); await fs.mkdir(home);
  await fs.writeFile(path.join(home, "owned.txt"), "original\n");
  const job: Job = { id: randomUUID(), title: "Lifecycle", prompt: "Coordinate", cwd: home, mode: "cli", model: "main-model",
    effort: "high", bucket: "codex", state: "running", multiAgent: true, approvalPolicy: "on-request", sandbox: "workspaceWrite",
    rotations: 0, createdAt: 1, updatedAt: 1 };
  const service = new TeamExecutionService({ job, persist: async () => {}, models: () => catalog, gates: () => [],
    budget: withBudget ? createTeamBudgetAdapter({ projectHooks: () => undefined, activeJobs: () => [] }) : undefined,
    readContext: async input => readContextContinuationSource({ job, items: [], transcriptPath: path.join(home, "chat.jsonl") },
      { source: input.source || "control", id: input.sourceId, cursor: input.cursor, limit: input.characters }),
  });
  const confirms: string[] = [], natives: NativeWorker[] = [];
  const context: WorkerContext = { job, home, cli: "fake-native", resumePrompt: "resume", shouldStart: () => true,
    checkpoint: async (threadId, turnId) => {
      job.threadId = threadId; if (turnId) job.turnId = turnId;
      const pause = value.checkpointPause;
      if (pause && turnId === pause.turnId) await pause.wait;
    },
    persist: async () => {}, refresh: async () => auth, team: service, providerModels: async () => catalog,
    subagentModelCatalog: async () => catalog,
    childRuntime: async candidate => ({ auth: { ...auth, provider: candidate.provider }, cli: "fake-native", models: catalog,
      refresh: async () => auth, release: async () => {} }),
    prepareContinuation: async candidate => {
      const startupId = randomUUID();
      const built = buildContextContinuation({ job: candidate, items: [], transcriptPath: path.join(home, "chat.jsonl"),
        target: { provider: candidate.provider || "codex", runtimeHomeId: candidate.runtimeHomeId || candidate.id,
          startupId, nativeSessionId: candidate.threadId } });
      candidate.contextContinuation = built.state;
      return { prompt: built.prompt, confirm: async nativeSessionId => {
        candidate.contextContinuation = confirmContextContinuation(candidate.contextContinuation!, {
          jobId: candidate.id, conversationId: candidate.id, startupId, checkpointId: built.checkpointId!, nativeSessionId,
        });
        confirms.push(candidate.id);
      } };
    },
  };
  const group = new SubagentWorker(context, candidate => { const native = new NativeWorker(candidate, autoSubmit); natives.push(native); return native; });
  const value: Fixture = { directory, home, job, context, group, service, natives, confirms }; fixtures.push(value);
  await initialize?.(job, service);
  await group.start(auth); return value;
}
const contract = (id: string, dependsOn: TeamTaskContract["dependsOn"] = []): TeamTaskContract => ({
  id, revision: 1, objective: `Inspect ${id}`, inputs: [], dependsOn,
  artifacts: [{ id: "report", kind: "report", description: "Native report", required: true }],
  conditions: [{ id: "review", kind: "manual", text: "Review report", artifactIds: ["report"] }],
  scope: { mode: "read", paths: [{ path: "owned.txt", kind: "file" }] }, assignment: { provider: "codex", model: "main-model", effort: "high" },
});
async function plan(f: Fixture, tasks: TeamTaskContract[]) {
  await f.service.plan({ requestId: randomUUID(), expectedVersion: f.job.teamExecution?.revision || 0, tasks });
}
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    const expectedCloseError = f.natives.find(native => native.closeError)?.closeError;
    for (const native of f.natives) native.closeError = undefined;
    await f.group.stop();
    await f.group.done;
    if (expectedCloseError) await expect(f.group.close()).rejects.toMatchObject({ name: "ProcessSafetyError", cause: expectedCloseError });
    else await f.group.close();
    await fs.rm(f.directory, { recursive: true, force: true });
  }
});

describe("team native worker lifecycle regression", () => {
  it("allows an explicit main message while the graph remains paused and children stay undispatched", async () => {
    const f = await fixture(true, false, async (job, service) => {
      await service.plan({ requestId: "paused-plan", expectedVersion: 0, tasks: [contract("waiting")] });
      await service.control({ requestId: "pause", expectedVersion: job.teamExecution!.revision, action: "pause" });
      job.pendingMessage = "Explain the current blocker without resuming delegated work";
    });
    await f.service.drainAdmissions();
    expect(f.natives).toHaveLength(1); expect(f.natives[0].starts).toBe(1);
    expect(f.job.teamExecution!.paused).toBe(true);
    expect(f.job.teamExecution!.tasks[0].attempts).toHaveLength(0);
    const preview = await f.service.preview();
    expect(preview.executable).toEqual([]);
    expect(preview.waiting[0].reasons.some(reason => reason.code === "paused")).toBe(true);
  });

  it("does not let an explicit main message bypass an exhausted native token budget", async () => {
    const f = await fixture(true, false, async (job, service) => {
      await service.plan({ requestId: "budget-plan", expectedVersion: 0, tasks: [contract("waiting")] });
      await service.control({ requestId: "pause", expectedVersion: job.teamExecution!.revision, action: "pause" });
      job.pendingMessage = "Please continue";
      job.goal = { threadId: "old-native", objective: "Preserved goal", status: "active", tokenBudget: 100,
        tokensUsed: 100, timeUsedSeconds: 9, createdAt: 1, updatedAt: 1 };
    });
    expect(f.natives).toHaveLength(0);
    expect(f.job.pendingMessage).toBe("Please continue");
    expect(f.job.goal).toMatchObject({ tokenBudget: 100, tokensUsed: 100, timeUsedSeconds: 9 });
    expect(f.job.teamExecution!.tasks[0].attempts).toHaveLength(0);
  });

  it("admits a waiting child once after main exit frees the only concurrency slot, before completing the composite", async () => {
    const f = await fixture(true, true, async (job, service) => {
      await service.plan({ requestId: "single-slot-plan", expectedVersion: 0, tasks: [contract("waiting")] });
      await service.budget({ requestId: "single-slot", expectedVersion: job.teamExecution!.revision,
        rules: { enabled: true, capacity: 1, unknownTokens: "allow" } });
    });
    await f.service.drainAdmissions();
    expect(f.natives).toHaveLength(1); expect(f.job.teamExecution!.tasks[0].attempts).toHaveLength(0);
    let compositeFinished = false; void f.group.done.then(() => { compositeFinished = true; });
    f.natives[0].resolve({ kind: "completed" });
    await until(() => f.natives.length === 2 && f.job.teamExecution!.tasks[0].attempts[0]?.status === "running");
    await f.service.drainAdmissions(); await f.service.drainAdmissions();
    expect(compositeFinished).toBe(false);
    expect(f.natives).toHaveLength(2); expect(f.natives[1].starts).toBe(1);
    expect(f.job.teamExecution!.tasks[0].attempts).toHaveLength(1);
    expect(f.job.teamExecution!.tasks[0].attempts[0]).toMatchObject({ process: "running", scopeHeld: true });
  });

  it("keeps existing-team continuation readable but denies delegation when delegation is disabled", async () => {
    const f = await fixture(true, false, async (job, service) => {
      await service.plan({ requestId: "existing-plan", expectedVersion: 0, tasks: [contract("retained")] });
      job.subagentTeam = { version: 1, sequence: 0, agents: [], messages: [] };
      job.multiAgent = false; job.pendingMessage = "Read the existing context";
    });
    const before = structuredClone(f.job.teamExecution);
    const page = await f.group.tool("context", "team_read", { kind: "context", source: "control", characters: 4096 }) as { records: unknown[] };
    expect(page.records.length).toBeGreaterThan(0);
    expect(f.natives[0].ctx.instructions).toContain("Delegation is disabled");
    await expect(f.group.tool("context", "spawn_agent", { task: "Must not start" })).rejects.toThrow();
    await expect(f.group.tool("root", "team_control", { requestId: "no-control", expectedVersion: before!.revision, action: "continue" })).rejects.toThrow();
    expect(f.job.teamExecution).toEqual(before);
    expect(f.job.teamExecution!.tasks[0].attempts).toHaveLength(0); expect(f.natives).toHaveLength(1);
  });

  it.each(["prepare", "runtime"] as const)("preserves live children and stops expansion when main replacement fails during %s", async phase => {
    const f = await fixture();
    await plan(f, [contract("live"), contract("must-not-start", [{ taskId: "live", condition: "produced" }])]);
    await until(() => f.natives.length === 2 && f.job.teamExecution!.tasks[0].attempts[0]?.status === "running");
    const child = f.natives[1], priorRuntime = f.context.childRuntime!;
    if (phase === "runtime") f.context.childRuntime = async candidate => {
      if (candidate.id === f.job.id) throw Error("Replacement runtime unavailable");
      return priorRuntime(candidate);
    };
    let compositeFinished = false; void f.group.done.then(() => { compositeFinished = true; });
    await expect(f.group.switchMainProvider({ home: path.join(f.directory, randomUUID()), prepare: async () => {
      if (phase === "prepare") throw Error("Replacement preparation failed");
      f.job.provider = "gemini"; f.job.model = "gemini-model"; f.job.threadId = undefined; f.job.turnId = undefined;
    } })).rejects.toThrow(/Replacement/);
    expect(child.starts).toBe(1); expect(child.stops).toBe(0); expect(child.closes).toBe(0);
    expect(compositeFinished).toBe(false); expect(f.natives).toHaveLength(2);
    child.emit("chat", "item/completed", { item: { type: "agentMessage", text: "Retained child result after failed switch" } });
    child.resolve({ kind: "completed" });
    expect(await f.group.done).toMatchObject({ kind: "teamStopped" });
    await until(() => f.job.teamExecution!.tasks[0].attempts[0]?.process === "exited");
    await f.service.drainAdmissions();
    expect(f.job.teamExecution!.tasks[1].attempts).toHaveLength(0);
    expect(f.job.subagentTeam!.messages.some(message => message.text === "Retained child result after failed switch")).toBe(true);
    expect(f.natives).toHaveLength(2); expect(child.starts).toBe(1);
  });

  it("hot-switches only the main provider while a live child keeps its attempt and native process", async () => {
    const f = await fixture(); await plan(f, [contract("inspect")]);
    await until(() => f.natives.length === 2 && f.job.teamExecution!.tasks[0].attempts[0]?.status === "running");
    const oldMain = f.natives[0], child = f.natives[1], childThread = child.ctx.job.threadId;
    const attemptId = f.job.teamExecution!.tasks[0].attempts[0].id;
    await f.group.switchMainProvider({ home: path.join(f.directory, randomUUID()), prepare: async () => {
      f.job.provider = "gemini"; f.job.model = "gemini-model"; f.job.threadId = undefined; f.job.turnId = undefined;
    } });
    expect(f.natives).toHaveLength(3);
    expect(oldMain.stops).toBe(1); expect(oldMain.closes).toBeGreaterThan(0);
    expect(child.starts).toBe(1); expect(child.stops).toBe(0); expect(child.closes).toBe(0);
    expect(child.ctx.job.threadId).toBe(childThread);
    expect(child.ctx.job.provider).toBe("codex");
    expect(f.natives[2].ctx.job.provider).toBe("gemini");
    expect(f.job.teamExecution!.tasks[0].attempts).toHaveLength(1);
    expect(f.job.teamExecution!.tasks[0].attempts[0]).toMatchObject({ id: attemptId, process: "running", scopeHeld: true });
  });

  it("retains the structured scope lease when native completion cannot be followed by confirmed close", async () => {
    const f = await fixture(); await plan(f, [contract("inspect")]);
    await until(() => f.natives.length === 2 && f.natives[1].starts === 1);
    f.natives[1].closeError = new ProcessSafetyError("Native child may still own the workspace", Error("unconfirmed process exit"));
    f.natives[1].resolve({ kind: "completed" });
    await until(() => f.job.teamExecution!.tasks[0].attempts[0]?.process === "exit_unknown");
    const attempt = f.job.teamExecution!.tasks[0].attempts[0];
    expect(attempt).toMatchObject({ process: "exit_unknown", scopeHeld: true, status: "uncertain" });
    expect(f.job.teamExecution!.tasks[0].state).not.toBe("accepted");
    expect(f.natives.filter(native => native.ctx.job.id === attempt.agentId)).toHaveLength(1);
  });

  it("never starts a canceled dependency waiter after upstream output arrives", async () => {
    const f = await fixture(); await plan(f, [contract("upstream"), contract("waiting", [{ taskId: "upstream", condition: "produced" }])]);
    await until(() => f.natives.length === 2 && f.job.teamExecution!.tasks[0].attempts[0]?.status === "running");
    await f.service.control({ requestId: randomUUID(), expectedVersion: f.job.teamExecution!.revision, action: "cancel", taskId: "waiting", revision: 1 });
    f.natives[1].emit("chat", "item/completed", { item: { type: "agentMessage", text: "Native report artifact" } });
    f.natives[1].resolve({ kind: "completed" });
    await until(() => f.job.teamExecution!.tasks[0].attempts[0]?.process === "exited");
    await f.service.dispatch();
    const waiting = f.job.teamExecution!.tasks.find(task => task.id === "waiting")!;
    expect(waiting.state).toBe("cancelled"); expect(waiting.attempts).toHaveLength(0);
    expect(f.natives.filter(native => native.ctx.job.id !== f.job.id)).toHaveLength(1);
  });

  it("keeps native report evidence stable when delivery metadata is acknowledged", async () => {
    const f = await fixture(); await plan(f, [contract("inspect")]);
    await until(() => f.natives.length === 2 && f.job.teamExecution!.tasks[0].attempts[0]?.status === "running");
    f.natives[1].emit("chat", "item/completed", { item: { type: "agentMessage", text: "Verified native report body" } });
    f.natives[1].resolve({ kind: "completed" });
    await until(() => !!f.job.teamExecution!.tasks[0].attempts[0]?.reportMessageId &&
      f.job.teamExecution!.tasks[0].attempts[0].artifacts.some(reference => reference.kind === "report"));
    const attempt = f.job.teamExecution!.tasks[0].attempts[0];
    const report = f.job.subagentTeam!.messages.find(message => message.id === attempt.reportMessageId)!;
    const digest = teamReportFingerprint(report);
    const source = () => readContextContinuationSource({ job: f.job, items: [], transcriptPath: path.join(f.home, "chat.jsonl") },
      { source: "reports", id: `reports:${report.id}` });
    const contextDigest = source().records[0].fingerprint;
    expect(attempt.artifacts.find(reference => reference.kind === "report")?.fingerprint).toBe(digest);
    report.deliveredAt = (report.deliveredAt || report.at) + 1000;
    expect(teamReportFingerprint(report)).toBe(digest);
    expect(source().records[0].fingerprint).toBe(contextDigest);
    expect(teamReportFingerprint({ ...report, text: "Corrected body under same report ID" })).not.toBe(digest);
    const page = await f.group.tool("root", "read_messages", { after: report.id - 1, limit: 1 }) as { messages: Array<{ id: number }>; lastMessageId: number };
    expect(page.messages[0].id).toBe(report.id);
    expect(page.lastMessageId).toBe(report.id);
    expect(await f.group.tool("root", "read_messages", { after: page.lastMessageId })).toMatchObject({ messages: [] });
  });

  it("ignores old-main events and checkpoint callbacks after replacement", async () => {
    const f = await fixture(), retired = f.natives[0];
    const observed: Array<[string, unknown]> = [];
    for (const name of ["chat", "usage", "goal", "quota", "approval", "stage"]) f.group.on(name, value => observed.push([name, value]));
    await f.group.switchMainProvider({ home: path.join(f.directory, randomUUID()), prepare: async () => {
      f.job.provider = "gemini"; f.job.model = "gemini-model"; f.job.threadId = undefined;
    } });
    const currentThread = f.job.threadId, count = observed.length;
    retired.emit("chat", "item/completed", { item: { type: "agentMessage", text: "Retired output" } });
    retired.emit("usage", { totalTokens: 999 }); retired.emit("goal", { status: "complete" });
    retired.emit("quota", { codex: { remaining: 0 } }); retired.emit("stage", "Retired stage");
    retired.emit("approval", { id: "late", jobId: f.job.id, title: "Retired approval" });
    expect(observed).toHaveLength(count); expect(f.job.threadId).toBe(currentThread);
    const currentTurn = f.job.turnId, currentBaseline = structuredClone(f.job.contextContinuation), confirms = [...f.confirms];
    await retired.ctx.checkpoint("retired-thread", "retired-turn", true);
    expect(f.job.threadId).toBe(currentThread); expect(f.job.turnId).toBe(currentTurn);
    expect(f.job.contextContinuation).toEqual(currentBaseline); expect(f.confirms).toEqual(confirms);
    f.natives.at(-1)!.emit("stage", "Current stage");
    expect(observed.at(-1)).toEqual(["stage", "Current stage"]);
  });

  it("does not acknowledge an old checkpoint whose persistence completes after root replacement", async () => {
    const f = await fixture(), retired = f.natives[0];
    let release!: () => void;
    f.checkpointPause = { turnId: "inflight-old-turn", wait: new Promise<void>(resolve => { release = resolve; }) };
    const oldCheckpoint = retired.ctx.checkpoint(f.job.threadId!, "inflight-old-turn", true);
    expect(f.job.turnId).toBe("inflight-old-turn");
    await f.group.switchMainProvider({ home: path.join(f.directory, randomUUID()), prepare: async () => {
      f.job.provider = "gemini"; f.job.model = "gemini-model"; f.job.threadId = undefined; f.job.turnId = undefined;
    } });
    const current = { threadId: f.job.threadId, turnId: f.job.turnId, baseline: structuredClone(f.job.contextContinuation), confirms: [...f.confirms] };
    release(); await oldCheckpoint;
    expect(f.job.threadId).toBe(current.threadId); expect(f.job.turnId).toBe(current.turnId);
    expect(f.job.contextContinuation).toEqual(current.baseline); expect(f.confirms).toEqual(current.confirms);
  });

  it("ignores a retired child's checkpoint and usage after rerouting the same agent", async () => {
    const f = await fixture();
    const spawned = await f.group.tool("root", "spawn_agent", { requestId: randomUUID(), task: "Inspect read-only", name: "reviewer" }) as { agentId: string };
    await until(() => f.natives.length === 2 && !!f.natives[1].ctx.job.turnId);
    const retired = f.natives[1];
    await f.group.tool("root", "send_message", { requestId: randomUUID(), agentId: spawned.agentId, text: "Continue with revised input", interrupt: true });
    await until(() => f.natives.length === 3 && !!f.natives[2].ctx.job.turnId);
    const current = f.natives[2], identity = { threadId: current.ctx.job.threadId, turnId: current.ctx.job.turnId,
      pendingMessage: current.ctx.job.pendingMessage, tokenUsage: structuredClone(current.ctx.job.tokenUsage) };
    expect(current.ctx.job.id).toBe(retired.ctx.job.id);
    await retired.ctx.checkpoint("old-child-thread", "old-child-turn", true);
    retired.emit("usage", { totalTokens: 999, inputTokens: 999, outputTokens: 0, cachedInputTokens: 0 });
    expect(current.ctx.job).toMatchObject({ threadId: identity.threadId, turnId: identity.turnId });
    expect(current.ctx.job.pendingMessage).toBe(identity.pendingMessage); expect(current.ctx.job.tokenUsage).toEqual(identity.tokenUsage);
    expect(retired.starts).toBe(1); expect(current.starts).toBe(1);
  });

  it("adopts live same-provider and cross-provider free-text child usage when a graph is enabled", async () => {
    const f = await fixture(true, true);
    for (const provider of ["codex", "gemini"] as const) await f.group.tool("root", "spawn_agent", {
      requestId: randomUUID(), task: `Inspect with ${provider}`, name: provider, provider,
      model: provider === "codex" ? "main-model" : "gemini-model", effort: "high",
    });
    await until(() => f.natives.length === 3 && f.natives.slice(1).every(native => !!native.ctx.job.turnId));
    const children = f.natives.slice(1);
    children.forEach((native, index) => native.emit("usage", { totalTokens: (index + 2) * 10,
      inputTokens: (index + 2) * 10, outputTokens: 0, cachedInputTokens: 0 }));
    await plan(f, [contract("waiting-for-legacy")]);
    const entries = f.job.teamExecution!.budget!.entries.filter(entry => entry.role === "child");
    expect(entries).toHaveLength(2);
    expect(entries.map(entry => entry.jobId).sort()).toEqual(children.map(native => native.ctx.job.id).sort());
    expect(entries.reduce((sum, entry) => sum + entry.reportedTokens, 0)).toBe(50);
    expect(entries.every(entry => entry.process === "running" && entry.measured)).toBe(true);
    expect(f.job.teamExecution!.tasks[0].attempts).toHaveLength(0);
    expect(f.natives).toHaveLength(3);
    await f.service.control({ requestId: randomUUID(), expectedVersion: f.job.teamExecution!.revision,
      action: "cancel", taskId: "waiting-for-legacy", revision: 1 });
    children.forEach(native => native.resolve({ kind: "completed" }));
    await until(() => f.job.teamExecution!.budget!.entries.filter(entry => entry.role === "child").every(entry => entry.process === "exited"));
    expect(f.job.teamExecution!.budget!.entries.filter(entry => entry.role === "child").reduce((sum, entry) => sum + entry.reportedTokens, 0)).toBe(50);
  });

  it("confirms root continuation only for a submitted native turn, not thread creation or uncertain submission", async () => {
    const f = await fixture(false), root = f.natives[0];
    expect(f.job.contextContinuation?.generated).toBeDefined();
    expect(f.job.contextContinuation?.confirmed).toBeUndefined(); expect(f.confirms).toHaveLength(0);
    await root.ctx.checkpoint(f.job.threadId!, "uncertain-turn", false);
    expect(f.job.contextContinuation?.confirmed).toBeUndefined(); expect(f.confirms).toHaveLength(0);
    await root.ctx.checkpoint(f.job.threadId!, "accepted-turn", true);
    expect(f.job.contextContinuation?.confirmed?.target.nativeSessionId).toBe(f.job.threadId);
    expect(f.confirms).toEqual([f.job.id]);
  });
});
