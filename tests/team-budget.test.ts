import { describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Job } from "../src/shared/types";
import type { TeamAttempt, TeamExecutionState } from "../src/shared/team-execution";
import type { ProjectBudgetRules, WindowsBudgetHooks } from "../src/shared/windows-project-budgets";
import type { WindowsProjectProfile } from "../src/shared/windows-workbench";
import { WindowsProjectBudgets } from "../src/main/windows-project-budgets";
import { applyTeamBudgetPolicy, createTeamBudgetAdapter, observeTeamBudgetAttempt, recoverTeamBudget,
  reserveTeamBudgetAttempt, settleTeamBudgetAttempt, teamBudgetSummary } from "../src/core/team-budget";

const job = (id = "main", extra: Partial<Job> = {}): Job => ({ id, title: id, prompt: "Do the task", cwd: "/project", mode: "cli",
  model: "m", effort: "medium", bucket: "codex", state: "running", rotations: 0, createdAt: 1, updatedAt: 1,
  approvalPolicy: "on-request", sandbox: "workspaceWrite", ...extra });
const usage = (job: Job, value: number) => { job.tokenUsage = { totalTokens: value, inputTokens: value, outputTokens: 0, cachedInputTokens: 0 }; };
const state = (): TeamExecutionState => ({ version: 1, revision: 1, id: "team", jobId: "main", title: "Team", planRevision: 1,
  paused: false, createdAt: 1, updatedAt: 1, tasks: [], receipts: [] });
const rules = (patch: Partial<ProjectBudgetRules> = {}): ProjectBudgetRules => ({ enabled: true, capacity: 3, unknownTokens: "allow", ...patch });
const attempt = (id: string, reserveTokens = 0): TeamAttempt => ({ id, requestId: id, admissionId: `admit-${id}`, taskId: id,
  revision: 1, contract: { id, revision: 1, objective: "Work", inputs: [], dependsOn: [], artifacts: [], conditions: [],
    scope: { mode: "undeclared" }, reserveTokens }, status: "reserved", process: "not_started", scopeHeld: true, createdAt: 1, upstream: [], artifacts: [] });
const hooks = (): WindowsBudgetHooks => ({ gate: vi.fn(() => []), reserve: vi.fn(async (_job: Job, _active: Job[], stable?: string) => stable),
  started: vi.fn(async () => {}), usage: vi.fn(async () => {}), finished: vi.fn(async () => {}) });
const adapter = (project?: WindowsBudgetHooks) => createTeamBudgetAdapter({ projectHooks: () => project, activeJobs: () => [], now: () => 10 });

