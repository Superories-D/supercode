import { expect, it } from "vitest";
import type { Job, Snapshot } from "../src/shared/types";
import { recentWorkspaceJobs, workspaceAttention, workspaceProjects, workspaceSummary, workspaceReadiness, resolveWorkspaceSet } from "../src/renderer/windows-workspace";

function job(id: string, patch: Partial<Job> = {}): Job {
  return { id, title: id, cwd: "C:\\Work\\Demo", state: "queued", updatedAt: 1, createdAt: 1, ...patch } as Job;
}
function snapshot(jobs: Job[], approvals: Snapshot["approvals"] = []) {
  return { jobs, approvals, platform: "win32" } as Snapshot;
}

it("summarizes actual visible jobs and deduplicates pending approvals", () => {
  const value = snapshot([job("active"), job("error", { state: "needs_attention" }), job("done", { state: "completed" }), job("archived", { archived: true })], [
    { jobId: "active", id: "a" }, { jobId: "active", id: "b" }, { jobId: "archived", id: "c" }, { jobId: "missing", id: "d" },
  ] as Snapshot["approvals"]);
  expect(workspaceSummary(value)).toEqual({ active: 2, attention: 2, recovering: 0, completed: 1, total: 3 });
  expect([...workspaceAttention(value)]).toEqual(["active", "error"]);
});

it("groups Windows projects by canonical path without merging same basenames", () => {
  const value = snapshot([job("a"), job("b", { cwd: "c:/WORK/demo/", updatedAt: 5 }), job("other", { cwd: "D:\\Work\\Demo" }), job("worktree", { cwd: "C:\\Work\\tree", projectCwd: "C:\\Work\\Demo" })]);
  const result = workspaceProjects(value, [{ id: "p", cwd: "C:\\Work\\Demo", name: "My project", pinned: true }]);
  expect(result).toHaveLength(2);
  expect(result[0].title).toBe("My project");
  expect(result[0].jobs.map(job => job.id)).toEqual(["b", "a", "worktree"]);
  expect(result[1].cwd).toBe("D:\\Work\\Demo");
});

it("keeps empty registered projects and respects bounded recent results without reordering source", () => {
  const jobs = [job("first"), job("second", { updatedAt: 8 }), job("archived", { archived: true, updatedAt: 9 })];
  const result = workspaceProjects(snapshot(jobs), [{ id: "new", cwd: "Z:\\New", name: "Empty", pinned: true }]);
  expect(result[0].jobs).toEqual([]);
  expect(recentWorkspaceJobs(jobs, 1).map(job => job.id)).toEqual(["second"]);
  expect(jobs[0].id).toBe("first");
});

it("never marks unverified CLI or unknown/disabled accounts as ready", () => {
  const state = { ...snapshot([]), accounts: [{ enabled: true, status: "unknown" }, { enabled: false, status: "ready" }] } as Snapshot;
  const steps = workspaceReadiness(state, [], { phase: "verifying", path: "codex.exe" });
  expect(steps.map(step => step.complete)).toEqual([false, false, false, false]);
  expect(steps[1].attention).toBe(true);
  expect(workspaceReadiness(state, [], undefined)[0].complete).toBe(false);
});

it("derives onboarding progress from verified runtime, account, project and real chat evidence", () => {
  const state = { ...snapshot([job("imported", { historySource: { threadId: "external" } as Job["historySource"] })]), accounts: [{ enabled: true, status: "ready" }] } as Snapshot;
  const projects = [{ id: "p", cwd: "C:\\Work", name: "Work", pinned: false }];
  expect(workspaceReadiness(state, projects, { phase: "ready" }).map(step => step.complete)).toEqual([true, true, true, false]);
  state.jobs.push(job("owned"));
  expect(workspaceReadiness(state, projects, { phase: "ready" }).every(step => step.complete)).toBe(true);
});

it("working sets keep missing IDs separate and do not substitute identical titles", () => {
  const jobs = [job("new", { title: "Release" }), job("kept", { archived: true })];
  expect(resolveWorkspaceSet(["old", "kept", "old"], jobs)).toEqual({ jobs: [jobs[1]], missing: ["old"] });
});
