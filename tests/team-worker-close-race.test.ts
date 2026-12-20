import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { SubagentWorker } from "../src/core/subagent-worker";
import { TeamExecutionService } from "../src/core/team-execution-service";
import { createTeamBudgetAdapter, teamBudgetSummary } from "../src/core/team-budget";
import { createTeamState } from "../src/core/team-graph";
import type { Outcome, WorkerAuth, WorkerContext } from "../src/core/worker";
import type { Job } from "../src/shared/types";
import type { TeamExecutionState, TeamTaskContract } from "../src/shared/team-execution";

const auth: WorkerAuth = { accessToken: "test", chatgptAccountId: "test", chatgptPlanType: "plus" };
const models = [{ id: "main-model", model: "main-model", displayName: "Main", description: "Test",
  defaultReasoningEffort: "high", supportedReasoningEfforts: [{ reasoningEffort: "high" as const, description: "High" }] }];
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
class NativeWorker extends EventEmitter {
  resolve!: (outcome: Outcome) => void;
  done = new Promise<Outcome>(resolve => { this.resolve = resolve; });
  starts = 0;
  constructor(readonly ctx: WorkerContext) { super(); }
  async start(_auth: WorkerAuth) { this.starts++; await this.ctx.checkpoint(randomUUID(), randomUUID()); }
  async stop() { this.resolve({ kind: "interrupted" }); }
  async close() {}
  respond(_id: string, _value: unknown) {}
  async steer(_text: string) {}
  async quota() { return {}; }
  async operation() { return {}; }
}
type Fixture = { directory: string; home: string; job: Job; ctx: WorkerContext; group: SubagentWorker;
  service: TeamExecutionService; workers: NativeWorker[]; releases: Array<() => void>;
  persist?: (draft: TeamExecutionState) => Promise<void> };
const fixtures: Fixture[] = [];
async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "relay-team-close-"));
  const home = path.join(directory, randomUUID()); await fs.mkdir(home);
  await fs.writeFile(path.join(home, "owned.txt"), "original");
  const job: Job = { id: randomUUID(), title: "Close race", prompt: "Coordinate", cwd: home, mode: "cli",
    model: "main-model", effort: "high", bucket: "codex", state: "running", multiAgent: true,
    approvalPolicy: "on-request", sandbox: "workspaceWrite", rotations: 0, createdAt: 1, updatedAt: 1 };
  job.teamExecution = createTeamState({ id: randomUUID(), jobId: job.id, now: 1 });
  let value!: Fixture;
  const service = new TeamExecutionService({ job, persist: async draft => { await value.persist?.(draft); },
    models: () => models, gates: () => [],
    budget: createTeamBudgetAdapter({ projectHooks: () => undefined, activeJobs: () => [] }) });
  const ctx: WorkerContext = { job, home, cli: "fake", resumePrompt: "resume", team: service,
    checkpoint: async (threadId, turnId) => { job.threadId = threadId; job.turnId = turnId; },
    shouldStart: () => true, refresh: async () => auth, persist: async () => {},
    providerModels: async () => models, prepareContinuation: async () => undefined };
  const workers: NativeWorker[] = [];
  const group = new SubagentWorker(ctx, context => { const worker = new NativeWorker(context); workers.push(worker); return worker; });
  value = { directory, home, job, ctx, group, service, workers, releases: [] };
  fixtures.push(value); return value;
}
function hold(f: Fixture) { const gate = deferred(); f.releases.push(gate.resolve); return gate; }
const contract = (): TeamTaskContract => ({ id: "inspect", revision: 1, objective: "Read the owned file", inputs: [],
  dependsOn: [], scope: { mode: "read", paths: [{ path: "owned.txt", kind: "file" }] },
  artifacts: [{ id: "report", kind: "report", description: "Findings", required: true }],
  conditions: [{ id: "review", kind: "manual", text: "Review", artifactIds: ["report"] }],
  assignment: { provider: "codex", model: "main-model", effort: "high" } });
async function plan(f: Fixture) {
  return f.service.plan({ requestId: randomUUID(), expectedVersion: f.job.teamExecution!.revision, tasks: [contract()] });
}
async function pendingClose(f: Fixture) {
  let finished = false;
  const closing = f.group.close().then(() => { finished = true; });
  await turn(); expect(finished).toBe(false);
  return { closing };
}
function noOpenReservations(f: Fixture) {
  expect(f.job.teamExecution!.tasks.flatMap(task => task.attempts).every(attempt => !attempt.scopeHeld && attempt.process === "exited")).toBe(true);
  expect(f.job.teamExecution!.budget!.entries.every(entry => entry.process === "exited")).toBe(true);
  expect(teamBudgetSummary(f.job.teamExecution!).reserved).toBe(0);
}
afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    for (const release of f.releases) release();
    await f.group.stop(); await f.group.close();
    await fs.rm(f.directory, { recursive: true, force: true });
  }
  vi.restoreAllMocks();
});

