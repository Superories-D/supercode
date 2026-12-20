import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { expect, it } from "vitest";
import { createTeamBudgetAdapter } from "../src/core/team-budget";
import { TeamExecutionService } from "../src/core/team-execution-service";
import { applyTeamPlan, createTeamState } from "../src/core/team-graph";
import type { Job } from "../src/shared/types";
import type { TeamTaskContract } from "../src/shared/team-execution";
const task = (id: string, file: string, dependencies: string[] = []): TeamTaskContract => ({ id, revision: 1, objective: id, inputs: [], dependsOn: dependencies.map(taskId => ({ taskId, condition: "accepted" })), artifacts: [], conditions: [{ id: "review", text: "Review required", kind: "manual" }], scope: { mode: "write", paths: [{ path: file, kind: "file" }] } });
it("previews competing leases and diamond dependencies without mutating the durable graph", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "team-preview-"));
  try {
    const state = createTeamState({ id: "team", jobId: "job", title: "Preview", now: 1 });
    applyTeamPlan(state, { requestId: "plan", expectedVersion: 0, tasks: [task("interface", "interface.md"), task("frontend", "frontend.ts", ["interface"]), task("backend", "backend.ts", ["interface"]), task("review", "review.md", ["frontend", "backend"]), task("competing", "interface.md")] }, 2);
    const job = { id: "job", cwd, mode: "cli", multiAgent: true, provider: "codex", model: "test-model", effort: "", teamExecution: state } as Job;
    let saves = 0;
    const service = new TeamExecutionService({ job, persist: async () => { saves++; }, now: () => 3, gates: () => [], models: () => [{ id: "test-model", model: "test-model", isDefault: true }] as any });
    const original = JSON.stringify(state), preview = await service.preview({ limit: 20 });
    expect(preview.executable).toEqual(["interface"]);
    expect(preview.waiting.find(row => row.taskId === "competing")?.reasons.some(reason => reason.code === "scope_conflict" && reason.taskId === "interface")).toBe(true);
    expect(preview.waiting.find(row => row.taskId === "review")?.reasons.filter(reason => reason.code === "dependency").length).toBe(2);
    expect(JSON.stringify(job.teamExecution)).toBe(original); expect(saves).toBe(0);
    const again = await service.preview({ limit: 20 }); expect(again.executable).toEqual(preview.executable); expect(saves).toBe(0);
  } finally { await fs.rm(cwd, { recursive: true, force: true }); }
});


it.each([2, 1])("projects one necessary main slot into capacity %i without durable ledger writes", async capacity => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "team-preview-main-"));
  try {
    const state = createTeamState({id: "team", jobId: "root", title: "Main admission", now: 1});
    applyTeamPlan(state, {requestId: "plan", expectedVersion: 0, tasks: [task("first", "first.txt"), task("second", "second.txt")]}, 2);
    state.budget = {version: 1, policyRevision: 1, rules: {enabled: true, capacity, unknownTokens: "allow"}, entries: []};
    const job = {id: "root", cwd, mode: "cli", multiAgent: true, provider: "codex", model: "test-model", effort: "", teamExecution: state} as Job;
    const budget = createTeamBudgetAdapter({projectHooks: () => undefined, activeJobs: () => [], now: () => 3});
    let saves = 0;
    const service = new TeamExecutionService({job, budget, persist: async () => { saves++; }, now: () => 3, gates: () => [], models: () => [{id: "test-model", model: "test-model", isDefault: true}] as any});
    const ledger = state.budget, original = JSON.stringify(state);
    for (let pass = 0; pass < 2; pass++) {
      const preview = await service.preview({limit: 20});
      expect("mainAdmission" in preview && preview.mainAdmission).toEqual({required: true, allowed: true, reasons: []});
      expect(preview.executable).toEqual(capacity === 2 ? ["first"] : []);
      expect(preview.waiting.map(row => row.taskId)).toEqual(capacity === 2 ? ["second"] : ["first", "second"]);
      expect(preview.waiting.every(row => row.reasons.some(reason => reason.code === "budget" && /capacity/i.test(reason.message)))).toBe(true);
      expect(saves).toBe(0); expect(job.teamExecution).toBe(state); expect(state.budget).toBe(ledger);
      expect(state.budget.entries).toEqual([]); expect(JSON.stringify(state)).toBe(original);
    }
  } finally { await fs.rm(cwd, {recursive: true, force: true}); }
});

it("does not simulate a second main reservation when an executor remains attached after main exit", async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "team-preview-attached-"));
  try {
    const state = createTeamState({id: "team", jobId: "root", title: "Attached executor", now: 1});
    applyTeamPlan(state, {requestId: "plan", expectedVersion: 0, tasks: [task("first", "first.txt"), task("second", "second.txt")]}, 2);
    state.budget = {version: 1, policyRevision: 1, rules: {enabled: true, capacity: 1, unknownTokens: "allow"}, entries: []};
    const job = {id: "root", cwd, mode: "cli", multiAgent: true, provider: "codex", model: "test-model", effort: "", teamExecution: state} as Job;
    const budget = createTeamBudgetAdapter({projectHooks: () => undefined, activeJobs: () => [], now: () => 3});
    budget.reserveMain(state, {attemptId: "actual-main", admissionId: "actual-main-admission", job});
    await budget.startedMain(state, "actual-main", job);
    await budget.settleMain(state, "actual-main", job, true, "completed");
    expect(state.budget.entries[0].process).toBe("exited");
    let saves = 0, starts = 0;
    const service = new TeamExecutionService({job, budget, persist: async () => { saves++; }, now: () => 4, gates: () => [], models: () => [{id: "test-model", model: "test-model", isDefault: true}] as any});
    const executor = {available: () => false, activeAgentIds: () => [], start: async () => { starts++; }, stop: async () => {}};
    const original = JSON.stringify(state), ledger = state.budget;
    service.attach(executor);
    try {
      const preview = await service.preview({limit: 20});
      expect("mainAdmission" in preview ? preview.mainAdmission : undefined).toBeUndefined();
      expect(preview.executable).toEqual(["first"]);
      expect(preview.waiting.map(row => row.taskId)).toEqual(["second"]);
      expect(preview.waiting[0].reasons.some(reason => reason.code === "budget" && /capacity/i.test(reason.message))).toBe(true);
      expect(starts).toBe(0); expect(saves).toBe(0); expect(state.budget).toBe(ledger);
      expect(state.budget.entries).toHaveLength(1); expect(state.budget.entries[0].attemptId).toBe("actual-main");
      expect(JSON.stringify(job.teamExecution)).toBe(original);
    } finally { service.detach(executor); }
  } finally { await fs.rm(cwd, {recursive: true, force: true}); }
});