describe("team budget reservations and reported lower bounds", () => {
  it("keeps absent usage unknown after confirmed exit and retains reserved exposure", () => {
    const s = state(), j = job();
    reserveTeamBudgetAttempt(s, { attemptId: "a", admissionId: "x", job: j, role: "main", reserveTokens: 100 });
    settleTeamBudgetAttempt(s, "a", j, true, "completed");
    expect(teamBudgetSummary(s)).toMatchObject({ unmeasuredAttempts: 1, reportedTokens: 0, exposureTokens: 100, unknownExposure: true });
  });
  it("does not turn a cached pre-start zero into a usage report", () => {
    const s = state(), j = job(); usage(j, 0);
    reserveTeamBudgetAttempt(s, { attemptId: "a", admissionId: "x", job: j, role: "main", reserveTokens: 100 });
    settleTeamBudgetAttempt(s, "a", j, true, "completed");
    expect(teamBudgetSummary(s).unmeasuredAttempts).toBe(1);
    expect(teamBudgetSummary(s).exposureTokens).toBe(100);
  });
  it("uses cumulative counter deltas and does not double charge replayed observations", () => {
    const s = state(), j = job(); usage(j, 100);
    reserveTeamBudgetAttempt(s, { attemptId: "a", admissionId: "x", job: j, role: "main", reserveTokens: 100 });
    for (const count of [150, 150, 20, 30, 150, 170]) { usage(j, count); observeTeamBudgetAttempt(s, "a", j); }
    settleTeamBudgetAttempt(s, "a", j, true, "completed");
    expect(teamBudgetSummary(s)).toMatchObject({ reportedTokens: 70, unreliableAttempts: 1, exposureTokens: 100, unknownExposure: true });
  });
  it("does not count imported historical usage as new spend", () => {
    const s = state(), j = job("imported", { threadId: "old-thread" });
    reserveTeamBudgetAttempt(s, { attemptId: "a", admissionId: "x", job: j, role: "main", reserveTokens: 50 });
    usage(j, 9000); observeTeamBudgetAttempt(s, "a", j);
    usage(j, 9010); observeTeamBudgetAttempt(s, "a", j);
    expect(teamBudgetSummary(s)).toMatchObject({ reportedTokens: 10, unreliableAttempts: 1, exposureTokens: 50 });
  });
  it("admits exactly fitting estimates but blocks an overcommit and counts virtual reservations", () => {
    const s = state(), a = adapter();
    applyTeamBudgetPolicy(s, { requestId: "policy", expectedVersion: 1, rules: rules({ maxReportedTokens: 100 }) });
    expect(a.preview(s, attempt("a", 100), job("a"))).toEqual([]);
    a.reserve(s, attempt("a", 100), job("a"));
    expect(a.preview(s, attempt("b", 1), job("b"))).toContainEqual(expect.objectContaining({ code: "budget" }));
  });
  it("keeps root and child usage in one aggregate, and releases only measured confirmed remainder", () => {
    const s = state(), root = job(), child = job("child");
    reserveTeamBudgetAttempt(s, { attemptId: "root", admissionId: "r", job: root, role: "main", reserveTokens: 100 });
    reserveTeamBudgetAttempt(s, { attemptId: "child", admissionId: "c", job: child, role: "child", reserveTokens: 100 });
    usage(root, 30); observeTeamBudgetAttempt(s, "root", root);
    usage(child, 40); observeTeamBudgetAttempt(s, "child", child);
    settleTeamBudgetAttempt(s, "root", root, true, "completed");
    settleTeamBudgetAttempt(s, "child", child, false, "unknown");
    expect(teamBudgetSummary(s)).toMatchObject({ mainAttempts: 1, childAttempts: 1, reportedTokens: 70, exposureTokens: 130, exitUnknown: 1 });
    settleTeamBudgetAttempt(s, "child", child, true, "recovered-unconfirmed");
    expect(teamBudgetSummary(s)).toMatchObject({ exposureTokens: 130, exitUnknown: 0, unknownExposure: true });
  });
  it("recovers open starts as unknown instead of refunding or declaring idle", () => {
    const s = state(), j = job();
    reserveTeamBudgetAttempt(s, { attemptId: "a", admissionId: "x", job: j, role: "main", reserveTokens: 80 });
    recoverTeamBudget(s);
    expect(teamBudgetSummary(s)).toMatchObject({ exitUnknown: 1, exposureTokens: 80 });
    expect(() => settleTeamBudgetAttempt(s, "a", j, true, "not-started")).toThrow(/Cannot refund/);
  });
  it("makes duplicate reservations/settlements idempotent and rejects identity reuse", () => {
    const s = state(), j = job(), input = { attemptId: "a", admissionId: "x", job: j, role: "main" as const, reserveTokens: 30 };
    reserveTeamBudgetAttempt(s, input); reserveTeamBudgetAttempt(s, input);
    expect(s.budget!.entries).toHaveLength(1);
    expect(() => reserveTeamBudgetAttempt(s, { ...input, reserveTokens: 40 })).toThrow(/reused/);
    usage(j, 20); observeTeamBudgetAttempt(s, "a", j); settleTeamBudgetAttempt(s, "a", j, true, "completed");
    const before = structuredClone(s);
    usage(j, 900); settleTeamBudgetAttempt(s, "a", j, true, "completed"); observeTeamBudgetAttempt(s, "a", j);
    expect(s).toEqual(before);
  });
  it("version-checks policy changes, allows exact receipt replay and preserves all spending", () => {
    const s = state(), j = job();
    reserveTeamBudgetAttempt(s, { attemptId: "a", admissionId: "x", job: j, role: "main", reserveTokens: 80 });
    const command = { requestId: "policy", expectedVersion: 1, rules: rules() };
    applyTeamBudgetPolicy(s, command); applyTeamBudgetPolicy(s, command);
    expect(s.budget!.entries).toHaveLength(1); expect(s.revision).toBe(2);
    expect(() => applyTeamBudgetPolicy(s, { ...command, requestId: "other" })).toThrow(/changed/);
    expect(() => applyTeamBudgetPolicy(s, { ...command, rules: rules({ capacity: 1 }) })).toThrow(/different/);
  });
  it("blocks corrupt persisted numeric data instead of allowing a NaN gate bypass", () => {
    const s = state(), j = job();
    reserveTeamBudgetAttempt(s, { attemptId: "a", admissionId: "x", job: j, role: "main" });
    s.budget!.entries[0].reportedTokens = NaN;
    expect(() => teamBudgetSummary(s)).toThrow();
  });
});

