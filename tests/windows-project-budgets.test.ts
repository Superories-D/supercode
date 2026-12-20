import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { atomicWrite } from "../src/core/store";
import { WindowsWorkbench } from "../src/main/windows-workbench";
import { WindowsProjectBudgets } from "../src/main/windows-project-budgets";
import type { ProjectBudgetRules } from "../src/shared/windows-project-budgets";
import type { WindowsProjectProfile } from "../src/shared/windows-workbench";
import type { Job } from "../src/shared/types";
import { workbenchScheduler, projectContent, planInput, waitFor } from "./windows-workbench-fixture";

let root: string, cwd: string, now: number, fixture: Awaited<ReturnType<typeof workbenchScheduler>>, workbench: WindowsWorkbench, budgets: WindowsProjectBudgets, project: WindowsProjectProfile;
const options = () => ({ root, platform: "win32" as const, now: () => now, projects: () => workbench.store.read().projects, jobs: () => fixture.store.data.jobs, activeJobs: () => fixture.scheduler.windowsActiveJobs(), acquireLease: (cwd: string, owner: string) => fixture.scheduler.acquireWindowsProjectLease(cwd, owner) });
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-budget-")); cwd = path.join(root, "workspace"); await fs.mkdir(cwd); now = Date.now(); fixture = await workbenchScheduler(root);
  workbench = new WindowsWorkbench({ root, scheduler: fixture.scheduler, platform: "win32" }); await workbench.load(); project = await workbench.projectCreate({ requestId: randomUUID(), expectedRevision: 0, project: projectContent(cwd) });
  budgets = new WindowsProjectBudgets(options()); await budgets.load(); fixture.scheduler.windowsBudget = budgets.hooks;
});
afterEach(async () => { vi.restoreAllMocks(); await fixture.close(); await budgets.shutdown(); await workbench.shutdown(); await fs.rm(root, { recursive: true, force: true }); });
const rules = (patch: Partial<ProjectBudgetRules> = {}): ProjectBudgetRules => ({ enabled: true, capacity: 3, unknownTokens: "block", ...patch });
async function configure(patch: Partial<ProjectBudgetRules> = {}) { const preview = await budgets.preview({ projectId: project.id, rules: rules(patch) }); return budgets.save({ previewId: preview.id, requestId: randomUUID(), expectedRevision: preview.revision, note: "Review the project execution limits" }); }
async function job(at = cwd) { const value = await fixture.scheduler.add(planInput(at)); return fixture.store.data.jobs.find(job => job.id === value.id)!; }
function usage(job: Job, total: number) { job.tokenUsage = { totalTokens: total, inputTokens: total, outputTokens: 0, cachedInputTokens: 0 }; }
async function allow(job: Job, reason = "Approve one explicit additional attempt") { const view = await budgets.read(), policy = view.policies[0]; return budgets.override({ projectId: policy.projectId, jobId: job.id, requestId: randomUUID(), expectedRevision: view.revision, policyRevision: policy.revision, reason, minutes: 5 }); }

