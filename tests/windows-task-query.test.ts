import { expect, it } from "vitest";
import type { Job, Snapshot } from "../src/shared/types";
import { defaultTaskView, filterWorkspaceTasks, parseTaskQuery } from "../src/renderer/windows-task-query";

const job = (id: string, patch: Partial<Job> = {}) => ({ id, title: id, cwd: "C:\\Work Demo", state: "running", createdAt: 1, updatedAt: 1, ...patch }) as Job;
const snapshot = (jobs: Job[], approvals: Snapshot["approvals"] = []) => ({ platform: "win32", jobs, approvals }) as Snapshot;
const view = (query: string) => ({ ...defaultTaskView(), group: "all" as const, query });

it("parses quoted Windows paths literally and refuses malformed filters", () => {
  expect(parseTaskQuery('project:"C:\\Work Demo" -state:completed').terms).toEqual([{ key: "project", value: "C:\\Work Demo", exclude: false }, { key: "state", value: "completed", exclude: true }]);
  expect(parseTaskQuery("C:\\Work").terms[0].key).toBe("text");
  for (const query of ['project:"unfinished', "state:runing", "owner:alice", "is:unknown", "title:", "x".repeat(513)]) expect(parseTaskQuery(query).error).toBeDefined();
});

it("combines state OR groups with project, text, pin and exclusion filters", () => {
  const state = snapshot([job("Production task", { pinned: true }), job("test task", { state: "paused", pinned: true }), job("other", { cwd: "D:\\Work Demo", pinned: true }), job("unpinned")]);
  const selected = { ...view('state:running,paused project:"c:/WORK demo" -title:test'), pinned: true };
  expect(filterWorkspaceTasks(state, selected).jobs.map(job => job.id)).toEqual(["Production task"]);
  expect(filterWorkspaceTasks(state, view("owner:unknown")).jobs).toEqual([]);
});

it("includes pending approvals in attention and prevents archive leaks", () => {
  const state = snapshot([job("approval"), job("error", { state: "needs_attention" }), job("archived", { archived: true })], [{ jobId: "approval", id: "review" }] as Snapshot["approvals"]);
  expect(filterWorkspaceTasks(state, view("is:attention")).jobs.map(job => job.id).sort()).toEqual(["approval", "error"]);
  expect(filterWorkspaceTasks(state, view("")).jobs).toHaveLength(2);
  expect(filterWorkspaceTasks(state, view("is:archived")).jobs.map(job => job.id)).toEqual(["archived"]);
});

it("filters full Windows paths consistently and does not treat unrelated titles as labels", () => {
  const state = snapshot([job("a"), job("b", { title: "Important" })]);
  const annotations = { a: { labels: ["Important"], notes: "check delivery", updatedAt: 1 } };
  expect(filterWorkspaceTasks(state, view("c:/work"), annotations).jobs).toHaveLength(2);
  expect(filterWorkspaceTasks(state, view("label:important has:notes"), annotations).jobs.map(job => job.id)).toEqual(["a"]);
  expect(filterWorkspaceTasks(state, view("-has:notes"), annotations).jobs.map(job => job.id)).toEqual(["b"]);
});

it("does not mutate source jobs when sorting or filtering thousands of tasks", () => {
  const jobs = Array.from({ length: 2000 }, (_, index) => job(String(index), { updatedAt: index }));
  const result = filterWorkspaceTasks(snapshot(jobs), { ...view(""), sort: "updated" });
  expect(result.jobs[0].id).toBe("1999");
  expect(jobs[0].id).toBe("0");
});
