import { afterEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Job } from "../src/shared/types";
import { Store } from "../src/core/store";
import { applyTeamPlan, createTeamState } from "../src/core/team-graph";

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await fs.rm(root, {recursive: true, force: true});
});

function job(root: string, id = "22222222-2222-4222-8222-222222222222"): Job {
  return {id, title: "Ordinary", prompt: "p", cwd: root, mode: "cli", provider: "codex", model: "fixture", effort: "medium",
    bucket: "codex", state: "paused", rotations: 0, createdAt: 1, updatedAt: 1, approvalPolicy: "never", sandbox: "workspaceWrite"};
}
async function store() {
  const root = await fs.mkdtemp(path.join(tmpdir(), "relay-store-recovery-")); roots.push(root);
  return {root, store: new Store(root), read: async () => JSON.parse(await fs.readFile(path.join(root, "state.json"), "utf8"))};
}
/** Fails the next state.json rename after the caller releases it. */
function failNextStateRename() {
  const rename = fs.rename.bind(fs);
  let enter!: () => void, fail!: (error: Error) => void, armed = true;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const outcome = new Promise<void>((_, reject) => { fail = reject; });
  outcome.catch(() => {});
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    if (armed && path.basename(String(to)) === "state.json") { armed = false; enter(); await outcome; }
    return rename(from, to);
  });
  return {entered, fail: () => fail(Object.assign(Error("controlled disk failure"), {code: "EIO"}))};
}

describe("Store failure recovery without team state", () => {
  it("rejects only the failed ordinary batch, persists the save queued behind it, and allows retry", async () => {
    const f = await store(); f.store.data.jobs.push(job(f.root)); await f.store.save();
    const io = failNextStateRename();
    f.store.data.cursor = 1; const failed = f.store.save();
    await io.entered;
    f.store.data.cursor = 2; const queued = f.store.save();
    io.fail();
    await expect(failed).rejects.toThrow("controlled disk failure");
    await expect(queued).resolves.toBeUndefined();
    expect(f.store.writeBlocked).toBe(false);
    expect((await f.read()).cursor).toBe(2);
    f.store.data.cursor = 3; await f.store.save();
    expect((await f.read()).cursor).toBe(3);
    await expect(f.store.resumeWrites()).resolves.toBeUndefined();
  });
});

describe("Store failure recovery with team-managed jobs", () => {
  it("keeps the fail-stop latch for an ordinary failure while a team job is live, until resumeWrites", async () => {
    const f = await store(), owner = job(f.root);
    owner.teamExecution = createTeamState({id: "team", jobId: owner.id, now: 1});
    applyTeamPlan(owner.teamExecution, {requestId: "plan-1", expectedVersion: 0, tasks: [{id: "task", revision: 1, objective: "o"}]}, 2);
    owner.goalCompletion = {version: 1, revision: 0, claims: []};
    f.store.data.jobs.push(owner); await f.store.save();
    const io = failNextStateRename();
    owner.title = "Tentative"; const failed = f.store.save();
    await io.entered;
    const queued = f.store.save();
    io.fail();
    expect((await Promise.allSettled([failed, queued])).map(r => r.status)).toEqual(["rejected", "rejected"]);
    expect(f.store.writeBlocked).toBe(true);
    await expect(f.store.save()).rejects.toThrow("controlled disk failure");
    expect((await f.read()).jobs[0].title).toBe("Ordinary");
    owner.title = "Ordinary"; await f.store.resumeWrites();
    expect(f.store.writeBlocked).toBe(false);
    owner.title = "After resume"; await f.store.save();
    const persisted = (await f.read()).jobs[0];
    expect(persisted.title).toBe("After resume"); expect(persisted.teamExecution).toEqual(owner.teamExecution);
  });
});