describe("project limits use recorded facts", () => {
  it("previews and persists rules without starting work, and treats existing usage as an explicit baseline", async () => {
    const first = await job(); usage(first, 100); const preview = await budgets.preview({ projectId: project.id, rules: rules({ maxReportedTokens: 1000 }) }); expect(fixture.workers).toEqual([]);
    const request = { previewId: preview.id, requestId: randomUUID(), expectedRevision: preview.revision, note: "Start accounting from known current counters" };
    const initial = await budgets.save(request); expect((await budgets.save(request)).revision).toBe(initial.revision); expect(initial.metrics[0].reportedTokens).toBe(0);
    const admission = (await budgets.reserve(first, []))!; await budgets.started(admission); usage(first, 140); await budgets.usage(admission, first); await budgets.finished(admission, "completed", true);
    const view = await budgets.read(); expect(view.metrics[0]).toMatchObject({ attempts: 1, confirmedStarts: 1, reportedTokens: 40, unmeasuredAttempts: 0 }); expect(view.periods[0].usage[0].baseline).toBe(100);
  });
  it("enforces capacity across goals, descendants and realpath aliases while unrelated directories remain available", async () => {
    const child = path.join(cwd, "child"), alias = path.join(root, "alias"), independent = path.join(root, "independent"); await fs.mkdir(child); await fs.mkdir(independent); await fs.symlink(child, alias, process.platform === "win32" ? "junction" : "dir");
    const first = await job(), second = await job(alias), other = await job(independent); await configure({ capacity: 1 }); const admission = (await budgets.reserve(first, []))!;
    await expect(budgets.reserve(second, [])).rejects.toThrow("容量已满"); expect(await budgets.reserve(other, [])).toBeUndefined();
    await budgets.finished(admission, "completed", true); expect(await budgets.reserve(second, [])).toBeTruthy();
  });
  it("blocks the next attempt at an observed token threshold without stopping current work", async () => {
    const first = await job(), second = await job(); await configure({ maxReportedTokens: 100 }); const admission = (await budgets.reserve(first, []))!; await budgets.started(admission);
    usage(first, 120); await budgets.usage(admission, first); expect((await budgets.read()).metrics[0].reportedTokens).toBe(120);
    await expect(budgets.reserve(second, [])).rejects.toThrow("Token 阈值"); expect((await budgets.read()).attempts[0].idleConfirmed).toBe(false);
    await budgets.finished(admission, "completed", true); await expect(budgets.reserve(second, [])).rejects.toThrow("Token 阈值");
  });
  it("reports absent usage as unknown and requires an explicit single-use exception", async () => {
    const first = await job(), second = await job(); await configure({ maxReportedTokens: 1000 }); const admission = (await budgets.reserve(first, []))!; await budgets.started(admission); await budgets.finished(admission, "completed", true);
    expect((await budgets.read()).metrics[0]).toMatchObject({ reportedTokens: 0, unmeasuredAttempts: 1 }); await expect(budgets.reserve(second, [])).rejects.toThrow("无法完整计量");
    await allow(second); const extra = (await budgets.reserve(second, []))!; await budgets.finished(extra, "completed", true);
    const view = await budgets.read(); expect(view.overrides[0].usedBy).toBe(extra); await expect(budgets.reserve(second, [])).rejects.toThrow("无法完整计量");
  });
  it("never treats a decreasing or replayed counter as new spend", async () => {
    const first = await job(); await configure({ maxReportedTokens: 1000 }); const admission = (await budgets.reserve(first, []))!; await budgets.started(admission);
    for (const total of [50, 20, 30, 50]) { usage(first, total); await budgets.usage(admission, first); }
    const view = await budgets.read(); expect(view.metrics[0].reportedTokens).toBe(50); expect(view.metrics[0].resetCounters).toBe(1); expect(view.gates[0].reasons.some(reason => reason.code === "unmeasured")).toBe(true);
  });
  it("does not attribute an imported thread's first historical counter to this accounting period", async () => {
    const first = await job(); first.threadId = randomUUID(); await configure({ maxReportedTokens: 1000, unknownTokens: "allow" }); const admission = (await budgets.reserve(first, []))!;
    usage(first, 9000); await budgets.usage(admission, first); const view = await budgets.read(); expect(view.metrics[0].reportedTokens).toBe(0); expect(view.metrics[0].resetCounters).toBe(1); expect(view.periods[0].usage[0].baseline).toBe(9000);
  });
  it("keeps recorded usage after a task is removed and rule changes do not reset the period", async () => {
    const first = await job(); await configure({ maxAttempts: 3 }); const admission = (await budgets.reserve(first, []))!; usage(first, 24); await budgets.usage(admission, first); await budgets.finished(admission, "completed", true);
    fixture.store.data.jobs = fixture.store.data.jobs.filter(job => job.id !== first.id); const before = await budgets.read(), after = await configure({ maxAttempts: 6 });
    expect(after.policies[0].periodId).toBe(before.policies[0].periodId); expect(after.metrics[0].attempts).toBe(1); expect(after.metrics[0].reportedTokens).toBe(24); expect(after.audits).toHaveLength(2);
  });
  it("excludes an authoritatively not-started reservation from attempt consumption", async () => {
    const first = await job(); await configure({ maxAttempts: 1 }); const admission = (await budgets.reserve(first, []))!; await budgets.finished(admission, "not-started", true);
    expect((await budgets.read()).metrics[0].attempts).toBe(0); expect(await budgets.reserve(first, [])).toBeTruthy();
  });
  it("continues accounting while enforcement is disabled and does not clear consumption on re-enable", async () => {
    const first = await job(); await configure({ enabled: false, maxAttempts: 1 }); const admission = (await budgets.reserve(first, []))!; await budgets.started(admission); await budgets.finished(admission, "completed", true);
    const disabled = await budgets.read(); expect(disabled.metrics[0].attempts).toBe(1); expect(budgets.gate(first, [])).toEqual([]);
    const enabled = await configure({ enabled: true, maxAttempts: 1 }); expect(enabled.policies[0].periodId).toBe(disabled.policies[0].periodId); await expect(budgets.reserve(first, [])).rejects.toThrow("启动尝试上限");
  });
});