it.each(["mainStart", "prepareContinuation"] as const)("waits for initial %s and refunds a root that never started", async phase => {
  const f = await fixture(), entered = deferred(), release = hold(f);
  if (phase === "mainStart") {
    const original = f.service.mainStart.bind(f.service);
    vi.spyOn(f.service, "mainStart").mockImplementation(async (...args) => {
      const admission = await original(...args); entered.resolve(); await release.promise; return admission;
    });
  } else f.ctx.prepareContinuation = async () => {
    entered.resolve(); await release.promise; await fs.readFile(path.join(f.home, "owned.txt")); return undefined;
  };
  const starting = f.group.start(auth); await entered.promise;
  const { closing } = await pendingClose(f);
  release.resolve(); await Promise.all([starting, closing]);
  expect(f.workers).toHaveLength(0); noOpenReservations(f);
  expect(f.job.teamExecution!.budget!.entries[0].outcome).toBe("not-started");
  expect(teamBudgetSummary(f.job.teamExecution!).exposureTokens).toBe(0);
});

it.each(["mainStart", "prepareContinuation"] as const)("drains a scheduled root waiting for %s without starting a replacement", async phase => {
  const f = await fixture(); await f.group.start(auth);
  const entered = deferred(), release = hold(f);
  if (phase === "mainStart") {
    const original = f.service.mainStart.bind(f.service);
    vi.spyOn(f.service, "mainStart").mockImplementation(async (...args) => {
      const admission = await original(...args); entered.resolve(); await release.promise; return admission;
    });
  } else f.ctx.prepareContinuation = async () => { entered.resolve(); await release.promise; return undefined; };
  f.job.subagentTeam!.messages.push({ id: 1, agentId: randomUUID(), name: "reviewer", kind: "progress", text: "Retained report", at: 1 });
  f.workers[0].resolve({ kind: "completed" }); await entered.promise;
  const { closing } = await pendingClose(f);
  release.resolve(); await closing;
  expect(f.workers).toHaveLength(1); noOpenReservations(f);
  expect(f.job.teamExecution!.budget!.entries.at(-1)!.outcome).toBe("not-started");
});

it("waits for a structured child's continuation preparation and releases its scope and budget", async () => {
  const f = await fixture(); await f.group.start(auth);
  const entered = deferred(), release = hold(f);
  f.ctx.prepareContinuation = async candidate => {
    if (candidate !== f.job) { entered.resolve(); await release.promise; await fs.readFile(path.join(f.home, "owned.txt")); }
    return undefined;
  };
  await plan(f); await entered.promise;
  const { closing } = await pendingClose(f);
  release.resolve(); await closing;
  expect(f.workers).toHaveLength(1); noOpenReservations(f);
  expect(f.job.teamExecution!.budget!.entries.find(entry => entry.role === "child")!.outcome).toBe("not-started");
});

it.each(["paused", "limited", "unknown"] as const)("does not invoke a reserved child when the native goal becomes %s during runtime acquisition", async change => {
  const f = await fixture(); await f.group.start(auth);
  f.job.goal = { threadId: f.job.threadId!, objective: "Preserve native goal controls", status: "active",
    tokenBudget: 100, tokensUsed: 0, timeUsedSeconds: 7, createdAt: 1, updatedAt: 1 };
  const entered = deferred(), release = hold(f), runtimeRelease = vi.fn(async () => {});
  f.ctx.childRuntime = async () => {
    entered.resolve(); await release.promise;
    return { auth, cli: "fake", models, refresh: async () => auth, release: runtimeRelease };
  };
  await plan(f); await entered.promise;
  expect(f.job.teamExecution!.tasks[0].attempts[0].process).toBe("not_started");
  if (change === "paused") f.job.goal.status = "paused";
  else f.job.goal.tokensUsed = change === "limited" ? 100 : undefined as unknown as number;
  const controlledGoal = structuredClone(f.job.goal);
  release.resolve();
  await vi.waitFor(() => expect(f.job.teamExecution!.tasks[0].attempts[0].observationPending).toBe(false));
  await f.service.drainAdmissions();
  const attempt = f.job.teamExecution!.tasks[0].attempts[0];
  expect(attempt).toMatchObject({ process: "exited", scopeHeld: false, nativeOutcome: "not-started" });
  expect(f.job.teamExecution!.tasks[0].attempts).toHaveLength(1);
  const childBudget = f.job.teamExecution!.budget!.entries.find(entry => entry.role === "child")!;
  expect(childBudget).toMatchObject({ process: "exited", outcome: "not-started", measured: false });
  expect(childBudget.startedAt).toBeUndefined();
  expect(f.workers).toHaveLength(1); expect(runtimeRelease).toHaveBeenCalledOnce();
  expect(f.job.goal).toEqual(controlledGoal); expect(f.job.stopIntent).toBeUndefined();
});