describe("existing project-budget adapter", () => {
  it("reuses adopted outer main admission across native launches without new project reservations", async () => {
    const s = state(), project = hooks(), a = adapter(project), j = job();
    for (const id of ["native-a", "native-b"]) {
      a.reserveMain(s, { attemptId: id, admissionId: id, job: j, projectAdmissionId: "outer" });
      await a.startingMain(s, id, j); await a.startedMain(s, id, j);
      usage(j, id === "native-a" ? 10 : 30); await a.observeMain(s, id, j);
      await a.settleMain(s, id, j, true, "completed");
    }
    expect(project.reserve).not.toHaveBeenCalled(); expect(project.finished).not.toHaveBeenCalled();
    expect(teamBudgetSummary(s)).toMatchObject({ mainAttempts: 2, reportedTokens: 30 });
  });
  it("projects earlier virtual reservations into the existing project capacity gate", () => {
    const project = hooks(); project.gate = vi.fn((_job: Job, activeJobs: Job[]) => activeJobs.length >= 1 ? [{ projectId: "p", code: "capacity" as const, message: "Full" }] : []);
    const s = state(), a = adapter(project);
    expect(a.preview(s, attempt("a"), job("a"))).toEqual([]);
    a.reserve(s, attempt("a"), job("a"));
    expect(a.preview(s, attempt("b"), job("b"))).toContainEqual(expect.objectContaining({ message: "Full" }));
    expect(project.reserve).not.toHaveBeenCalled();
  });
  it("reserves stable project IDs before startup and flushes actual usage without early exit release", async () => {
    const project = hooks(), s = state(), a = adapter(project), child = job("child"), item = attempt("child", 100);
    a.reserve(s, item, child); await a.starting(s, item, child);
    expect(project.reserve).toHaveBeenCalledWith(child, [], item.admissionId, { cumulativeTokens: 0, reliable: true }); expect(project.started).not.toHaveBeenCalled();
    await a.started(s, item, child); usage(child, 45); await a.observe(s, item, child);
    expect(project.usage).toHaveBeenCalled();
    item.nativeOutcome = "unknown"; await a.settle(s, item, child, false);
    expect(project.finished).toHaveBeenLastCalledWith(item.admissionId, "unknown", false);
    expect(teamBudgetSummary(s).exposureTokens).toBe(100);
  });
  it("allows positive no-start proof after preparation but never after native acknowledgement", async () => {
    const project = hooks(), s = state(), a = adapter(project), j = job();
    a.reserveMain(s, { attemptId: "a", admissionId: "x", job: j, reserveTokens: 100 });
    await a.startingMain(s, "a", j); await a.settleMain(s, "a", j, true, "not-started");
    expect(teamBudgetSummary(s)).toMatchObject({ attempts: 0, exposureTokens: 0 }); expect(project.usage).not.toHaveBeenCalled();
    a.reserveMain(s, { attemptId: "b", admissionId: "y", job: j, reserveTokens: 100 });
    await a.startingMain(s, "b", j); await a.startedMain(s, "b", j);
    await expect(a.settleMain(s, "b", j, true, "not-started")).rejects.toThrow(/Cannot refund/);
  });
  it("retries the stable project reservation after a failed enclosing Job save", async () => {
    const project = hooks(), published = state(), a = adapter(project), child = job("child"), item = attempt("child");
    a.reserve(published, item, child);
    const firstDraft = structuredClone(published); await a.starting(firstDraft, item, child);
    // Simulate atomic Job publication failure: discard draft, retain published aggregate.
    const retryDraft = structuredClone(published); await a.starting(retryDraft, item, child);
    expect(project.reserve).toHaveBeenNthCalledWith(1, child, [], item.admissionId, { cumulativeTokens: 0, reliable: true });
    expect(project.reserve).toHaveBeenNthCalledWith(2, child, [], item.admissionId, { cumulativeTokens: 0, reliable: true });
    expect(published.budget!.entries[0].process).toBe("reserved");
  });

  it("projects both native main sessions once across a raw counter reset under the same outer admission", async () => {
    const project = hooks(), s = state(), a = adapter(project), j = job("main", { threadId: "native-old" });
    usage(j, 100); // Historical counter existed before this team's first native run.
    a.reserveMain(s, { attemptId: "native-one", admissionId: "one", job: j, projectAdmissionId: "outer" });
    await a.startingMain(s, "native-one", j); await a.startedMain(s, "native-one", j);
    usage(j, 160); await a.observeMain(s, "native-one", j); await a.settleMain(s, "native-one", j, true, "completed");
    expect(vi.mocked(project.usage).mock.calls.at(-1)?.[2]).toEqual({ cumulativeTokens: 160, reliable: true });
    j.provider = "gemini"; j.threadId = undefined; j.tokenUsage = undefined;
    a.reserveMain(s, { attemptId: "native-two", admissionId: "two", job: j, projectAdmissionId: "outer" });
    await a.startingMain(s, "native-two", j); await a.startedMain(s, "native-two", j);
    usage(j, 25); await a.observeMain(s, "native-two", j); await a.observeMain(s, "native-two", j);
    await a.settleMain(s, "native-two", j, true, "completed");
    expect(teamBudgetSummary(s)).toMatchObject({ mainAttempts: 2, reportedTokens: 85, unreliableAttempts: 0 });
    expect(vi.mocked(project.usage).mock.calls.map(call => call[2]?.cumulativeTokens)).toEqual([160, 160, 185, 185, 185]);
    expect(vi.mocked(project.usage).mock.calls.every(call => call[0] === "outer")).toBe(true);
    expect(project.reserve).not.toHaveBeenCalled(); expect(project.finished).not.toHaveBeenCalled();
  });

  it("forwards the known cumulative lower bound with unknown reliability after an unmeasured new session", async () => {
    const project = hooks(), s = state(), a = adapter(project), j = job();
    a.reserveMain(s, { attemptId: "known", admissionId: "known", job: j, projectAdmissionId: "outer", reserveTokens: 40 });
    await a.startingMain(s, "known", j); await a.startedMain(s, "known", j);
    usage(j, 10); await a.observeMain(s, "known", j); await a.settleMain(s, "known", j, true, "completed");
    j.provider = "gemini"; j.threadId = undefined; j.tokenUsage = undefined;
    a.reserveMain(s, { attemptId: "unknown", admissionId: "unknown", job: j, projectAdmissionId: "outer", reserveTokens: 50 });
    await a.startingMain(s, "unknown", j); await a.startedMain(s, "unknown", j);
    await a.settleMain(s, "unknown", j, true, "error");
    expect(vi.mocked(project.usage).mock.calls.at(-1)?.[2]).toEqual({ cumulativeTokens: 10, reliable: false });
    expect(teamBudgetSummary(s)).toMatchObject({ reportedTokens: 10, exposureTokens: 60, unknownExposure: true });
    const unseen = state(), imported = job("imported", { threadId: "historical-session" });
    a.reserveMain(unseen, { attemptId: "unseen", admissionId: "unseen", job: imported, projectAdmissionId: "outer-imported" });
    await a.startingMain(unseen, "unseen", imported); await a.startedMain(unseen, "unseen", imported);
    await a.settleMain(unseen, "unseen", imported, true, "error");
    expect(vi.mocked(project.usage).mock.calls.at(-1)?.[2]).toEqual({ cumulativeTokens: undefined, reliable: false });
  });
});