describe("budget exceptions and interrupted accounting", () => {
  it("cannot use a budget exception to exceed project capacity", async () => {
    const first = await job(), second = await job(); await configure({ capacity: 1, maxAttempts: 1 }); await budgets.reserve(first, []); await allow(second);
    await expect(budgets.reserve(second, [])).rejects.toThrow("容量已满"); expect((await budgets.read()).overrides[0].usedBy).toBeUndefined();
  });
  it("expires unused exceptions and invalidates them when the project rules change", async () => {
    const first = await job(), second = await job(); await configure({ maxAttempts: 1 }); const admission = (await budgets.reserve(first, []))!; await budgets.finished(admission, "completed", true); await allow(second); now += 6 * 60_000;
    await expect(budgets.reserve(second, [])).rejects.toThrow("启动尝试上限"); await allow(second); await configure({ maxAttempts: 1, capacity: 4 }); await expect(budgets.reserve(second, [])).rejects.toThrow("启动尝试上限");
  });
  it("atomically consumes a single-use exception under concurrent admissions", async () => {
    const first = await job(), second = await job(); await configure({ maxAttempts: 1 }); const admission = (await budgets.reserve(first, []))!; await budgets.finished(admission, "completed", true); await allow(second);
    const results = await Promise.allSettled([budgets.reserve(second, []), budgets.reserve(second, [])]); expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1); expect((await budgets.read()).attempts).toHaveLength(2);
  });
  it("reconciles an interrupted reservation only under a real project lease and preserves unknown usage", async () => {
    const first = await job(); await configure({ capacity: 1, maxReportedTokens: 1000 }); await budgets.reserve(first, []);
    await budgets.shutdown(); budgets = new WindowsProjectBudgets(options()); await budgets.load(); fixture.scheduler.windowsBudget = budgets.hooks;
    const before = await budgets.read(), command = { projectId: project.id, requestId: randomUUID(), expectedRevision: before.revision, note: "Process ownership is idle; retain the unknown historical usage", acknowledgeUnknown: false };
    const after = await budgets.reconcile(command); expect(after.metrics[0].openReservations).toBe(0); expect(after.metrics[0].unmeasuredAttempts).toBe(1); expect(after.metrics[0].unconfirmedStarts).toBe(1);
    expect((await budgets.reconcile(command)).revision).toBe(after.revision); await expect(budgets.reserve(first, [])).rejects.toThrow("无法完整计量");
  });
  it("starts a new period only after explicit acknowledgement and retains the complete old period", async () => {
    const first = await job(); await configure({ maxAttempts: 1 }); await budgets.reserve(first, []); const before = await budgets.read();
    const request = { projectId: project.id, requestId: randomUUID(), expectedRevision: before.revision, note: "Begin a separately reviewed accounting period", acknowledgeUnknown: false };
    await expect(budgets.resetPeriod(request)).rejects.toThrow("明确确认"); const after = await budgets.resetPeriod({ ...request, acknowledgeUnknown: true });
    expect(after.periods).toHaveLength(2); expect(after.periods[0].endedAt).toBeDefined(); expect(after.attempts).toHaveLength(1); expect(after.metrics[0].attempts).toBe(0); expect(after.audits.at(-1)?.kind).toBe("period");
  });
  it("counts unresolved process ownership against capacity", async () => {
    const first = await job(), second = await job(); await configure({ capacity: 1 }); first.recoveryRequired = true; first.state = "needs_attention";
    expect(budgets.gate(second, []).some(gate => gate.code === "capacity")).toBe(true);
    await expect(budgets.reconcile({ projectId: project.id, requestId: randomUUID(), expectedRevision: (await budgets.read()).revision, note: "Cannot clear an unknown process", acknowledgeUnknown: true })).rejects.toThrow();
  });
  it("accepts only exact durable write acknowledgement and blocks a damaged accounting ledger", async () => {
    let lost = false; budgets = new WindowsProjectBudgets({ ...options(), write: async (file, raw) => { await atomicWrite(file, raw); if (file.endsWith("windows-project-budgets.json") && !lost) { lost = true; throw Error("rename reply lost"); } } }); await budgets.load(); fixture.scheduler.windowsBudget = budgets.hooks;
    const first = await job(); await configure({ maxAttempts: 2 }); const admission = await budgets.reserve(first, []); expect(admission).toBeTruthy(); expect((await budgets.read()).attempts).toHaveLength(1);
    await budgets.shutdown(); await fs.writeFile(path.join(root, "windows-project-budgets.json"), "{corrupt accounting"); budgets = new WindowsProjectBudgets(options()); fixture.scheduler.windowsBudget = budgets.hooks;
    await expect(budgets.read()).rejects.toThrow("原文件已保留"); expect(budgets.gate(first, [])[0].code).toBe("unavailable"); expect(await fs.readFile(path.join(root, "windows-project-budgets.json"), "utf8")).toBe("{corrupt accounting");
  });
});

