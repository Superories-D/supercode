import { afterEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AppState, Job } from "../src/shared/types";
import type { GoalCompletionClaimsState } from "../src/shared/team-claims";
import { Store, restoreJobFields } from "../src/core/store";
import { applyTeamPlan, createTeamState } from "../src/core/team-graph";
import { buildContextContinuation, confirmContextContinuation } from "../src/core/context-continuation";

function deferred() {
  let resolve!: () => void, reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const clean of cleanup.splice(0)) await clean(); vi.restoreAllMocks(); });
async function fixture() {
  const root = await fs.mkdtemp(path.join(tmpdir(), "relay-store-team-"));
  const store = new Store(root);
  const job: Job = {id: "11111111-1111-4111-8111-111111111111", title: "Committed title", prompt: "Keep durable history", cwd: root,
    mode: "cli", provider: "codex", model: "fixture", effort: "medium", bucket: "codex", state: "paused", rotations: 0,
    createdAt: 1, updatedAt: 1, approvalPolicy: "never", sandbox: "workspaceWrite", multiAgent: true};
  job.teamExecution = createTeamState({id: "team", jobId: job.id, now: 1});
  applyTeamPlan(job.teamExecution, {requestId: "plan-1", expectedVersion: 0, tasks: [{id: "task", revision: 1, objective: "Original objective"}]}, 2);
  job.goalCompletion = {version: 1, revision: 0, claims: []};
  store.data.jobs.push(job); await store.save();
  const nativeRename = fs.rename.bind(fs), committed: AppState[] = [], gates: ReturnType<typeof deferred>[] = [];
  let next: {entered: ReturnType<typeof deferred>; gate: ReturnType<typeof deferred>} | undefined;
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (path.basename(String(to)) === "state.json" && next) {
      const controlled = next; next = undefined; controlled.entered.resolve(); await controlled.gate.promise;
    }
    await nativeRename(from, to);
    if (path.basename(String(to)) === "state.json") committed.push(JSON.parse(await fs.readFile(to, "utf8")) as AppState);
  });
  cleanup.push(async () => { for (const gate of gates) gate.resolve(); await store.save().catch(() => {}); vi.restoreAllMocks(); await fs.rm(root, {recursive: true, force: true}); });
  function holdRename() { const entered = deferred(), gate = deferred(); gates.push(entered, gate); next = {entered, gate}; return {entered: entered.promise, gate}; }
  function draft() {
    const state = structuredClone(job.teamExecution!);
    applyTeamPlan(state, {requestId: `plan-${state.revision + 1}`, expectedVersion: state.revision,
      tasks: [{id: "task", revision: state.tasks[0].currentRevision + 1, objective: "New durable objective"}]}, 3);
    return state;
  }
  const goal = (): GoalCompletionClaimsState => ({version: 1, revision: job.goalCompletion!.revision + 1, claims: []});
  const read = async () => JSON.parse(await fs.readFile(path.join(root, "state.json"), "utf8")) as AppState;
  return {root, store, job, committed, holdRename, draft, goal, read};
}

