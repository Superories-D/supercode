import { createHash } from "node:crypto";
import type { Job } from "../shared/types";
import type { TeamAttempt, TeamBlocker, TeamExecutionState } from "../shared/team-execution";
import type { TeamBudgetEntry, TeamBudgetLedger, TeamBudgetSummary } from "../shared/team-budget";
import { teamBudgetCommandSchema, teamBudgetEntrySchema, teamBudgetLedgerSchema } from "../shared/team-budget";
import type { WindowsBudgetHooks } from "../shared/windows-project-budgets";

const total = (job: Job): number | undefined => Number.isSafeInteger(job.tokenUsage?.totalTokens) && job.tokenUsage!.totalTokens >= 0 ? job.tokenUsage!.totalTokens : undefined;
const active = (entry: TeamBudgetEntry) => entry.process !== "exited";
const noStart = (entry: TeamBudgetEntry) => entry.process === "exited" && entry.outcome === "not-started" && entry.startedAt === undefined;
const uncertain = (entry: TeamBudgetEntry) => !noStart(entry) && (!entry.measured || !entry.reliable || entry.process === "exit_unknown" ||
  /unknown|uncertain|unconfirmed|recovered/i.test(entry.outcome ?? ""));
function integer(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid ${label}`);
  return value;
}
function ledger(state: TeamExecutionState): TeamBudgetLedger {
  const value = state.budget;
  if (value) validateLedger(value);
  return state.budget ??= { version: 1, policyRevision: 0, entries: [] };
}
function validateLedger(value: TeamBudgetLedger): void {
  teamBudgetLedgerSchema.parse(value);
  if (new Set(value.entries.map(entry => entry.attemptId)).size !== value.entries.length ||
      new Set(value.entries.map(entry => entry.admissionId)).size !== value.entries.length) throw new Error("Duplicate team budget admission identity");
  for (const entry of value.entries) {
    if (entry.process === "exited" && entry.exitedAt === undefined) throw new Error("Budget exit lacks confirmation time");
    if (entry.outcome === "not-started" && (entry.startedAt !== undefined || entry.measured)) throw new Error("Invalid budget not-started receipt");
  }
}
const sumEntries = (entries: TeamBudgetEntry[], amount: (entry: TeamBudgetEntry) => number) =>
  entries.reduce((sum, entry) => integer(sum + amount(entry), "aggregate token count"), 0);
function find(state: TeamExecutionState, attemptId: string, job?: Job): TeamBudgetEntry {
  const entry = ledger(state).entries.find(entry => entry.attemptId === attemptId);
  if (!entry || (job && entry.jobId !== job.id)) throw new Error("Budget attempt identity does not match the job");
  return entry;
}
export function teamBudgetSummary(state: TeamExecutionState, projectAccounting: TeamBudgetSummary["projectAccounting"] = "not_checked"): TeamBudgetSummary {
  const current = state.budget;
  if (current) validateLedger(current);
  const entries = (current?.entries ?? []).filter(entry => !noStart(entry));
  return { policyRevision: current?.policyRevision ?? 0, rules: current?.rules && structuredClone(current.rules),
    attempts: entries.length, mainAttempts: entries.filter(entry => entry.role === "main").length,
    childAttempts: entries.filter(entry => entry.role === "child").length,
    measuredAttempts: entries.filter(entry => entry.measured).length,
    unmeasuredAttempts: entries.filter(entry => !entry.measured).length,
    reserved: entries.filter(entry => entry.process === "reserved").length,
    running: entries.filter(entry => entry.process === "running" || entry.process === "starting").length,
    exitUnknown: entries.filter(entry => entry.process === "exit_unknown").length,
    exited: entries.filter(entry => entry.process === "exited").length,
    reportedTokens: sumEntries(entries, entry => entry.reportedTokens),
    reservedTokens: sumEntries(entries.filter(entry => active(entry) || uncertain(entry)), entry => Math.max(0, entry.reservedTokens - entry.reportedTokens)),
    exposureTokens: sumEntries(entries, entry => active(entry) || uncertain(entry) ? Math.max(entry.reservedTokens, entry.reportedTokens) : entry.reportedTokens),
    unreliableAttempts: entries.filter(entry => !entry.reliable).length,
    unknownExposure: entries.some(uncertain) || !!current?.historyUnmeasured?.actorIds.length,
    unmeasuredHistoricalActors: current?.historyUnmeasured?.actorIds.length || 0, projectAccounting };
}
/** A project period keeps one cumulative counter per Job, across native sessions. */
export function teamProjectCounter(state: TeamExecutionState, jobId: string, baseline = false): {cumulativeTokens?: number; reliable: boolean} | undefined {
  const entries = (state.budget?.entries || []).filter(entry => entry.jobId === jobId && !noStart(entry));
  if (!entries.length) return undefined;
  const first = entries[0];
  return {cumulativeTokens: baseline ? first.baseline === undefined ? undefined
      : integer(first.baseline + entries.reduce((sum, row) => sum + row.reportedTokens, 0), "project baseline")
      : entries.some(row => row.measured) ? integer((first.baseline ?? 0) + entries.reduce((sum, row) => sum + row.reportedTokens, 0), "project cumulative tokens") : undefined,
    reliable: entries.every(row => baseline && row.process === "reserved" && row.startedAt === undefined ? row.reliable : row.measured && !uncertain(row))};
}
export function applyTeamBudgetPolicy(state: TeamExecutionState, value: unknown, now = Date.now()): TeamBudgetSummary {
  const command = teamBudgetCommandSchema.parse(value);
  const fingerprint = createHash("sha256").update(JSON.stringify(command)).digest("hex");
  const known = state.receipts.find(receipt => receipt.requestId === command.requestId);
  if (known) {
    if (known.operation !== "budget-policy" || known.fingerprint !== fingerprint) throw new Error("Budget request ID already used for different content");
    return teamBudgetSummary(state);
  }
  if (command.expectedVersion !== state.revision) throw new Error("Team budget state changed; refresh before changing policy");
  const current = ledger(state);
  current.rules = structuredClone(command.rules);
  current.policyRevision++;
  state.revision++;
  state.updatedAt = now;
  state.receipts.push({ requestId: command.requestId, fingerprint, operation: "budget-policy", version: state.revision });
  return teamBudgetSummary(state);
}

export interface ReserveTeamBudgetAttempt {
  attemptId: string;
  admissionId: string;
  job: Job;
  role: "main" | "child";
  taskId?: string;
  revision?: number;
  reserveTokens?: number;
  projectAdmissionId?: string;
}
export function reserveTeamBudgetAttempt(state: TeamExecutionState, input: ReserveTeamBudgetAttempt, now = Date.now()): TeamBudgetEntry {
  const current = ledger(state);
  const existing = current.entries.find(entry => entry.attemptId === input.attemptId || entry.admissionId === input.admissionId);
  if (existing) {
    if (existing.attemptId !== input.attemptId || existing.admissionId !== input.admissionId || existing.jobId !== input.job.id ||
        existing.role !== input.role || existing.taskId !== input.taskId || existing.revision !== input.revision ||
        existing.reservedTokens !== (input.reserveTokens ?? 0) || existing.cwd !== input.job.cwd || existing.projectCwd !== input.job.projectCwd ||
        (input.projectAdmissionId !== undefined && existing.projectAdmissionId !== input.projectAdmissionId)) throw new Error("Budget admission identity reused with different inputs");
    return existing;
  }
  if (!input.attemptId || !input.admissionId) throw new Error("Budget attempt/admission identity is required");
  if (current.entries.some(entry => entry.jobId === input.job.id && active(entry))) throw new Error("Job already has an open budget attempt");
  const baseline = total(input.job);
  const entry: TeamBudgetEntry = { attemptId: input.attemptId, admissionId: input.admissionId, jobId: input.job.id,
    role: input.role, taskId: input.taskId, revision: input.revision, cwd: input.job.cwd, projectCwd: input.job.projectCwd,
    projectAdmissionId: input.projectAdmissionId, projectAdmissionAdopted: !!input.projectAdmissionId,
    projectReservationChecked: !!input.projectAdmissionId,
    process: "reserved", reservedTokens: integer(input.reserveTokens ?? 0, "reserved tokens"),
    baseline: baseline ?? (!input.job.threadId ? 0 : undefined), last: baseline ?? (!input.job.threadId ? 0 : undefined),
    reportedTokens: 0, measured: false, reliable: baseline !== undefined || !input.job.threadId,
    resetCount: 0, reservedAt: now };
  teamBudgetEntrySchema.parse(entry);
  if (current.entries.length >= 10000) throw new Error("Team budget ledger capacity reached; retain existing accounting and stop new launches");
  current.entries.push(entry);
  return entry;
}
export function observeTeamBudgetAttempt(state: TeamExecutionState, attemptId: string, job: Job, now = Date.now()): TeamBudgetEntry {
  const entry = find(state, attemptId, job);
  if (entry.process === "exited") return entry;
  const observed = total(job);
  if (observed === undefined) { entry.reliable = false; return entry; }
  entry.measured = true;
  if (entry.last === undefined) {
    // First report after an unknown baseline is a lower bound, never a known zero-cost run.
    entry.baseline = observed; entry.last = observed; entry.reliable = false;
  } else if (observed < entry.last) {
    if (entry.reliable) entry.resetCount++;
    // Treat last as a high-water mark after a reset/replay. Replayed lower
    // observations must not charge the same tokens twice.
    entry.reliable = false;
  } else {
    entry.reportedTokens = integer(entry.reportedTokens + observed - entry.last, "reported tokens");
    entry.last = observed;
  }
  entry.observedAt = now;
  return entry;
}
export function settleTeamBudgetAttempt(state: TeamExecutionState, attemptId: string, job: Job, idle: boolean,
  outcome = "unknown", now = Date.now()): TeamBudgetEntry {
  const entry = find(state, attemptId, job);
  if (entry.process === "exited") return entry;
  if (outcome === "not-started" && (!idle || !["reserved", "starting"].includes(entry.process) || entry.startedAt !== undefined || entry.measured)) {
    throw new Error("Cannot refund an attempt after startup may have begun");
  }
  // A cached pre-launch zero is not a new usage observation. Only a changed
  // counter or an actual usage callback can establish measurement.
  if (outcome !== "not-started" && (total(job) !== entry.last || entry.measured)) observeTeamBudgetAttempt(state, attemptId, job, now);
  entry.outcome = outcome;
  if (outcome !== "completed" && outcome !== "not-started") entry.reliable = false;
  entry.process = idle ? "exited" : "exit_unknown";
  if (idle) entry.exitedAt = now;
  return entry;
}

function scopedGates(state: TeamExecutionState, input: ReserveTeamBudgetAttempt): TeamBlocker[] {
  const existing = state.budget?.entries.find(entry => entry.attemptId === input.attemptId);
  if (existing?.process === "exited") return [{ code: "budget", message: "Budget attempt already ended; create a new attempt", action: "retry" }];
  const rules = state.budget?.rules;
  if (!rules?.enabled) return [];
  const summary = teamBudgetSummary(existing ? { ...state, budget: { ...state.budget!, entries: state.budget!.entries.filter(entry => entry !== existing) } } : state);
  const reasons: string[] = [];
  if (summary.reserved + summary.running + summary.exitUnknown >= rules.capacity) reasons.push("Team execution capacity is reserved by running or uncertain attempts");
  if (rules.maxAttempts !== undefined && summary.attempts >= rules.maxAttempts) reasons.push("Team attempt limit reached");
  if (rules.maxReportedTokens !== undefined) {
    if (summary.exposureTokens >= rules.maxReportedTokens ||
        summary.exposureTokens + integer(input.reserveTokens ?? 0, "reserved tokens") > rules.maxReportedTokens) reasons.push("Team reported/reserved token allowance reached");
    if (rules.unknownTokens === "block" && summary.unknownExposure) reasons.push("Team contains unmeasured or unreliable usage; unknown usage is not zero");
  }
  return reasons.map(message => ({ code: "budget", taskId: input.taskId, attemptId: input.attemptId, message, action: "retry" }));
}
const childInput = (attempt: TeamAttempt, job: Job): ReserveTeamBudgetAttempt => ({
  attemptId: attempt.id, admissionId: attempt.admissionId, job, role: "child", taskId: attempt.taskId,
  revision: attempt.revision, reserveTokens: attempt.contract.reserveTokens,
});

/** Restart proves no exit. Preserve reservation/counter exposure until a real idle check. */
export function recoverTeamBudget(state: TeamExecutionState): void {
  if (!state.budget) return;
  for (const entry of ledger(state).entries) if (entry.process !== "exited") {
    entry.process = "exit_unknown";
    entry.outcome = "recovered-unconfirmed";
  }
}

/** Adapts the existing project ledger. All team mutation occurs on caller-owned transaction drafts. */
export function createTeamBudgetAdapter(options: {
  projectHooks: () => WindowsBudgetHooks | undefined;
  activeJobs: () => Job[];
  now?: () => number;
}) {
  const now = () => (options.now ?? Date.now)();
  const projectedActive = (state: TeamExecutionState, input: ReserveTeamBudgetAttempt): Job[] => {
    const jobs = new Map(options.activeJobs().map(job => [job.id, job]));
    for (const entry of state.budget?.entries ?? []) if (active(entry) && entry.attemptId !== input.attemptId && !jobs.has(entry.jobId)) {
      jobs.set(entry.jobId, { ...input.job, id: entry.jobId, cwd: entry.cwd, projectCwd: entry.projectCwd });
    }
    return [...jobs.values()];
  };
  const previewInput = (state: TeamExecutionState, input: ReserveTeamBudgetAttempt): TeamBlocker[] => {
    if (state.budget) validateLedger(state.budget);
    const local = scopedGates(state, input);
    const entry = state.budget?.entries.find(entry => entry.attemptId === input.attemptId);
    const admission = entry?.projectAdmissionId ?? input.projectAdmissionId ?? input.admissionId;
    // The project ledger recognizes only a matching OPEN admission. Supplying
    // a new/foreign ID never grants an exemption from other work's gates.
    const project = options.projectHooks()?.gate(input.job, projectedActive(state, input), admission) ?? [];
    return [...local, ...project.map(gate => ({ code: "budget" as const, taskId: input.taskId, attemptId: input.attemptId,
      message: gate.message, action: "retry" as const }))];
  };
  const startingEntry = async (state: TeamExecutionState, attemptId: string, job: Job) => {
    const entry = find(state, attemptId, job);
    if (entry.process === "exited" || entry.process === "exit_unknown") throw new Error("Budget attempt cannot start without exit reconciliation/new attempt");
    const input: ReserveTeamBudgetAttempt = { attemptId: entry.attemptId, admissionId: entry.admissionId, role: entry.role,
      job, taskId: entry.taskId, revision: entry.revision, reserveTokens: entry.reservedTokens, projectAdmissionId: entry.projectAdmissionId };
    const gates = previewInput(state, input);
    if (gates.length) throw new Error(gates.map(gate => gate.message).join("\n"));
    const hooks = options.projectHooks();
    if (!hooks && entry.projectAdmissionId) throw new Error("Existing project budget admission cannot be checked without its project hooks");
    if (hooks && !entry.projectAdmissionId) {
      // Stable UUID makes a project save followed by a failed Job save recoverable without a duplicate reservation.
      entry.projectAdmissionId = await hooks.reserve(job, projectedActive(state, {
        attemptId: entry.attemptId, admissionId: entry.admissionId, role: entry.role, job,
      }), entry.admissionId, teamProjectCounter(state, entry.jobId, true));
      entry.projectReservationChecked = true;
    }
    entry.process = "starting";
  };
  const startedEntry = async (state: TeamExecutionState, attemptId: string, job: Job) => {
    const entry = find(state, attemptId, job);
    if (entry.process === "exited" || entry.process === "exit_unknown") throw new Error("Stale budget startup acknowledgement");
    const hooks = options.projectHooks();
    if (hooks && entry.projectAdmissionId && !entry.projectStarted) { await hooks.started(entry.projectAdmissionId); entry.projectStarted = true; }
    entry.startedAt ??= now(); entry.process = "running";
  };
  const projectObservation = (state: TeamExecutionState, entry: TeamBudgetEntry) => teamProjectCounter(state, entry.jobId)!;
  const settleEntry = async (state: TeamExecutionState, attemptId: string, job: Job, idle: boolean, outcome = "unknown") => {
    const entry = find(state, attemptId, job);
    settleTeamBudgetAttempt(state, attemptId, job, idle, outcome, now());
    const hooks = options.projectHooks();
    if (hooks && entry.projectAdmissionId && !entry.projectSettled) {
      if (!noStart(entry)) await hooks.usage(entry.projectAdmissionId, job, projectObservation(state, entry));
      // The outer scheduler still owns the first main process-tree admission.
      if (!entry.projectAdmissionAdopted) {
        await hooks.finished(entry.projectAdmissionId, outcome, idle);
        if (idle) entry.projectSettled = true;
      }
    }
  };
  const observeEntry = async (state: TeamExecutionState, attemptId: string, job: Job) => {
    if (find(state, attemptId, job).process === "exited") return;
    const entry = observeTeamBudgetAttempt(state, attemptId, job, now());
    const hooks = options.projectHooks();
    if (hooks && entry.projectAdmissionId) await hooks.usage(entry.projectAdmissionId, job, projectObservation(state, entry));
  };
  return {
    previewNative: previewInput,
    reserveNative: (state: TeamExecutionState, input: ReserveTeamBudgetAttempt) => reserveTeamBudgetAttempt(state, input, now()),
    preview(state: TeamExecutionState, attempt: TeamAttempt, job: Job) { return previewInput(state, childInput(attempt, job)); },
    reserve(state: TeamExecutionState, attempt: TeamAttempt, job: Job) { reserveTeamBudgetAttempt(state, childInput(attempt, job), now()); },
    starting: (state: TeamExecutionState, attempt: TeamAttempt, job: Job) => startingEntry(state, attempt.id, job),
    started: (state: TeamExecutionState, attempt: TeamAttempt, job: Job) => startedEntry(state, attempt.id, job),
    observe: (state: TeamExecutionState, attempt: TeamAttempt, job: Job) => observeEntry(state, attempt.id, job),
    settle: (state: TeamExecutionState, attempt: TeamAttempt, job: Job, idle: boolean) => settleEntry(state, attempt.id, job, idle,
      attempt.process === "exited" && attempt.nativeOutcome === "start_failed" && state.budget?.entries.find(entry => entry.attemptId === attempt.id)?.process === "reserved" ? "not-started" : attempt.nativeOutcome ?? "unknown"),
    summary: (state: TeamExecutionState) => teamBudgetSummary(state, options.projectHooks()
      ? state.budget?.entries.some(entry => !entry.projectReservationChecked) ? "not_checked" : "available" : "unavailable"),
    previewMain(state: TeamExecutionState, input: Omit<ReserveTeamBudgetAttempt, "role">) { return previewInput(state, { ...input, role: "main" }); },
    reserveMain(state: TeamExecutionState, input: Omit<ReserveTeamBudgetAttempt, "role">) { return reserveTeamBudgetAttempt(state, { ...input, role: "main" }, now()); },
    startingMain: startingEntry,
    startedMain: startedEntry,
    observeMain: observeEntry,
    settleMain: settleEntry,
    applyPolicy: (state: TeamExecutionState, command: unknown) => applyTeamBudgetPolicy(state, command, now()),
  };
}