describe("project ledger stable admission persistence", () => {
  it("takes a new project period baseline from retained team spend rather than the latest native counter", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "relay-team-budget-period-"));
    let budgets: WindowsProjectBudgets | undefined;
    try {
      const s = state(), j = job(randomUUID(), { cwd: directory, teamExecution: s }); s.jobId = j.id;
      const profile = { id: randomUUID(), revision: 1, name: "Period", cwd: directory } as WindowsProjectProfile;
      budgets = new WindowsProjectBudgets({ root: directory, platform: "win32", projects: () => [profile], jobs: () => [j],
        activeJobs: () => [], acquireLease: async () => () => {}, now: () => 10 });
      await budgets.load();
      const preview = await budgets.preview({ projectId: profile.id, rules: rules({ capacity: 1, maxReportedTokens: 1000 }) });
      await budgets.save({ previewId: preview.id, requestId: randomUUID(), expectedRevision: preview.revision, note: "Track native sessions" });
      const outer = (await budgets.reserve(j, [], randomUUID()))!;
      const a = createTeamBudgetAdapter({ projectHooks: () => budgets!.hooks, activeJobs: () => [], now: () => 10 });
      for (const [id, tokens] of [["first", 40], ["second", 25]] as const) {
        j.threadId = undefined; j.tokenUsage = undefined;
        if (id === "second") j.provider = "gemini";
        a.reserveMain(s, { attemptId: id, admissionId: randomUUID(), job: j, projectAdmissionId: outer });
        await a.startingMain(s, id, j); await a.startedMain(s, id, j);
        usage(j, tokens); await a.observeMain(s, id, j); await a.observeMain(s, id, j);
        await a.settleMain(s, id, j, true, "completed");
      }
      await budgets.finished(outer, "completed", true);
      const before = await budgets.read();
      expect(before.metrics[0].reportedTokens).toBe(65); expect(j.tokenUsage?.totalTokens).toBe(25);
      const next = await budgets.resetPeriod({ projectId: profile.id, requestId: randomUUID(), expectedRevision: before.revision,
        note: "Explicitly start a new accounting period", acknowledgeUnknown: false });
      const period = next.periods.find(period => period.id === next.policies[0].periodId)!;
      expect(period.usage.find(row => row.jobId === j.id)).toMatchObject({ baseline: 65, last: 65, baselineKnown: true, unreliable: false, reported: 0 });
      expect(next.metrics[0].reportedTokens).toBe(0);
      j.threadId = undefined; j.tokenUsage = undefined;
      const admissionId = randomUUID();
      a.reserveMain(s, { attemptId: "third", admissionId, job: j });
      await a.startingMain(s, "third", j); await a.startedMain(s, "third", j);
      usage(j, 10); await a.observeMain(s, "third", j); await a.observeMain(s, "third", j);
      await a.settleMain(s, "third", j, true, "completed");
      const final = await budgets.read();
      expect(final.metrics[0]).toMatchObject({ reportedTokens: 10, resetCounters: 0 });
      expect(teamBudgetSummary(s).reportedTokens).toBe(75);
      expect(final.periods.find(value => value.id === period.id)!.usage.find(row => row.jobId === j.id)?.last).toBe(75);
    } finally { await budgets?.shutdown(); await fs.rm(directory, { recursive: true, force: true }); }
  });

  it("deduplicates concurrent and recovered stable admissions before capacity gating", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "relay-team-budget-"));
    let budgets: WindowsProjectBudgets | undefined;
    try {
      const j = job(randomUUID(), { cwd: directory });
      const profile = { id: randomUUID(), revision: 1, name: "P", cwd: directory } as WindowsProjectProfile;
      const config = { root: directory, platform: "win32" as const, projects: () => [profile], jobs: () => [j], activeJobs: () => [],
        acquireLease: async () => () => {}, now: () => 10 };
      budgets = new WindowsProjectBudgets(config); await budgets.load();
      const preview = await budgets.preview({ projectId: profile.id, rules: rules({ capacity: 1, maxReportedTokens: 1000, unknownTokens: "block" }) });
      await budgets.save({ previewId: preview.id, requestId: randomUUID(), expectedRevision: preview.revision, note: "Enable accounting" });
      const stable = randomUUID();
      expect(await Promise.all([budgets.reserve(j, [], stable), budgets.reserve(j, [], stable)])).toEqual([stable, stable]);
      expect((await budgets.read()).attempts).toHaveLength(1);
      // The pending admission must not block itself before native startup.
      expect(budgets.gate(j, [], stable)).toEqual([]);
      expect(budgets.gate(j, [], randomUUID()).some(gate => gate.code === "capacity")).toBe(true);
      await budgets.started(stable);
      // Once actual execution began, absent usage is still unknown.
      expect(budgets.gate(j, [], stable).some(gate => gate.code === "unmeasured")).toBe(true);
      usage(j, 20); await budgets.usage(stable, j);
      expect(budgets.gate(j, [], stable)).toEqual([]);
      await budgets.shutdown(); budgets = new WindowsProjectBudgets(config); await budgets.load();
      expect(await budgets.reserve(j, [], stable)).toBe(stable);
      expect((await budgets.read()).attempts).toHaveLength(1);
      await expect(budgets.reserve({ ...j, id: randomUUID() }, [], stable)).rejects.toThrow();
      await budgets.finished(stable, "completed", true);
      await expect(budgets.reserve(j, [], stable)).rejects.toThrow();
    } finally { await budgets?.shutdown(); await fs.rm(directory, { recursive: true, force: true }); }
  });
});