describe("Store staged team transactions", () => {
  it("publishes graph and goal only after successful atomic rename and snapshots the supplied draft", async () => {
    const f = await fixture(), oldTeam = f.job.teamExecution, oldGoal = f.job.goalCompletion;
    const draft = f.draft(), expected = structuredClone(draft), goal = f.goal();
    const gate = f.holdRename(), pending = f.store.saveTeam(f.job, draft, goal);
    await gate.entered;
    expect(f.job.teamExecution).toBe(oldTeam); expect(f.job.goalCompletion).toBe(oldGoal);
    expect((await f.read()).jobs[0].teamExecution).toEqual(oldTeam);
    draft.title = "Caller modified the submitted object"; goal.revision = 99;
    gate.gate.resolve(); await pending;
    const disk = (await f.read()).jobs[0];
    expect(f.job.teamExecution).toEqual(expected); expect(f.job.teamExecution).not.toBe(draft);
    expect(disk.teamExecution).toEqual(expected); expect(disk.goalCompletion?.revision).toBe(1); expect(f.job.goalCompletion?.revision).toBe(1);
    expect(f.committed).toHaveLength(1); expect(f.committed[0].jobs[0].teamExecution?.tasks[0].revisions).toHaveLength(2);
  });

  it("latches all queued writers on failure and cannot resurrect tentative reports or a failed graph", async () => {
    const f = await fixture(), oldTeam = structuredClone(f.job.teamExecution), oldGoal = structuredClone(f.job.goalCompletion);
    const oldReports = f.job.subagentTeam, oldContext = f.job.contextContinuation, gate = f.holdRename();
    const failed = f.store.saveTeam(f.job, f.draft(), f.goal());
    await gate.entered;
    f.job.subagentTeam = {version: 1, sequence: 1, agents: [], messages: [{id: 1, agentId: "child", name: "Child", kind: "result", text: "Tentative failed message", at: 4}]};
    f.job.contextContinuation = {version: 1, jobId: f.job.id, conversationId: f.job.id, fallbackReason: "Tentative uncommitted context"};
    const ordinary = f.store.save().catch(error => {
      // The original owners restore their tentative histories after the shared failure.
      f.job.subagentTeam = oldReports; f.job.contextContinuation = oldContext; throw error;
    });
    const queuedTeam = f.store.saveTeam(f.job, f.draft(), f.goal());
    const settled = Promise.allSettled([failed, ordinary, queuedTeam]);
    expect(f.job.teamExecution).toEqual(oldTeam); expect((await f.read()).jobs[0].teamExecution).toEqual(oldTeam);
    gate.gate.reject(Object.assign(Error("controlled rename failure"), {code: "EIO"}));
    expect((await settled).map(result => result.status)).toEqual(["rejected", "rejected", "rejected"]);
    expect(f.committed).toHaveLength(0);
    const persisted = (await f.read()).jobs[0];
    expect(persisted.teamExecution).toEqual(oldTeam); expect(persisted.goalCompletion).toEqual(oldGoal);
    expect(persisted.subagentTeam).toBeUndefined(); expect(persisted.contextContinuation).toBeUndefined();
    expect(f.job.teamExecution).toEqual(oldTeam); expect(f.job.goalCompletion).toEqual(oldGoal);
    await expect(f.store.save()).rejects.toThrow(); await expect(f.store.saveTeam(f.job, f.draft(), f.goal())).rejects.toThrow();
    expect(f.committed).toHaveLength(0); expect((await fs.readdir(f.root)).some(name => name.endsWith(".tmp"))).toBe(false);
    // The fixture has no native process. The caller has completed its owner rollback before reopening writes.
    await f.store.resumeWrites(); f.job.title = "Fresh operation after confirmed idle"; await f.store.save();
    const resumed = (await f.read()).jobs[0];
    expect(resumed.title).toBe("Fresh operation after confirmed idle"); expect(resumed.teamExecution).toEqual(oldTeam);
    expect(resumed.subagentTeam).toBeUndefined(); expect(resumed.contextContinuation).toBeUndefined(); expect(f.committed).toHaveLength(1);
  });

  it("refuses to resume a failed writer when durable state changed outside the committed snapshot", async () => {
    const f = await fixture(), original = await fs.readFile(path.join(f.root, "state.json"), "utf8"), gate = f.holdRename();
    const pending = f.store.saveTeam(f.job, f.draft(), f.goal());
    const failure = pending.then(() => "unexpected success", () => "rejected");
    await gate.entered; gate.gate.reject(Object.assign(Error("controlled IO failure"), {code: "EIO"}));
    expect(await failure).toBe("rejected");
    const foreign = JSON.parse(original) as AppState; foreign.jobs[0].title = "External durable writer";
    await fs.writeFile(path.join(f.root, "state.json"), JSON.stringify(foreign), "utf8");
    await expect(f.store.resumeWrites()).rejects.toThrow(); await expect(f.store.save()).rejects.toThrow();
    expect((await f.read()).jobs[0].title).toBe("External durable writer");
    await fs.writeFile(path.join(f.root, "state.json"), original, "utf8");
    await f.store.resumeWrites(); await f.store.save();
    expect((await f.read()).jobs[0].teamExecution).toEqual(f.job.teamExecution); expect(f.committed).toHaveLength(1);
  });

  it("rebases queued old ordinary snapshots over the successful graph/goal commit", async () => {
    const f = await fixture(), oldVersion = f.job.teamExecution!.revision;
    const gate = f.holdRename(); f.job.title = "First ordinary update"; const first = f.store.save();
    await gate.entered;
    const next = f.draft(), nextGoal = f.goal(), staged = f.store.saveTeam(f.job, next, nextGoal);
    // This snapshot intentionally still contains the old committed service-owned fields.
    f.job.title = "Last ordinary update"; const last = f.store.save();
    expect(f.job.teamExecution!.revision).toBe(oldVersion); gate.gate.resolve();
    await Promise.all([first, staged, last]);
    const persisted = (await f.read()).jobs[0];
    expect(persisted.title).toBe("Last ordinary update"); expect(persisted.teamExecution).toEqual(next); expect(persisted.goalCompletion).toEqual(nextGoal);
    expect(f.job.teamExecution).toEqual(next); expect(f.job.goalCompletion).toEqual(nextGoal);
    expect(f.committed.map(snapshot => snapshot.jobs[0].teamExecution!.revision)).toEqual([oldVersion, next.revision, next.revision]);
    expect(f.committed.map(snapshot => snapshot.jobs[0].goalCompletion!.revision)).toEqual([0, 1, 1]);
  });

  it("does not coalesce two staged team transactions across an ordinary save", async () => {
    const f = await fixture(), gate = f.holdRename(), second = f.draft();
    const third = structuredClone(second);
    applyTeamPlan(third, {requestId: "plan-3", expectedVersion: third.revision, tasks: [{id: "task", revision: 3, objective: "Third immutable objective"}]}, 4);
    const one = f.store.saveTeam(f.job, second, {version: 1, revision: 1, claims: []}); await gate.entered;
    f.job.title = "Interleaved ordinary metadata"; const ordinary = f.store.save();
    const two = f.store.saveTeam(f.job, third, {version: 1, revision: 2, claims: []}); gate.gate.resolve();
    await Promise.all([one, ordinary, two]);
    expect(f.committed.map(snapshot => snapshot.jobs[0].teamExecution!.revision)).toEqual([2, 2, 3]);
    expect((await f.read()).jobs[0].teamExecution!.tasks[0].revisions.map(contract => contract.revision)).toEqual([1, 2, 3]);
    expect(f.job.teamExecution!.revision).toBe(3); expect(f.job.goalCompletion!.revision).toBe(2);
  });

  it("restoreJobFields rolls back caller fields while preserving newer team, report, agent and continuation histories", async () => {
    const f = await fixture(), previous = structuredClone(f.job);
    const next = f.draft(); await f.store.saveTeam(f.job, next, f.goal());
    f.job.subagentTeam = {version: 1, sequence: 1, agents: [], messages: [{id: 1, agentId: "child", name: "Child", kind: "result", text: "New durable report", at: 5, deliveredAt: 6}]};
    f.job.agents = [{threadId: "child-thread", name: "Child", status: "completed", updatedAt: 5}];
    const built = buildContextContinuation({job: f.job, items: [], reports: f.job.subagentTeam.messages, transcriptPath: path.join(f.root, "journal.jsonl"),
      now: 7, target: {provider: "codex", runtimeHomeId: "home", startupId: "start"}});
    f.job.contextContinuation = confirmContextContinuation(built.state, {jobId: f.job.id, conversationId: f.job.id, startupId: "start", checkpointId: built.checkpointId!, nativeSessionId: "native", at: 8});
    const protectedFields = {team: f.job.teamExecution, goal: f.job.goalCompletion, reports: f.job.subagentTeam, agents: f.job.agents, continuation: f.job.contextContinuation};
    f.job.title = "Failed outer operation"; f.job.lastError = "Uncommitted caller field"; f.job.model = "uncommitted-model";
    restoreJobFields(f.job, previous);
    expect(f.job.title).toBe(previous.title); expect(f.job.model).toBe(previous.model); expect(f.job.lastError).toBeUndefined();
    expect(f.job.teamExecution).toBe(protectedFields.team); expect(f.job.goalCompletion).toBe(protectedFields.goal);
    expect(f.job.subagentTeam).toBe(protectedFields.reports); expect(f.job.agents).toBe(protectedFields.agents); expect(f.job.contextContinuation).toBe(protectedFields.continuation);
    await f.store.save(); const persisted = (await f.read()).jobs[0];
    expect(persisted.teamExecution!.revision).toBe(2); expect(persisted.goalCompletion!.revision).toBe(1);
    expect(persisted.subagentTeam!.messages[0]).toMatchObject({text: "New durable report", deliveredAt: 6});
    expect(persisted.contextContinuation!.confirmed!.reportWatermark).toBe(1); expect(persisted.agents![0].threadId).toBe("child-thread");
  });
});