it("drains a team pump whose admission is still being saved when close detaches it", async () => {
  const f = await fixture(); await f.group.start(auth);
  const entered = deferred(), release = hold(f); let held = false;
  f.persist = async draft => {
    if (!held && draft.tasks.some(task => task.attempts.length)) { held = true; entered.resolve(); await release.promise; }
  };
  await plan(f); await entered.promise;
  const { closing } = await pendingClose(f);
  release.resolve(); await closing;
  expect(f.workers).toHaveLength(1); noOpenReservations(f);
  expect(f.job.teamExecution!.tasks[0].attempts).toHaveLength(1);
  expect(f.job.teamExecution!.budget!.entries.find(entry => entry.role === "child")!.outcome).toBe("not-started");
});

it("waits for a structured spawn receipt to save and settles its admission without starting a child", async () => {
  const f = await fixture(); await f.group.start(auth);
  const entered = deferred(), release = hold(f);
  f.ctx.persist = async () => {
    if (f.job.subagentTeam!.agents.length) { entered.resolve(); await release.promise; }
  };
  await plan(f); await entered.promise;
  const { closing } = await pendingClose(f);
  release.resolve(); await closing;
  expect(f.workers).toHaveLength(1); noOpenReservations(f);
  expect(f.job.teamExecution!.budget!.entries.find(entry => entry.role === "child")!.outcome).toBe("not-started");
});

it.each(["prepare", "runtime"] as const)("waits for a provider switch delayed during %s and releases an unused runtime", async phase => {
  const f = await fixture(); await f.group.start(auth);
  const entered = deferred(), release = hold(f), runtimeRelease = vi.fn(async () => {});
  f.ctx.childRuntime = async () => {
    if (phase === "runtime") { entered.resolve(); await release.promise; }
    return { auth, cli: "fake", models, refresh: async () => auth, release: runtimeRelease };
  };
  const switching = f.group.switchMainProvider({ home: f.home, prepare: async () => {
    if (phase === "prepare") { entered.resolve(); await release.promise; }
  } });
  await entered.promise;
  const { closing } = await pendingClose(f);
  release.resolve(); await Promise.all([switching, closing]);
  expect(f.workers).toHaveLength(1); noOpenReservations(f);
  expect(runtimeRelease).toHaveBeenCalledTimes(phase === "runtime" ? 1 : 0);
});

it("ignores a dispatch queued behind a save when its executor detaches before the serial callback runs", async () => {
  const f = await fixture(); await f.group.start(auth);
  const entered = deferred(), release = hold(f); let held = false;
  f.persist = async draft => {
    if (!held && draft.tasks.length) { held = true; entered.resolve(); await release.promise; }
  };
  const planning = plan(f); await entered.promise;
  const dispatching = f.service.dispatch();
  const closing = f.group.close(); release.resolve();
  await expect(dispatching).resolves.toBeUndefined(); await planning; await closing;
  expect(f.job.teamExecution!.tasks[0].attempts).toHaveLength(0); noOpenReservations(f);
});

it("keeps ownership of an exited child until its final workspace observation has finished", async () => {
  const f = await fixture(); await f.group.start(auth);
  const entered = deferred(), release = hold(f);
  const original = f.service.completed.bind(f.service);
  vi.spyOn(f.service, "completed").mockImplementation(async (...args) => {
    if (args[2] === "completed") { entered.resolve(); await release.promise; await fs.readFile(path.join(f.home, "owned.txt")); }
    return original(...args);
  });
  await plan(f);
  await vi.waitFor(() => expect(f.workers).toHaveLength(2));
  f.workers[1].resolve({ kind: "completed" }); await entered.promise;
  const { closing } = await pendingClose(f);
  release.resolve(); await closing;
  expect(f.job.teamExecution!.tasks[0].attempts[0].observationPending).toBe(false); noOpenReservations(f);
});

it("finishes close invoked by a failing schedule driver without waiting on itself", async () => {
  const f = await fixture(); await f.group.start(auth);
  f.ctx.prepareContinuation = async () => { throw Error("Continuation preparation failed"); };
  f.job.subagentTeam!.messages.push({ id: 1, agentId: randomUUID(), name: "reviewer", kind: "progress", text: "Retained report", at: 1 });
  f.workers[0].resolve({ kind: "completed" });
  await expect(f.group.done).resolves.toMatchObject({ kind: "error" }); await f.group.close();
  expect(f.workers).toHaveLength(1); noOpenReservations(f);
});