describe("real Scheduler integration", () => {
  it("does not open an accounting gap by establishing the first baseline during an already running untracked worker", async () => {
    await job(); fixture.scheduler.runtimeReady = () => true; await fixture.tick(); await waitFor(() => fixture.workers[0]?.started === true);
    await expect(configure({ maxReportedTokens: 1000 })).rejects.toThrow("停止同一项目"); expect((await budgets.read()).policies).toEqual([]); expect(fixture.workers).toHaveLength(1);
  });
  it("holds a second goal behind the project capacity until the first worker has actually finished", async () => {
    const first = await job(), second = await job(); await configure({ capacity: 1 }); fixture.scheduler.runtimeReady = () => true; await fixture.tick(); await waitFor(() => fixture.workers[0]?.started === true);
    expect(fixture.workers).toHaveLength(1); expect(fixture.scheduler.operations().cards.find(card => card.id === second.id)?.gates.some(gate => gate.code === "windowsBudget")).toBe(true);
    fixture.workers[0].settle({ kind: "completed" }); await waitFor(() => fixture.scheduler.windowsActiveJobs().length === 0); await fixture.tick(); await waitFor(() => fixture.workers[1]?.started === true);
    expect((await budgets.read()).metrics[0].confirmedStarts).toBe(2); expect(first.state).toBe("completed");
  });
  it("does not start a process when a user pause arrives while the durable reservation is being written", async () => {
    let entered = false, release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
    budgets = new WindowsProjectBudgets({ ...options(), write: async (file, raw) => { if (file.endsWith("windows-project-budgets.json") && JSON.parse(String(raw)).attempts.length === 1 && !entered) { entered = true; await held; } await atomicWrite(file, raw); } }); await budgets.load(); fixture.scheduler.windowsBudget = budgets.hooks;
    const first = await job(); await configure({ maxAttempts: 1 }); fixture.scheduler.runtimeReady = () => true;
    const ticking = fixture.tick(); await waitFor(() => entered); await fixture.scheduler.control(first.id, "pause"); release(); await ticking;
    expect(fixture.workers).toEqual([]); expect(first.state).toBe("paused"); expect((await budgets.read()).metrics[0].attempts).toBe(0);
  });
  it("refuses period reset while an actual worker still owns the project", async () => {
    await job(); await configure(); fixture.scheduler.runtimeReady = () => true; await fixture.tick(); await waitFor(() => fixture.workers[0]?.started === true);
    const view = await budgets.read(); await expect(budgets.resetPeriod({ projectId: project.id, requestId: randomUUID(), expectedRevision: view.revision, note: "Cannot reset while running", acknowledgeUnknown: true })).rejects.toThrow("停止同一项目");
    expect((await budgets.read()).periods).toHaveLength(1); expect(fixture.workers[0].started).toBe(true);
  });
});
