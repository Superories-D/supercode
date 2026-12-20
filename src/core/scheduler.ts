import { bulkArchiveSchema, archiveEligibility, archiveErrors, type BulkArchiveInput, type BulkArchiveResult, type ArchiveResult } from "../shared/task-archive";
import { bulkPrioritySchema, priorityRejection, priorityErrors, type BulkPriorityInput, type BulkPriorityResult, type PriorityResult } from "../shared/task-priority";
import { dispatchHeld, projectKey, projectHasCapacity } from "../shared/dispatch";
import {taskControlSignature} from "../shared/task-control";
import { goalDispatchHeld } from "./team-goal-gate";
import { TeamExecutionService } from "./team-execution-service";
import { prepareTeamContinuation, readTeamContinuation } from "./team-continuation-runtime";
import { createTeamBudgetAdapter } from "./team-budget";
import { createTeamClaimsAdapter } from "./team-claims";
import { observeTeamDirectory } from "./team-artifacts";
import type { TeamBlocker } from "../shared/team-execution";
import {parseSubagentCommand, subagentPolicySchema} from "../shared/subagents";
import {providerOf, providerBucket, routedProviderAccounts, type ModelQuotaSummary, type ModelQuotaWindow, type Provider, type ProviderModel} from "../shared/providers";
import { loginCodexWorker } from "./cockpit-codex";
import {normalizeProviderJob, recordProviderOutcome, serviceTierFor, workerAuthFor,providerCli} from "./provider-routing";
import { applyGeminiGoalCommand } from "./gemini-goal";
import { antigravityPoolForModel } from "./antigravity-models";
import { goalBudgetState } from "../shared/goal";
import { applyProviderSwitchMutations, buildProviderHandoff, ensureConversationTranscript, validateProviderSwitchTarget } from "./provider-handoff";
import { operationCard, accountGateReasons,indexOperations, type AccountGateCode } from "./operations";
import { operationObservation } from "./operations-observation";
import {RecoveryDomains,captureWindowsDomain} from "./recovery-domains";
import type {RecoveryPlan} from "../shared/recovery";
import { verifyDelivery } from "./delivery";
import { deliveryChecksSchema, deliveryRepairPrompt, type DeliveryCheck, type DeliveryReport } from "../shared/delivery";
import { dependencyBlockers, validateDependencies } from "../shared/task-dependencies";
import { newJobInputSchema } from "../shared/new-job";
import { windowsPlanAdmissionSchema, windowsPlanBindingSchema, validateWindowsPlanGraph, type WindowsPlanAdmission, type WindowsObservedControl } from "../shared/windows-workbench";
import type { WindowsBudgetHooks } from "../shared/windows-project-budgets";
import { EventEmitter } from "node:events";
import { orderTasks } from "../shared/task-order";
import { randomUUID, createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  Account,
  Approval,
  Job,
  NewJob,
  ExistingLink,
  Quota,
  Snapshot,
  ThreadGoal,
  QuestionRecord,
} from "../shared/types";
import { Accounts } from "./accounts";
import { Store, restoreJobFields } from "./store";
import {
  errorKind,
  hasModelQuotaFailure,
  hasQuotaEvidence,
  isExhausted,
  eligible,
  nextWake,
  pickAccount,
  reconcileModelQuotaFailures,
  resetDeadline,
} from "./quota";
import type { Outcome, Worker, WorkerFactory, ChildRuntime } from "./worker";
import { redact } from "./redact";
import { ProcessSafetyError } from "./process-safety-error";
import { Chats, protocolItem } from "./chat";
import type { ChatAttachment } from "../shared/types";
import { capabilities } from "../shared/capabilities";
import { Rpc } from "./rpc";
import { prepareThread } from "./thread";
import { isModelRejection } from "./model-error";
import { ensureWindowsSandbox } from "./windows-sandbox";
import { AccountWarmups } from "./account-warmups";
import { WarmupRunner } from "./warmup-runner";
import { validateQuestionAnswers } from "../shared/user-questions";
import {
  clearRecovery,
  scheduleRecovery,
  RecoveryError,
  recordRecovery,
} from "./auto-recovery";
import {
  MODEL_ACCESS_TTL,
  freshModelAccess,
  supportsModel,
  denyModel,
} from "../shared/model-access";
class ModelRoutingError extends Error {}
// Account/quota evidence for one provider catalog inspection. `fresh:false`
// means Accounts.inspect failed (busy, transient, auth) and Supercode is reusing a
// private last-known snapshot, which is always reported with its own observedAt.
export interface ProviderCatalogInput {
  account: Account;
  quotas: Record<string, Quota>;
  models?: ProviderModel[];
  fresh: boolean;
  observedAt?: number;
}
// A stale catalog older than this is not trusted as a model source. Quota in a
// stale summary still carries its own (older) observedAt and `stale: true`.
export const CATALOG_SNAPSHOT_MAX_AGE = 6 * 3_600_000;
const fractionOf = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : undefined;
// Exact remaining fraction; tiny positive remainders must stay positive.
const remainingOf = (usedPercent: number) => Math.min(1, Math.max(0, (100 - usedPercent) / 100));
const timestamp = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
// Classify only by server-reported duration, or by an explicit user limitMode.
// quotaWindows() guesses primary=fiveHour for unknown durations; this must not.
export function codexQuotaWindows(account: Pick<Account, "limitMode">, quota?: Quota): ModelQuotaWindow[] {
  const windows: ModelQuotaWindow[] = [];
  for (const window of [quota?.primary, quota?.secondary]) {
    if (!window || !Number.isFinite(window.usedPercent)) continue;
    const minutes = window.windowDurationMins;
    const known = typeof minutes === "number" && Number.isFinite(minutes) && minutes > 0;
    const kind = known ? (minutes === 300 ? "fiveHour" : minutes === 10080 ? "weekly" : "other")
      : account.limitMode === "fiveHour" ? "fiveHour" : account.limitMode === "weeklyOnly" ? "weekly" : "unknown";
    windows.push({
      kind, ...(known ? { minutes } : {}),
      remainingFraction: remainingOf(window.usedPercent), resetsAt: timestamp(window.resetsAt),
    });
  }
  return windows;
}
function codexQuota(account: Account, quota: Quota | undefined, fallbackObservedAt: number | undefined, model?: string, now = Date.now()) {
  const windows = codexQuotaWindows(account, quota);
  const modelCooldown = Boolean(model && hasModelQuotaFailure(account, "codex", now, model));
  // A reached flag or per-model failure is exhaustion evidence even when shared windows are positive or absent.
  const status = !quota && !modelCooldown
    ? "unknown" as const
    : modelCooldown || (quota && isExhausted(quota))
      ? "limited" as const
      : quota && hasQuotaEvidence(quota)
        ? "available" as const
        : "unknown" as const;
  const fractions = windows.map(w => w.remainingFraction).filter((v): v is number => typeof v === "number");
  const remaining = status === "limited" ? 0 : quota?.unlimited ? 1 : fractions.length ? Math.min(...fractions) : -1;
  return {
    status, remaining,
    ...(modelCooldown ? { fraction: 0 } : {}),
    summary: {
      source: "codexAccountWindows" as const, sharedAcrossModels: true, status,
      observedAt: timestamp(quota?.observedAt) ?? timestamp(fallbackObservedAt),
      windows,
      ...(modelCooldown ? { remainingFraction: 0 } : {}),
      ...(quota?.unlimited ? { unlimited: true as const } : {}),
    },
  };
}
function geminiQuota(raw: ProviderModel, quota: Quota | undefined, fallbackObservedAt: number | undefined) {
  const exhausted = Boolean(quota && isExhausted(quota));
  const rawSummary = raw.quota?.source === "antigravityQuotaSummary" && Array.isArray(raw.quota.windows) && raw.quota.windows.length
    ? raw.quota
    : undefined;
  const poolId = raw.quota?.poolId ?? antigravityPoolForModel(raw.model || raw.id);
  if (rawSummary) {
    const knownFractions = rawSummary.windows!.map(w => fractionOf(w.remainingFraction)).filter((v): v is number => v !== undefined);
    const expectedKinds: ModelQuotaWindow["kind"][] = poolId === "gemini-argon" ? ["weekly"] : poolId === "gemini" || poolId === "claude-gpt" ? ["fiveHour", "weekly"] : [];
    const computedMissing = expectedKinds.filter(kind => !rawSummary.windows!.some(w => w.kind === kind && fractionOf(w.remainingFraction) !== undefined));
    const missingWindows = rawSummary.missingWindows?.length ? rawSummary.missingWindows : computedMissing;
    const minWindow = knownFractions.length ? Math.min(...knownFractions) : undefined;
    const rawZero = fractionOf(raw.remainingFraction) === 0;
    const limited = exhausted || rawZero || rawSummary.status === "limited" || (minWindow !== undefined && minWindow <= 0);
    const unknownRequired = !limited && (missingWindows.length > 0 || knownFractions.length === 0);
    const fraction = limited ? 0 : unknownRequired ? undefined : minWindow;
    const status = limited ? "limited" as const : unknownRequired ? "unknown" as const : "available" as const;
    const limitedResets = rawSummary.windows!.filter(w => fractionOf(w.remainingFraction) === 0).map(w => timestamp(w.resetsAt)).filter((v): v is number => v !== null);
    const minWindowReset = minWindow !== undefined ? timestamp(rawSummary.windows!.find(w => fractionOf(w.remainingFraction) === minWindow)?.resetsAt) : null;
    const resetsAt = limitedResets.length ? Math.max(...limitedResets) : minWindowReset ?? timestamp(raw.resetsAt) ?? timestamp(rawSummary.resetsAt) ?? timestamp(quota?.primary?.resetsAt);
    return {
      status, remaining: status === "limited" ? 0 : fraction ?? -1, fraction, resetsAt,
      summary: {
        source: "antigravityQuotaSummary" as const,
        sharedAcrossModels: rawSummary.sharedAcrossModels ?? true,
        ...(poolId ? { poolId } : {}),
        status,
        observedAt: timestamp(rawSummary.observedAt) ?? timestamp(quota?.observedAt) ?? timestamp(fallbackObservedAt),
        ...(fraction === undefined ? {} : { remainingFraction: fraction }),
        ...(resetsAt === null ? {} : { resetsAt }),
        windows: rawSummary.windows!,
        ...(missingWindows.length ? { missingWindows } : {}),
      },
    };
  }
  // Prefer the model's own reported fraction; otherwise use the same account's
  // exact per-model quota bucket. Neither present means unknown.
  const reported = fractionOf(raw.remainingFraction);
  const bucket = quota?.primary && Number.isFinite(quota.primary.usedPercent) ? remainingOf(quota.primary.usedPercent) : undefined;
  const fraction = exhausted ? 0 : (reported ?? bucket);
  const status = exhausted ? "limited" as const : fraction === undefined ? "unknown" as const : fraction > 0 ? "available" as const : "limited" as const;
  const resetsAt = exhausted ? timestamp(quota?.primary?.resetsAt) ?? timestamp(raw.resetsAt) : reported !== undefined || bucket === undefined ? timestamp(raw.resetsAt) : timestamp(quota?.primary?.resetsAt) ?? timestamp(raw.resetsAt);
  return {
    status, remaining: status === "limited" ? 0 : fraction ?? -1, fraction, resetsAt,
    summary: {
      source: "geminiModel" as const,
      ...(poolId ? { sharedAcrossModels: true, poolId } : {}),
      status,
      observedAt: timestamp(quota?.observedAt) ?? timestamp(fallbackObservedAt),
      ...(fraction === undefined ? {} : { remainingFraction: fraction }),
      ...(resetsAt === null ? {} : { resetsAt }),
    },
  };
}
// Builds the flat-compatible catalog (`firstSupporting` configured priority;
// `scope: "bestSupportingAccount"` preserved for backwards compatibility). The
// flat fields and `quota` always come from the same winning account; counts are
// anonymous and quota is never summed.
// Account choice: first quota-usable account in configured input order (even if
// stale within validity TTL); only when NO account is usable, prefer fresh over
// stale, then status (available > unknown > limited). quotaUsableAccounts excludes concurrency.
export function providerModelCatalog(provider: Provider, inputs: ProviderCatalogInput[], now = Date.now()): ProviderModel[] {
  interface Candidate { raw: ProviderModel; fresh: boolean; usable: boolean; status: ModelQuotaSummary["status"]; remaining: number; fraction?: number; resetsAt?: number | null; summary: Omit<ModelQuotaSummary, "scope" | "supportingAccounts" | "quotaUsableAccounts"> }
  const entries = new Map<string, { candidates: Candidate[]; supporting: number; usable: number }>();
  const listed = new Map<ProviderCatalogInput, Set<string>>();
  const accountOf = (input: ProviderCatalogInput) => ({ ...input.account, quotas: input.quotas }) as Account;
  const rank = (entry: Candidate) => [
    Number(entry.usable),
    entry.usable ? 1 : Number(entry.fresh),
    entry.usable ? 0 : (entry.status === "available" ? 2 : entry.status === "limited" ? 0 : 1),
  ];
  const better = (next: Candidate, current: Candidate) => {
    const a = rank(next), b = rank(current);
    for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return a[index] > b[index];
    return false;
  };
  for (const input of inputs) {
    const names = new Set<string>(), account = accountOf(input);
    const snapshotAge = input.observedAt === undefined ? Infinity : now - input.observedAt;
    const trusted = input.fresh || snapshotAge >= 0 && snapshotAge <= CATALOG_SNAPSHOT_MAX_AGE;
    listed.set(input, names);
    for (const raw of trusted ? input.models ?? [] : []) {
      const model = raw?.model || raw?.id;
      if (typeof model !== "string" || !model || names.has(model)) continue;
      names.add(model);
      const bucket = providerBucket(provider, model);
      const usable = eligible(account, bucket, now, model) && supportsModel(account, model, now) !== false;
      const evaluated = provider === "gemini" ? geminiQuota(raw, input.quotas[bucket], input.observedAt) : codexQuota(account, input.quotas[bucket], input.observedAt, model, now);
      const candidate: Candidate = { raw, fresh: input.fresh, usable, status: evaluated.status, remaining: evaluated.remaining, summary: evaluated.summary,
        ...("fraction" in evaluated && evaluated.fraction !== undefined ? { fraction: evaluated.fraction } : {}),
        ...("resetsAt" in evaluated ? { resetsAt: evaluated.resetsAt } : {}) };
      const entry = entries.get(model) ?? { candidates: [], supporting: 0, usable: 0 };
      entries.set(model, entry);
      entry.supporting++;
      if (usable) entry.usable++;
      entry.candidates.push(candidate);
    }
  }
  // A failed account with no usable catalog snapshot still counts when its
  // unexpired model directory proves support and its quota snapshot proves usability.
  for (const input of inputs) {
    if (input.fresh) continue;
    for (const [model, entry] of entries) {
      if (listed.get(input)!.has(model)) continue;
      const account = accountOf(input);
      if (supportsModel(account, model, now) !== true) continue;
      entry.supporting++;
      if (eligible(account, providerBucket(provider, model), now, model)) entry.usable++;
    }
  }
  const result: ProviderModel[] = [];
  for (const [model, entry] of entries) {
    let best = entry.candidates[0];
    for (const candidate of entry.candidates.slice(1)) if (better(candidate, best)) best = candidate;
    const { remainingFraction: _fraction, resetsAt: _reset, quota: _quota, ...raw } = best.raw;
    result.push({
      ...raw, id: raw.id || model, model, provider,
      displayName: raw.displayName || model, description: raw.description || "",
      defaultReasoningEffort: raw.defaultReasoningEffort || "", supportedReasoningEfforts: raw.supportedReasoningEfforts || [],
      // Effective values from the winning account's evidence; unknown never means full.
      availability: best.status,
      ...(best.fraction === undefined ? {} : { remainingFraction: best.fraction }),
      ...(provider === "gemini" ? { resetsAt: best.resetsAt ?? null } : best.raw.resetsAt === undefined ? {} : { resetsAt: best.raw.resetsAt }),
      quota: { scope: "bestSupportingAccount", ...best.summary, supportingAccounts: entry.supporting, quotaUsableAccounts: entry.usable, ...(best.fresh ? {} : { stale: true as const }) },
    });
  }
  return result;
}
interface ActiveRun {
  job: Job;
  worker?: Worker;
  reason?: "pause" | "cancel" | "shutdown" | "account" | "configuration";
  failedStop?: boolean;
  done?: Promise<void>;
  windowsBudgetAdmission?: string;
}
export class Scheduler extends EventEmitter {
  runtimeReady: (provider?: Provider) => boolean = () => true;
  private childAccounts = new Map<string, string>();
  /** Installed by the Windows main process only; server/other platforms omit it. */
  windowsBudget?: WindowsBudgetHooks;
  private teamServices = new Map<string, TeamExecutionService>();
  teamEvidence?: {detail(id: string): Promise<import("../shared/windows-verification").VerificationRecord>; compare(id: string): Promise<import("../shared/windows-verification").VerificationComparison>};
  private observedTeamModels(provider: Provider): ProviderModel[] {
    const inputs: ProviderCatalogInput[] = this.catalogAccounts(provider).map(account => {
      const cached = this.catalogSnapshots.get(account.id);
      return {account, quotas: account.quotas, models: cached?.models || account.gemini?.models, fresh: false,
        observedAt: cached?.observedAt || account.gemini?.observedAt};
    });
    return providerModelCatalog(provider, inputs, Date.now());
  }
  private teamService(job: Job): TeamExecutionService {
    let service = this.teamServices.get(job.id);
    if (service && !service.owns(job)) { this.teamServices.delete(job.id); service = undefined; }
    if (!service) {
      service = new TeamExecutionService({job, persist: (draft, goal) => this.store.saveTeam(job, draft, goal), changed: () => this.changed(),
        models: provider => this.observedTeamModels(provider),
        gates: candidate => {
          const reasons: TeamBlocker[] = [];
          if (this.closing || this.maintaining || dispatchHeld(this.store.data, job, process.platform)) reasons.push({code: "paused", message: "调度已暂停或客户端正在维护", action: "resume"});
          if (!this.runtimeReady(providerOf(candidate))) reasons.push({code: "model", message: "目标平台的运行环境尚未准备好"});
          if (this.ownershipBlockers(candidate).length) reasons.push({code: "exit_unknown", message: "相关进程归属尚未确认", action: "reconcile"});
          if (!this.selectAccount(candidate)) reasons.push({code: "account", message: `没有支持固定模型 ${candidate.model} 且额度可用的 ${providerOf(candidate)} 账户`});
          return reasons;
        },
        budget: createTeamBudgetAdapter({projectHooks: () => this.windowsBudget, activeJobs: () => this.windowsActiveJobs()}),
        claims: createTeamClaimsAdapter({job, goalRevision: () => job.goalRevision || 1, workspace: {resolveArtifact: async input => {
          const spec = input.attempt.contract.artifacts.find(row => row.id === input.artifactId);
          if (spec?.kind !== "directory" || !spec.path) return {status: "unverified", complete: false, message: "No current directory artifact declaration"};
          return observeTeamDirectory(job.cwd, spec.path);
        }}, verification: {
          detail: id => { if (!this.teamEvidence) throw Error("当前环境没有可读取的原生验证记录"); return this.teamEvidence.detail(id); },
          compare: id => { if (!this.teamEvidence) throw Error("当前环境无法复核原生验证记录"); return this.teamEvidence.compare(id); },
        }}),
        readContext: input => readTeamContinuation({root: job, home: this.store.jobHome(job.id), chats: this.chats}, input),
        reconcile: () => this.queueControl(job.id, async () => {
          if (this.familyActive(job.id)) throw Error("请先停止主会话及子代理，再核查原进程；不能用声明释放正在运行的范围");
          await this.recover(job);
          await this.store.resumeWrites();
          const before = {state: job.state, recoveryRequired: job.recoveryRequired, autoRecovery: job.autoRecovery,
            waitingFor: job.waitingFor, nextWakeAt: job.nextWakeAt, stage: job.stage};
          job.recoveryRequired = false; clearRecovery(job);
          job.state = job.stopIntent === "cancel" ? "cancelled" : job.stopIntent ? "paused" : "needs_attention";
          job.stage = "原进程已确认退出；请重新预演后继续";
          return () => Object.assign(job, before);
        }),
      });
      this.teamServices.set(job.id, service);
    }
    return service;
  }
  async teamCommand(action: "plan" | "preview" | "read" | "control" | "claim" | "repair" | "budget" | "recheck", raw: unknown) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw Error("团队命令参数无效");
    const {id, ...input} = raw as Record<string, unknown>;
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id)) throw Error("请选择有效的主会话");
    const job = this.store.data.jobs.find(job => job.id === id);
    if (!job || job.agentOrigin || job.mode !== "cli") throw Error("团队操作仅适用于当前受管 CLI 主会话");
    const service = this.teamService(job);
    if (action === "budget") return service.budget(input);
    if (action === "recheck") { if (Object.keys(input).length) throw Error("复核不接受额外参数"); await service.recheck(); return service.read({}); }
    if (action === "plan") return service.plan(input);
    if (action === "preview") return service.preview(input);
    if (action === "read") return service.read(input);
    if (action === "control") {
      const result = await service.control(input);
      if (input.action === "continue" || input.action === "retry") await this.queueControl(job.id, async () => {
        // A team resume never undoes a later native Pause/Cancel or Goal budget stop.
        if (this.active.has(job.id) || job.stopIntent || job.archived || job.recoveryRequired || job.autoRecovery || job.teamExecution?.paused || goalDispatchHeld(job)) return;
        if (!["completed", "needs_attention", "paused"].includes(job.state)) return;
        if (this.familyActive(job.id) || job.existing && job.existing.phase !== "managed") throw Error("请先完成原会话安全恢复");
        const before = {state: job.state, enqueuedAt: job.enqueuedAt, lastError: job.lastError, nextWakeAt: job.nextWakeAt, controlRevision: job.controlRevision};
        job.state = "queued"; job.enqueuedAt = Date.now(); job.lastError = undefined; job.nextWakeAt = undefined;
        job.controlRevision = (job.controlRevision || 0) + 1;
        try { await this.store.save(); } catch (error) { Object.assign(job, before); throw error; }
        this.changed();
      });
      return result;
    }
    if (action === "claim") return service.claim(input, "user");
    if (action === "repair") {
      if (typeof input.taskId !== "string" || !Number.isInteger(input.revision) || !Number.isInteger(input.expectedVersion) || Object.keys(input).some(key => !["taskId", "revision", "expectedVersion"].includes(key))) throw Error("修复预览参数无效");
      return service.repair(input as {taskId: string; revision: number; expectedVersion: number});
    }
    throw Error("未知团队命令");
  }

  windowsActiveJobs() {
    const mains = [...this.active.values()].map(run => run.job);
    return [...mains, ...mains.flatMap(job => (job.subagentTeam?.agents || []).filter(agent => this.childAccounts.has(agent.id) || agent.job.completionPending).map(agent => agent.job))];
  }
  readonly chats: Chats;
  approvals: Approval[] = [];
  private active = new Map<string, ActiveRun>();
  private jobControls = new Map<string, Promise<unknown>>();
  private recoveryTasks = new Map<string, Promise<void>>();
  private timer?: NodeJS.Timeout;
  private ticking = false;
  private tickInFlight?: Promise<void>;
  private controls: Promise<unknown> = Promise.resolve();
  private closing = false;
  private resumeOnShutdown=false;
  private verification = new AbortController();
  private deliveryRecovery?: Promise<void>;
  private deliveryControllers = new Map<string, AbortController>();
  private maintaining = false;
  private windowsAdmissions = new Set<string>();
  private windowsProjectLeases = new Map<string, { root: string; token: string; aliases: Set<string> }>();
  private get currentRun() {
    return Promise.all([...this.active.values()].map((run) => run.done));
  }
  private familyActive(id: string) {
    const home = this.store.jobHome(id);
    return [...this.active.values()].some(
      (run) => this.store.jobHome(run.job.id) === home,
    );
  }
  notificationSettled(id:string){
    return !this.familyActive(id)&&!this.jobControls.has(this.store.jobHome(id))&&!this.recoveryTasks.has(id);
  }
  private accountActive(id: string, runningOnly = false) {
    return [...this.childAccounts.values()].includes(id) || [...this.active.values()].some(
      (run) =>
        run.job.accountId === id &&
        (!runningOnly || run.job.state === "running"),
    );
  }
  accountInUse(id: string) {
    return this.accountActive(id) || this.store.data.jobs.some(job =>
      job.accountId === id && (job.recoveryRequired || ["preparing", "running", "pausing", "needs_attention"].includes(job.state)) ||
      job.subagentTeam?.agents.some(agent => agent.job.accountId === id &&
        (agent.job.recoveryRequired || ["preparing", "running", "pausing", "needs_attention"].includes(agent.job.state))));
  }
  private queueWrites = new Map<string, Promise<void>>();
  private queueControl<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const key = this.store.jobHome(id);
    const dependencies = [this.controls, this.jobControls.get(key)];
    const task = Promise.allSettled(dependencies).then(fn);
    this.jobControls.set(key, task);
    this.changed();
    void task
      .finally(() => {
        if (this.jobControls.get(key) === task) {this.jobControls.delete(key);this.changed();}
      })
      .catch(() => {});
    return task;
  }
  private queueMaintenance<T>(fn: () => Promise<T>): Promise<T> {
    const task = Promise.allSettled([
      this.controls,
      ...this.jobControls.values(),
    ]).then(fn);
    this.controls = task;
    return task;
  }
  private dependenciesBlocked(job: Job) {
    return this.windowsPlanHeld(job) || dependencyBlockers(job, this.store.data.jobs).length > 0 || (job.dependsOn || []).some(id => this.active.has(id) || this.jobControls.has(this.store.jobHome(id)));
  }
  private windowsPlanHeld(job: Job): boolean {
    if (!job.windowsPlan) return false;
    const parsed = windowsPlanBindingSchema.safeParse(job.windowsPlan);
    if (!parsed.success) return true;
    const plan = parsed.data;
    if (this.windowsAdmissions.has(plan.requestId) || !plan.released || plan.gate === "approval-before-start" && !plan.approved) return true;
    try { this.windowsPlanJobs(plan.requestId); return false; }
    catch { return true; }
  }
  private windowsPlanCapacity(job: Job): boolean {
    if (!job.windowsPlan) return true;
    return [...this.active.values()].filter(run => projectKey(run.job.projectCwd || run.job.cwd, process.platform) === projectKey(job.projectCwd || job.cwd, process.platform)).length < job.windowsPlan.limit;
  }
  private windowsPathsOverlap(left: string, right: string) {
    const a = projectKey(left, process.platform), b = projectKey(right, process.platform);
    // projectKey normalizes both Windows and POSIX separators to '/'.
    return a === b || a.startsWith(b.endsWith("/") ? b : b + "/") || b.startsWith(a.endsWith("/") ? a : a + "/");
  }
  private windowsLeaseOwners(job: Job): string[] {
    if (!this.windowsProjectLeases.size) return [];
    return [...this.windowsProjectLeases].filter(([, lease]) => [job.cwd, job.projectCwd].filter((value): value is string => !!value).some(cwd => this.windowsPathsOverlap(lease.root, cwd) || lease.aliases.has(projectKey(cwd, process.platform)))).map(([owner]) => owner);
  }
  private async windowsLeaseBlocked(job: Job): Promise<boolean> {
    if (!this.windowsProjectLeases.size) return false;
    if (this.windowsLeaseOwners(job).length) return true;
    for (const cwd of [job.cwd, job.projectCwd].filter((value): value is string => !!value)) {
      let resolved: string;
      try { resolved = await fs.realpath(cwd); }
      catch { return true; } // A missing/redirected root cannot be proved independent.
      for (const lease of this.windowsProjectLeases.values()) if (this.windowsPathsOverlap(lease.root, resolved)) {
        lease.aliases.add(projectKey(cwd, process.platform));
        try { this.changed(); } catch { /* Alias discovery still blocks admission. */ }
        return true;
      }
    }
    return false;
  }
  /** The caller releases only after its Windows Job Object is confirmed idle. */
  acquireWindowsProjectLease(cwd: string, ownerId: string): Promise<() => void> {
    return this.queueMaintenance(async () => {
      this.maintaining = true;
      try {
        await this.tickInFlight;
        if (this.closing || !path.isAbsolute(cwd) || !/^[a-zA-Z0-9-]{1,160}$/.test(ownerId)) throw Error("项目验证租约无效或客户端正在关闭");
        const root = await fs.realpath(cwd);
        if (!(await fs.stat(root)).isDirectory()) throw Error("验证项目目录不存在");
        const prior = this.windowsProjectLeases.get(ownerId);
        if (prior && prior.root !== root) throw Error("验证租约身份已属于另一项目");
        if ([...this.windowsProjectLeases].some(([owner, lease]) => owner !== ownerId && this.windowsPathsOverlap(root, lease.root))) throw Error("该项目已有真实验证正在进行");
        if (this.globalOwnership().length) throw Error("请先完成未知进程归属恢复，再执行项目验证");
        const aliases = prior?.aliases ?? new Set<string>([projectKey(cwd, process.platform)]);
        for (const job of this.store.data.jobs) {
          let overlaps = false;
          for (const candidate of [job.cwd, job.projectCwd].filter((value): value is string => !!value)) {
            let resolved = candidate;
            try { resolved = await fs.realpath(candidate); }
            catch { if (this.active.has(job.id) || job.recoveryRequired) throw Error("无法核实运行任务的项目目录"); }
            if (this.windowsPathsOverlap(root, resolved)) { overlaps = true; aliases.add(projectKey(candidate, process.platform)); }
          }
          if (overlaps && (this.familyActive(job.id) || job.recoveryRequired || job.existing && job.existing.phase !== "managed" && !["completed", "cancelled"].includes(job.state))) throw Error("请先停止同一项目的模型任务并完成恢复");
        }
        const token = prior?.token ?? randomUUID();
        this.windowsProjectLeases.set(ownerId, { root, token, aliases });
        try { this.changed(); } catch { /* Native validation owns the lease even if a UI observer fails. */ }
        return () => {
          if (this.windowsProjectLeases.get(ownerId)?.token !== token) return;
          this.windowsProjectLeases.delete(ownerId);
          try { this.changed(); } catch { /* Lease release must not fail on UI publication. */ }
        };
      } finally { this.maintaining = false; }
    });
  }
  private teamAccountEligible(account: Account, job: Job) {
    const now = Date.now();
    if (!job.model) return true;
    return supportsModel(account, job.model, now) !== false &&
      eligible(account, providerBucket(providerOf(job), job.model, job.bucket), now, job.model);
  }
  private catalogAccounts(provider: Provider, mode: Job["mode"] = "cli", now = Date.now()) {
    return routedProviderAccounts(this.store.data.accounts, provider, mode).filter(account =>
      account.status !== "reauth" && !(account.expiresAt && account.expiresAt <= now));
  }
  private selectionPool(job: Job) {
    // Keep configured array order stable (A, B, C). CLI runtimes share only
    // access tokens; a Desktop runtime must exclusively own its account profile.
    const held=this.domains?.blockedAccounts([...this.recoveryTasks.keys()]);
    const routed = new Set(routedProviderAccounts(this.store.data.accounts, providerOf(job), job.mode));
    return this.store.data.accounts.map((account) => {
      const conflict = !routed.has(account) ||
        providerOf(job)==="gemini" && !!job.geminiRuntime && job.geminiRuntime!=="antigravity" ||
        !this.teamAccountEligible(account, job) ||
        held?.has(account.id)||
        this.accounts.busy.has(account.id) ||
        job.mode === "desktop" && [...this.childAccounts.values()].includes(account.id) ||
        [...this.active.values()].some(
          (run) =>
            run.job.id !== job.id &&
            run.job.accountId === account.id &&
            (job.mode === "desktop" || run.job.mode === "desktop"),
        );
      return conflict ? { ...account, enabled: false } : account;
    });
  }
  private selectAccount(job: Job) {
    return pickAccount(
      this.selectionPool(job),
      0,
      job.bucket,
      Date.now(),
      "roundRobin",
      job.model,
    );
  }
  private probes = new Map<string, number>();
  // Private per-account last successful catalog (real model metadata only, no auth);
  // used when a later inspection is busy or transient so a sole account does not vanish.
  private catalogSnapshots = new Map<string, {models: ProviderModel[]; quotas: Record<string, Quota>; observedAt: number}>();
  async providerModels(provider: Provider): Promise<ProviderModel[]> {
    const inputs: ProviderCatalogInput[] = [];
    const known = new Set(this.store.data.accounts.map(account => account.id));
    for (const id of this.catalogSnapshots.keys()) if (!known.has(id)) this.catalogSnapshots.delete(id);
    for (const account of this.catalogAccounts(provider)) {
      try {
        const result = await this.accounts.inspect(account.id, true);
        const observedAt = Date.now();
        if (result.models.length) this.catalogSnapshots.set(account.id, { models: result.models.filter(model => model && typeof model === "object"), quotas: result.quotas, observedAt });
        else this.catalogSnapshots.delete(account.id);
        inputs.push({ account, quotas: result.quotas, models: result.models, fresh: true, observedAt });
      } catch (error) {
        this.log(`${account.label}: ${redact(error)}`, "warning");
        // Busy or transient inspections reuse the last successful catalog, marked stale with its own timestamp.
        const snapshot = this.catalogSnapshots.get(account.id);
        const geminiModels = provider === "gemini" ? account.gemini?.models : undefined;
        const geminiAt = typeof account.gemini?.observedAt === "number" ? account.gemini.observedAt : undefined;
        const models = snapshot?.models ?? geminiModels;
        // Gemini model fractions and quota buckets stay from the same snapshot time,
        // while preserving newer local exhaustion (for example recordProviderOutcome).
        let quotas: Record<string, Quota>;
        if (provider === "gemini" && snapshot) {
          quotas = { ...snapshot.quotas };
          for (const [key, current] of Object.entries(account.quotas)) {
            const prev = quotas[key];
            if (!prev || (current.observedAt >= snapshot.observedAt && isExhausted(current)) || (current.observedAt > snapshot.observedAt && !isExhausted(prev))) {
              quotas[key] = current;
            }
          }
        } else {
          quotas = Object.keys(account.quotas).length ? account.quotas : snapshot?.quotas ?? {};
        }
        inputs.push({ account, quotas, fresh: false, ...(models ? { models } : {}),
          ...(snapshot ? { observedAt: snapshot.observedAt } : geminiAt === undefined ? {} : { observedAt: geminiAt }) });
      }
    }
    // Account settings can change while a native catalog request is in flight.
    const current = new Set(this.catalogAccounts(provider));
    return providerModelCatalog(provider, inputs.filter(input => current.has(input.account)), Date.now());
  }
  private inspectForWorker(account: Account, listModels = true) {
    return account.cockpitCodex
      ? this.accounts.inspect(account.id, listModels, true)
      : this.accounts.inspect(account.id, listModels);
  }
  private async acquireChildRuntime(child: Job): Promise<ChildRuntime> {
    if (this.closing) throw Error("客户端正在退出，不能启动子代理");
    Object.assign(child, normalizeProviderJob(child));
    await this.providerModels(providerOf(child));
    const selection = this.selectAccount(child);
    if (!selection) throw Error(`没有支持 ${child.model || "默认模型"} 且额度已核实的 ${providerOf(child)} 账户。请添加账户或等待额度恢复，再向此子代理发送后续任务。`);
    const account = this.store.data.accounts.find(account => account.id === selection.account.id)!;
    this.childAccounts.set(child.id, account.id);
    try {
      const prepared = await this.inspectForWorker(account);
      if (this.closing || !eligible(account, child.bucket, Date.now(), child.model) || providerOf(account) !== providerOf(child) || supportsModel(account, child.model) === false)
        throw Error("子代理账户状态已变化，请重试派发");
      if (child.accountId && child.accountId !== account.id) child.rotations++;
      child.accountId = account.id;
      if (providerOf(child)==="gemini") child.geminiRuntime="antigravity";
      await this.store.save(); this.changed();
      let released = false;
      return {
        auth: workerAuthFor(account, prepared.auth), models: prepared.models,
        cli: providerCli(account,this.store.data.settings),
        serviceTier: serviceTierFor(account, child),
        refresh: async () => workerAuthFor(account, await this.accounts.refreshTokens(account.id)),
        release: async outcome => {
          if (released) return;
          released = true;
          if (outcome) {
            recordProviderOutcome(account, child, outcome, Date.now(), this.store.data.settings.retrySeconds * 1000);
            if (outcome.kind === "error" && errorKind(outcome.error) === "auth") account.status = "reauth";
            else if (outcome.kind === "error" && errorKind(outcome.error) === "transient") account.blockedUntil = Date.now() + this.store.data.settings.retrySeconds * 1000;
          }
          this.childAccounts.delete(child.id);
          await this.store.save(); this.changed();
        },
      };
    } catch (error) { this.childAccounts.delete(child.id); throw error; }
  }
  private publishTimer?: NodeJS.Timeout;
  readonly warmups: AccountWarmups;
  private warmupRecovery: Promise<void>;
  private warmupRecoveryCount = 0;
  private awaitingWarmups = false;
  private backgroundProbe?: Promise<void>;
  private lastWarmupRecovery = 0;
  private questionReplies = new Map<string, QuestionRecord["answers"]>();
  private syncAgentRoot(
    job: Job,
    patch: Partial<import("../shared/types").AgentState>,
  ) {
    if (!job.agentOrigin || !job.threadId) return;
    for (const owner of this.store.data.jobs) {
      if (this.store.jobHome(owner.id) !== this.store.jobHome(job.id)) continue;
      const agent = owner.agents?.find(
        (agent) => agent.threadId === job.threadId,
      );
      if (agent)
        Object.assign(agent, { model: job.model, effort: job.effort }, patch, {
          updatedAt: Date.now(),
        });
    }
  }
  private recordQuestion(
    a: Approval,
    status: QuestionRecord["status"],
    answers?: QuestionRecord["answers"],
  ) {
    a.historyId ||= `question:${randomUUID()}`;
    a.createdAt ||= Date.now();
    return this.chats
      .question(a, status, answers)
      .then(() => this.emit("chatChanged", a.jobId));
  }
  constructor(
    readonly store: Store,
    readonly accounts: Accounts,
    private factories: Record<"cli" | "desktop", WorkerFactory>,
    private recover: (job: Job) => Promise<void> = async () => {},
    private beforeStart: (job: Job) => Promise<void> = async () => {},
    private domains?:RecoveryDomains,
  ) {
    super();
    this.chats = new Chats(store.root);
    this.warmups = new AccountWarmups(
      store,
      () => this.changed(),
      (account, record) =>
        new WarmupRunner(
          store,
          accounts,
          account,
          async (home) => {
            record.home = home;
            record.processSafe = false;
            await store.save();
          },
          record.resetAt,
        ),
      (account) => {
        if (
          !this.runtimeReady() || this.closing ||
          this.maintaining ||
          this.recoveryTasks.size > 0 ||
          accounts.busy.has(account.id) ||
          store.data.jobs.some((j) => j.recoveryRequired)
        )
          return false;
        if (
          store.data.jobs.some(
            (j) =>
              j.accountId === account.id &&
              ["preparing", "running", "pausing"].includes(j.state),
          )
        )
          return false;
        return this.active.size
          ? !this.accountActive(account.id)
          : !store.data.jobs.some(
              (j) =>
                ["queued", "preparing", "running", "pausing"].includes(
                  j.state,
                ) ||
                (j.state === "waiting" && (j.nextWakeAt || 0) <= Date.now()),
            );
      },
      (account) => accounts.busy.delete(account.id),
    );
    this.warmupRecovery = this.recoverWarmups();
    accounts.quotaObserved = (account, previous, fresh) =>
      this.warmups.observe(
        account,
        previous,
        fresh,
        this.accountActive(account.id, true),
      );
  }
  snapshot(): Snapshot {
    return structuredClone({
      ...this.store.data,
      jobs: this.store.data.jobs.map(job => {
        if (!job.teamExecution && !job.contextContinuation) return job;
        const {teamExecution, contextContinuation: _context, subagentTeam: internalTeam, goalCompletion: _goalClaims, ...view} = job;
        if (teamExecution) view.agents = view.agents?.slice(-50).map(agent => ({...agent, prompt: agent.prompt?.slice(0, 500), message: agent.message?.slice(0, 1500)}));
        else (view as Job).subagentTeam = internalTeam;
        return {...view, ...(teamExecution ? {teamSummary: {id: teamExecution.id, revision: teamExecution.revision, paused: teamExecution.paused,
          tasks: teamExecution.tasks.length, accepted: teamExecution.tasks.filter(task => task.state === "accepted").length,
          blocked: teamExecution.tasks.filter(task => task.state === "blocked").length}} : {})};
      }),
      approvals: this.approvals,
      login: this.accounts.loginDisplay,
      loginError: this.accounts.loginError,
      loginResult: this.accounts.loginResult,
      platform: process.platform,
    });
  }
  synchronizeHistory(action: (idle: (job: Job) => boolean) => Promise<void>) {
    return this.queueMaintenance(async () => {
      await this.tickInFlight;
      if (this.closing) return;
      this.maintaining = true;
      try {
        await action(job => !this.familyActive(job.id) && !job.recoveryRequired && !job.autoRecovery);
      } finally {
        this.maintaining = false;
      }
    });
  }
  private recoverWarmups() {
    this.warmupRecoveryCount++;
    return this.warmups.recover().catch(error=>this.log(error,"warning")).finally(()=>{
      this.warmupRecoveryCount--;this.changed();
    });
  }
  operations() {
    // Read only the fields used by the inspector; do not clone prompts, large
    // transcripts or account login payloads for a periodic operations refresh.
    const snapshot:Snapshot={...this.store.data,approvals:this.approvals,platform:process.platform},now=Date.now();
    const jobs=new Map(snapshot.jobs.map(job=>[job.id,job])),homes=new Map<string,string>();
    const runtime=indexOperations(snapshot,{cliReady:this.runtimeReady(),cliReadyFor:job=>this.runtimeReady(providerOf(job)),closing:this.closing,maintaining:this.maintaining,priming:this.warmupRecoveryCount>0,primeBlocking:!this.ticking||this.awaitingWarmups,
      windowsLease:job=>this.windowsLeaseOwners(job),windowsPlanHeld:job=>this.windowsPlanHeld(job),windowsCapacity:job=>this.windowsPlanCapacity(job),
      windowsBudget:job=>this.windowsBudget?.gate(job,this.windowsActiveJobs()).map(gate=>gate.message)??[],
      active:[...this.active.keys()],controls:[...this.jobControls.keys()],recovering:[...this.recoveryTasks.keys()],ownership:job=>this.ownershipBlockers(job),
      home:(id:string)=>{let home=homes.get(id);if(!home){home=this.store.jobHome(id,jobs);homes.set(id,home);}return home;},selectable:(job:Job)=>!!this.selectAccount(job),
      accountReasons:(job:Job)=>{
        const counts:Partial<Record<AccountGateCode,number>>={},pool=this.selectionPool(job);
        this.store.data.accounts.forEach((account,i)=>{
          if (providerOf(account) !== providerOf(job)) return;
          for(const reason of accountGateReasons(account,job,account.enabled&&!pool[i].enabled,now))counts[reason]=(counts[reason]||0)+1;
        });return counts;
      }});
    return {at:now,cards:snapshot.jobs.map(job=>operationCard(snapshot,job,runtime))};
  }
  operationsObservation() {
    const jobs=new Map(this.store.data.jobs.map(job=>[job.id,job]));
    return operationObservation(this.store.data,this.approvals,{active:new Set(this.active.keys()),controls:new Set(this.jobControls.keys()),home:id=>this.store.jobHome(id,jobs)},process.platform);
  }
  private observerFailures=new WeakSet<Function>();
  private notifyObservers(event:"operationsObserved"|"snapshot",...args:unknown[]) {
    for(const listener of this.rawListeners(event)){
      const failed=(error:unknown)=>{
        if(this.observerFailures.has(listener))return;
        this.observerFailures.add(listener);
        this.store.data.logs.push({id:randomUUID(),at:Date.now(),level:"warning",message:`状态订阅处理失败（${event}）：${redact(error instanceof Error?error.message:String(error),2000)}`});
        this.trimLogs();
      };
      try{
        // rawListeners preserves once wrappers and isolates each subscriber.
        const result=listener.apply(this,args);
        if(result&&typeof result.then==="function")void Promise.resolve(result).catch(failed);
      }catch(error){failed(error);}
    }
  }
  private trimLogs(){
    let characters = 0;
    this.store.data.logs = this.store.data.logs
      .slice(-500).reverse().filter((log) => {characters += log.message.length;return characters <= 500_000;}).reverse();
  }
  changed() {
    // Separate from the coalesced renderer snapshots: observers can retain
    // distinct scheduler facts even when several changes occur within100ms.
    if(this.listenerCount("operationsObserved"))this.notifyObservers("operationsObserved");
    if (this.publishTimer) return;
    this.publishTimer = setTimeout(() => {
      this.publishTimer = undefined;
      if (this.listenerCount("snapshot"))
        this.notifyObservers("snapshot", this.snapshot());
    }, 100);
    this.publishTimer.unref?.();
  }
  log(
    message: unknown,
    level: "info" | "warning" | "error" | "output" = "info",
    jobId?: string,
  ) {
    const redacted = redact(message);
    const value =
      redacted.length > 12000
        ? redacted.slice(0, 12000) +
          "\n[本条输出过长，后续内容请查看 Codex 会话]"
        : redacted;
    if (!value.trim()) return;
    const last = this.store.data.logs.at(-1);
    if (
      level === "output" &&
      last?.level === "output" &&
      last.jobId === jobId &&
      last.message.length + value.length <= 12000
    )
      last.message = redact(last.message + value);
    else
      this.store.data.logs.push({
        id: randomUUID(),
        at: Date.now(),
        level,
        message: value,
        jobId,
      });
    this.trimLogs();
    this.changed();
  }
  add(input: NewJob, existing?: { link: ExistingLink; threadId: string; turnId?: string }, schedule?: Job["schedule"], requestId?: string): Promise<Job> {
    if (!requestId) return this.addOnce(input, existing, schedule);
    return this.queueMaintenance(async () => {
      this.maintaining = true;
      try { await this.tickInFlight; return await this.addOnce(input, existing, schedule, requestId); }
      finally { this.maintaining = false; }
    });
  }
  saveDelivery(id: string, revision: number, input: DeliveryCheck[]) {
    const checks = deliveryChecksSchema.parse(input);
    return this.queueControl(id, async () => {
      const job = this.store.data.jobs.find(j => j.id === id);
      if (!job) throw Error("任务不存在");
      if (job.windowsPlan) throw Error("此阶段的验收条件已冻结，请在目标中修改下一轮计划");
      if (this.closing || this.familyActive(id) || job.recoveryRequired) throw Error("请先暂停任务，再修改验收条件");
      if ((job.delivery?.revision || 0) !== revision) throw Error("验收条件已更改，请重新打开后再保存");
      const previous = job.delivery, state = job.state, before = structuredClone(job);
      job.delivery = {revision: revision + 1, checks, reports: previous?.reports || [],
        blockedCompletion: !!checks.length && (state === "completed" || previous?.blockedCompletion), pendingCompletion: false};
      if (job.delivery.blockedCompletion && state === "completed") {job.state = "needs_attention"; job.lastError = "验收条件已更改，请重新验收交付产物";}
      try {
        if(!checks.length && previous?.blockedCompletion && state === "needs_attention" && !job.stopIntent) {
          job.state="completed";job.lastError=undefined;
          await this.advanceDeliveryQueue(job);
        }
        await this.store.save();
      } catch (failure) {
        restoreJobFields(job, before);throw failure;
      }
      this.changed();
      return structuredClone(job.delivery);
    });
  }
  readDelivery(id: string) {
    const job = this.store.data.jobs.find(j => j.id === id);
    if (!job) throw Error("任务不存在");
    return structuredClone(job.delivery || {revision: 0, checks: [], reports: []});
  }
  deliveryTarget(id: string) {
    const job = this.store.data.jobs.find(j => j.id === id);
    if (!job) throw Error("任务不存在");
    if (this.closing || this.familyActive(id) || job.recoveryRequired) throw Error("任务正在运行或恢复，无法更新交付证据");
    return structuredClone(job);
  }
  deliveryPrompt(id: string) {
    const delivery = this.readDelivery(id), report = delivery.reports.at(-1);
    if (!report || report.revision !== delivery.revision || report.status === "passed") throw Error("没有当前版本的失败验收结果");
    return deliveryRepairPrompt(report);
  }
  cancelDelivery(id:string) {
    if(!this.store.data.jobs.some(job=>job.id===id))throw Error("任务不存在");
    const controller=this.deliveryControllers.get(id);controller?.abort();return {cancelled:!!controller};
  }
  interruptDeliveryChecks() {
    this.verification.abort();
  }
  flagDeliveryEvidence(id: string, revision: number, reportId: string, reason: "changed" | "unverified") {
    return this.queueControl(id, async () => {
      const job = this.store.data.jobs.find(j => j.id === id);
      if (!job) throw Error("任务不存在");
      if (this.closing || this.familyActive(id) || job.recoveryRequired) throw Error("任务正在运行或恢复，无法更新交付证据");
      const delivery = job.delivery;
      if (!delivery || delivery.revision !== revision || delivery.reports.at(-1)?.id !== reportId)
        throw Error("交付证据已更新，请重新检查");
      const before = structuredClone(job);
      delivery.staleEvidence = {reportId, at: Date.now(), reason};
      job.stage = "交付证据已失效";
      if (job.state === "completed") {
        job.state = "needs_attention"; delivery.blockedCompletion = true;
        job.lastError = "交付证据已失效，请重新验收产物";
      }
      try {await this.store.save();}
      catch (error) {
        restoreJobFields(job, before); throw error;
      }
      this.changed(); return structuredClone(job.delivery);
    });
  }
  checkDelivery(id: string, source: "manual" | "recovery" = "manual", signal?: AbortSignal, expected?: {revision: number; reportId?: string}) {
    return this.queueControl(id, async () => {
      const job = this.store.data.jobs.find(j => j.id === id);
      if (!job) throw Error("任务不存在");
      signal?.throwIfAborted();
      if (this.closing || this.familyActive(id) || job.recoveryRequired) throw Error("请先暂停任务，再检查交付产物");
      const delivery = job.delivery;
      if (!delivery?.checks.length) throw Error("请先设置交付验收条件");
      if (expected && (delivery.revision !== expected.revision || delivery.reports.at(-1)?.id !== expected.reportId))
        throw Error("交付证据已更新，请重新检查");
      const previous = structuredClone(job);
      try {
      const wasBlocked = delivery.blockedCompletion || delivery.pendingCompletion;
      const report = await this.recordDelivery(job, source, signal);
      if (report.status !== "passed" && job.state === "completed") {
        job.state = "needs_attention"; delivery.blockedCompletion = true;
        job.lastError = "交付验收未通过，请检查结果并修正产物";
      }
      if (wasBlocked && report.status === "passed" && job.state === "needs_attention" && !job.stopIntent) {
        job.state = "completed"; job.lastError = undefined; delivery.blockedCompletion = false;
        await this.advanceDeliveryQueue(job);
      }
      await this.store.save(); this.changed();
      return structuredClone(delivery);
      } catch (error) {
        restoreJobFields(job, previous);
        this.changed();
        throw error;
      }
    });
  }
  private async recordDelivery(job: Job, source: DeliveryReport["source"], signal?: AbortSignal) {
    const delivery = job.delivery!;
    const controller=new AbortController();this.deliveryControllers.set(job.id,controller);
    try {
    if (source !== "manual") {delivery.pendingCompletion = true; await this.store.save();}
    job.stage = "正在验收交付产物"; this.changed();
    const report = await verifyDelivery(job.cwd, delivery.checks, {revision: delivery.revision, source, turnId: job.turnId, signal: AbortSignal.any([this.verification.signal,controller.signal,...(signal ? [signal] : [])])});
    delivery.reports = [...delivery.reports, report].slice(-10);
    // A service shutdown is an interrupted read, not failed artifact evidence.
    // Recheck it on restart unless the user deliberately paused/cancelled work.
    delivery.pendingCompletion = !job.stopIntent && this.verification.signal.aborted && report.findings.some(f=>f.code === "cancelled");
    delete delivery.staleEvidence;
    if (source !== "manual") delivery.blockedCompletion = report.status !== "passed";
    job.stage = report.status === "passed" ? "交付验收通过" : "交付验收未通过";
    return report;
    } finally {if(this.deliveryControllers.get(job.id)===controller)this.deliveryControllers.delete(job.id);}
  }
  private async advanceDeliveryQueue(job: Job) {
    const next = job.queuedMessages?.[0];
    if (!next) return;
    const before={pendingMessage:job.pendingMessage,attachments:job.attachments,model:job.model,effort:job.effort,
      bucket:job.bucket,
      planMode:job.planMode,multiAgent:job.multiAgent,subagentPolicy:job.subagentPolicy,serviceTier:job.serviceTier,review:job.review,
      completionMarker:job.completionMarker,completionRetries:job.completionRetries,enqueuedAt:job.enqueuedAt};
    const undo=()=>{
      Object.assign(job,before);
      if(!job.queuedMessages?.some(message=>message.id===next.id))job.queuedMessages=[next,...(job.queuedMessages||[])];
      job.queueRevision=(job.queueRevision||0)+1;
    };
    job.queuedMessages = job.queuedMessages!.slice(1);
    job.queueRevision = (job.queueRevision || 0) + 1;
    try {await this.chats.user(job.id, next.text, next.attachments.map(a => a.path).join("\n"), next.id);}
    catch(error){undo();throw error;}
    job.pendingMessage = next.text; job.attachments = next.attachments;
    if (next.model !== undefined) job.model = next.model;
    job.bucket = providerBucket(providerOf(job), job.model, job.bucket);
    if (next.effort !== undefined) job.effort = next.effort;
    if (next.planMode !== undefined) job.planMode = next.planMode;
    if (next.multiAgent !== undefined) job.multiAgent = next.multiAgent;
    if (next.subagentPolicy !== undefined) job.subagentPolicy = next.subagentPolicy;
    if (next.serviceTier !== undefined) job.serviceTier = next.serviceTier;
    job.review = next.review; job.completionMarker = undefined; job.completionRetries = 0;
    job.state = "queued"; job.enqueuedAt = Date.now();
    return undo;
  }
  private async finishRecordedCompletion(job:Job, source:"automatic"|"recovery") {
    if(source === "recovery") {
      await this.chats.flush(job.id);
      for(const agent of job.agents||[])await this.chats.flush(agent.threadId);
      // The protocol reducer can finish after the success checkpoint. Once
      // the old owner is idle, include its retained final records in the window.
      if(job.completionPending && job.completion)
        job.completion.finishedAt=Math.max(job.completion.finishedAt,Date.now());
    }
    let failed=false,undo:undefined|(()=>void);
    if (!job.stopIntent && !this.closing && job.delivery?.checks.length)
      failed=(await this.recordDelivery(job,source)).status !== "passed";
    if (job.stopIntent === "cancel") job.state="cancelled";
    else if (job.stopIntent || job.archived || this.closing) job.state="paused";
    else if (failed) {
      job.state="needs_attention";
      job.lastError="交付验收未通过，请检查结果并修正产物";
      this.log(job.lastError,"warning",job.id);
    } else {
      job.state="completed";job.lastError=undefined;
      if(job.recoveryAttempts)recordRecovery(job,"completed");
      this.log(source === "recovery" ? "已恢复完成回执，仅补充验收和结果收尾，未重新执行本轮" : "Codex 正常完成本轮任务，未检测到额度中断","info",job.id);
      undo=await this.advanceDeliveryQueue(job);
    }
    if(job.stopIntent){
      job.goalResumeAfterQuota=false;job.goalResumeAfterModelChange=false;
      if(job.recoveryAttempts)recordRecovery(job,"stopped");
    }
    if(source === "recovery") {
      // advanceDeliveryQueue may have changed completed to queued.
      const state=job.state as Job["state"];
      this.syncAgentRoot(job,{turnId:job.turnId,status:state === "completed" ? "completed" :
        state === "queued" ? "waiting" : state === "paused" || state === "cancelled" ? "interrupted" : "errored"});
    }
    clearRecovery(job);job.recoveryAttempts=0;
    if(!(this.closing&&this.resumeOnShutdown&&!job.stopIntent&&job.state==="paused"))job.completionPending=undefined;
    return undo;
  }
  private async addOnce(
    input: NewJob,
    existing?: { link: ExistingLink; threadId: string; turnId?: string },
    schedule?: Job["schedule"],
    requestId?: string,
  ) {
    input = normalizeProviderJob(input);
    const fingerprint = requestId ? createHash("sha256").update(JSON.stringify(input)).digest("hex") : undefined;
    if (requestId) {
      if (this.closing) throw Error("客户端正在关闭");
      const existingRequest = this.store.data.jobs.find(j => j.clientRequest?.id === requestId);
      if (existingRequest) {
        if (existingRequest.clientRequest!.fingerprint !== fingerprint) throw Error("请求标识已用于不同任务");
        return existingRequest;
      }
    }
    if (schedule) {
      const admitted = this.store.data.jobs.find(
        (job) =>
          job.schedule?.taskId === schedule.taskId &&
          job.schedule.runId === schedule.runId,
      );
      if (admitted) {
        await this.store.save();
        return admitted;
      }
    }
    const stat = await fs.stat(input.cwd);
    if (!stat.isDirectory()) throw new Error("工作目录不存在");
    if (
      existing &&
      (this.active.size ||
        this.store.data.jobs.some(
          (j) =>
            j.recoveryRequired ||
            [
              "queued",
              "waiting",
              "watching",
              "preparing",
              "running",
              "pausing",
              "rotating",
            ].includes(j.state),
        ))
    )
      throw new Error("另一任务已开始，请先暂停它再接入原会话");
    const {deliveryChecks, ...jobInput} = input;
    const checks = deliveryChecksSchema.parse(deliveryChecks || []);
    const job: Job = {
      ...jobInput,
      ...(checks.length ? {delivery: {revision: 1, checks, reports: []}} : {}),
      ...(requestId ? {clientRequest: {id: requestId, fingerprint: fingerprint!}} : {}),
      ...(schedule ? { schedule,...(schedule.sourceCwd?{projectCwd:schedule.sourceCwd}:{}) } : {}),
      ...(input.interactive ? { pendingMessage: input.prompt } : {}),
      id: randomUUID(),
      state: existing ? "watching" : "queued",
      ...(existing
        ? {
            existing: existing.link,
            threadId: existing.threadId,
            turnId: existing.turnId,
            stage: "接入已有会话，等待核实原进程",
          }
        : {}),
      rotations: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    if (input.interactive)
      await this.chats.user(
        job.id,
        input.prompt,
        input.attachments?.map((a) => a.path).join("\n"),
      );
    this.store.data.jobs.push(job);
    try { await this.store.save(); } catch(error) { this.store.data.jobs = this.store.data.jobs.filter(j => j !== job); throw error; }
    this.changed();
    void this.tick().catch((error) => this.log(error, "error"));
    return job;
  }
  start() {
    if (this.verification.signal.aborted) this.verification = new AbortController();
    if (!this.deliveryRecovery) {
      this.deliveryRecovery = (async () => {
        for (const job of this.store.data.jobs.filter(j => j.delivery?.pendingCompletion && !j.completionPending && !j.stopIntent)) {
          if (this.closing) break;
          try { await this.checkDelivery(job.id, "recovery"); }
          catch (error) { this.log(error, "warning", job.id); }
        }
      })().finally(() => {this.deliveryRecovery = undefined;});
    }
    this.warmups.start();
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(
      () => void this.tick().catch((error) => this.log(error, "error")),
      1000,
    );
    void this.tick().catch((error) => this.log(error, "error"));
  }
  createGoal(input: NewJob, tokenBudget: number | null, start: boolean) {
    if (providerOf(input) === "gemini") {
      return this.queueMaintenance(async () => {
        await this.tickInFlight;
        if (this.closing || this.maintaining)
          throw new Error("客户端正在处理其他会话操作，请稍后再创建目标");
        const normalized = normalizeProviderJob(input);
        if (normalized.mode !== "cli" || normalized.attachments?.length || normalized.review)
          throw new Error("请先创建持续目标，再在聊天中补充文件或发起审查");
        if (!(await fs.stat(normalized.cwd)).isDirectory())
          throw new Error("工作目录不存在");
        const { deliveryChecks, ...jobInput } = normalized;
        const checks = deliveryChecksSchema.parse(deliveryChecks || []);
        const now = Date.now();
        const id = randomUUID();
        const job: Job = {
          ...jobInput,
          ...(checks.length ? { delivery: { revision: 1, checks, reports: [] } } : {}),
          prompt: "",
          interactive: true,
          id,
          state: start ? "queued" : "paused",
          ...(start ? { goalStartRequested: true } : {}),
          rotations: 0,
          createdAt: now,
          updatedAt: now,
        };
        applyGeminiGoalCommand(
          job,
          "thread/goal/set",
          {
            objective: normalized.prompt,
            tokenBudget,
            status: start ? "active" : "paused",
          },
          now,
        );
        this.store.data.jobs.push(job);
        await this.store.save();
        this.changed();
        return job;
      });
    }
    return this.queueMaintenance(async () => {
      await this.tickInFlight;
      if (this.closing || this.maintaining)
        throw new Error("客户端正在处理其他会话操作，请稍后再创建目标");
      if (input.mode !== "cli" || input.attachments?.length || input.review)
        throw new Error("请先创建持续目标，再在聊天中补充文件或发起审查");
      if (!(await fs.stat(input.cwd)).isDirectory())
        throw new Error("工作目录不存在");
      this.maintaining = true;
      const {deliveryChecks, ...jobInput} = input;
      const checks = deliveryChecksSchema.parse(deliveryChecks || []);
      const job: Job = {
        ...jobInput,
        ...(checks.length ? {delivery: {revision: 1, checks, reports: []}} : {}),
        prompt: "",
        interactive: true,
        id: randomUUID(),
        state: "paused",
        rotations: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      let rpc: Rpc | undefined;
      try {
        const home = this.store.jobHome(job.id);
        await fs.mkdir(home, { recursive: true, mode: 0o700 });
        rpc = await Rpc.open(this.store.data.settings.cliPath, home);
        rpc.on("request", (m) =>
          rpc?.reject(m.id!, "创建目标不执行模型或工具"),
        );
        const result = await prepareThread(rpc, undefined, {
          cwd: input.cwd,
          approvalPolicy: input.approvalPolicy,
          sandbox: "read-only",
          ...(input.model ? { model: input.model } : {}),
          config: { "features.goals": false },
        });
        job.threadId = result.thread.id;
        const saved = await rpc.call("thread/goal/set", {
          threadId: job.threadId,
          objective: input.prompt,
          tokenBudget,
          status: "paused",
          origin: "user",
        });
        if (
          saved.goal?.threadId !== job.threadId ||
          saved.goal.status !== "paused"
        )
          throw new Error("目标保存状态未确认，请检查新建会话");
        job.goal = saved.goal;
        await rpc.close();
        rpc = undefined;
        if (start) {
          // Only activate after unloading. A loaded active Goal can start its
          // own turn before the Scheduler selects and authenticates an account.
          rpc = await Rpc.open(this.store.data.settings.cliPath, home);
          rpc.on("request", (m) => rpc?.reject(m.id!, "目标等待调度后执行"));
          const activated = await rpc.call("thread/goal/set", {
            threadId: job.threadId,
            status: "active",
            origin: "user",
          });
          if (
            activated.goal?.threadId !== job.threadId ||
            activated.goal.status !== "active"
          )
            throw new Error("目标尚未确认激活，未排队执行");
          job.goal = activated.goal;
          await rpc.close();
          rpc = undefined;
          job.goalStartRequested = true;
          job.state = "queued";
        }
        this.store.data.jobs.push(job);
        await this.store.save();
        this.changed();
        return job;
      } catch (error) {
        if (job.threadId || error instanceof ProcessSafetyError) {
          job.state = "needs_attention";
          if (error instanceof ProcessSafetyError) job.recoveryRequired = true;
          job.lastError = redact(
            error instanceof Error ? error.message : String(error),
          );
          if (!this.store.data.jobs.some((j) => j.id === job.id))
            this.store.data.jobs.push(job);
          await this.store.save();
          this.changed();
        }
        throw error;
      } finally {
        try {
          await rpc?.close();
        } catch (error) {
          job.state = "needs_attention";
          job.recoveryRequired = true;
          job.lastError = "目标创建进程停止尚未确认，请先处理恢复状态";
          if (!this.store.data.jobs.some((j) => j.id === job.id))
            this.store.data.jobs.push(job);
          await this.store.save();
          this.changed();
          throw error;
        } finally {
          this.maintaining = false;
        }
      }
    });
  }
  private async refreshDue(now: number) {
    const routed = new Set(routedProviderAccounts(this.store.data.accounts, "codex"));
    const blocked = this.domains?.blockedAccounts([...this.recoveryTasks.keys()]);
    // A full probe rotation can outlast the poll interval. Keep dispatch order intact.
    let next: Account | undefined;
    let oldest = Infinity;
    for (const a of this.store.data.accounts) {
      const last = this.probes.get(a.id) ?? -Infinity;
      if (
        last >= oldest ||
        now - last < this.store.data.settings.pollSeconds * 1000 ||
        (a.blockedUntil ?? 0) > now ||
        (providerOf(a) === "codex" && !routed.has(a)) ||
        !a.enabled ||
        (typeof a.expiresAt === "number" && a.expiresAt <= now) ||
        a.status === "reauth" ||
        this.accounts.busy.has(a.id) ||
        blocked?.has(a.id) ||
        Object.values(a.warmups || {}).some(
          (w) => w.status === "running" || w.processSafe === false,
        ) ||
        this.accountActive(a.id)
      )
        continue;
      next = a;
      oldest = last;
      if (last === -Infinity) break;
    }
    if (!next) return;
    this.probes.set(next.id, now);
    await this.accounts
      .inspect(
        next.id,
        !freshModelAccess(next, now) &&
          this.store.data.jobs.some(
            (j) => ["queued", "waiting"].includes(j.state) && !!j.model,
          ),
      )
      .catch((error) =>
        this.log(
          `${next.label}: ${redact(error instanceof Error ? error.message : error)}`,
          "warning",
        ),
      );
  }
  private tick(): Promise<void> {
    if (this.tickInFlight) return this.tickInFlight;
    this.tickInFlight = this.tickOnce().finally(() => {
      this.tickInFlight = undefined;
    });
    return this.tickInFlight;
  }
  private ownershipIds(){return [...new Set([...this.recoveryTasks.keys(),...this.store.data.jobs.filter(j=>j.recoveryRequired).map(j=>j.id)])];}
  private ownershipBlockers(job:Job){return this.domains?this.domains.blockers(job,[...this.recoveryTasks.keys()]):this.ownershipIds();}
  private globalOwnership(){return this.domains?this.domains.global([...this.recoveryTasks.keys()]):this.ownershipIds();}
  private async refreshRecoveryDomains(){if(this.domains){await this.domains.refresh([...this.recoveryTasks.keys()]);this.changed();}}
  recoveryPlan():RecoveryPlan{
    const recovering=[...this.recoveryTasks.keys()],entries=this.domains?.view(recovering)||this.ownershipIds().map(id=>({id,title:this.store.data.jobs.find(j=>j.id===id)?.title||id,status:"global" as const,reason:"missingProof" as const,affected:this.store.data.jobs.filter(j=>["queued","waiting"].includes(j.state)).map(j=>j.id),accounts:[],projects:[]}));
    return {id:this.domains?.identity(recovering)||createHash("sha256").update(JSON.stringify(entries)).digest("hex"),at:Date.now(),entries};
  }
  async inspectRecovery(expected?:string){
    if(expected&&this.recoveryPlan().id!==expected)throw Error("恢复计划已变化，请重新查看");
    await this.refreshRecoveryDomains();return this.recoveryPlan();
  }
  private pumpRecovery(now: number) {
    for (const job of this.store.data.jobs) {
      if (
        !job.autoRecovery ||
        job.autoRecovery.nextAttemptAt > now ||
        this.recoveryTasks.has(job.id) ||
        this.jobControls.has(this.store.jobHome(job.id)) ||
        (this.familyActive(job.id) && !this.active.get(job.id)?.failedStop) ||
        job.historySource?.issue ||
        (job.existing && job.existing.phase !== "managed")
      )
        continue;
      // Do not await a control from tick: maintenance controls may themselves
      // be waiting for this tick. The persisted gate prevents early dispatch.
      const task = this.queueControl(job.id, async () => {
        if (this.closing || this.maintaining || !job.autoRecovery) return;
        try {
          const active = this.active.get(job.id);
          if (active) {
            await active.done;
            await active.worker?.close();
          }
          await this.recover(job);
          await this.store.resumeWrites();
          await this.teamServices.get(job.id)?.confirmRecovery();
          if (job.teamExecution && !this.teamServices.has(job.id)) await this.teamService(job).confirmRecovery();
          // Close/ownership checks must complete before releasing the global
          // gate, including when Pause or Cancel was requested before a crash.
          const previous = structuredClone(job), recorded = !!job.completionPending;
          try {
            job.recoveryRequired = false;
            clearRecovery(job);
            if (recorded) await this.finishRecordedCompletion(job,"recovery");
            else {
              const budgetHeld=job.resumeAfterShutdown&&job.goal&&
                (job.goal.status==="budgetLimited"||goalBudgetState(job.goal)==="limited")&&!job.pendingMessage&&!job.review;
              job.state = job.stopIntent === "cancel" ? "cancelled"
                : job.stopIntent || job.archived || this.closing ? "paused" : budgetHeld?"needs_attention":"queued";
              if (job.state === "queued" && job.goal?.status === "active" &&
                !job.pendingMessage && !job.review && !job.submissionUncertain)
                job.goalStartRequested = true;
              job.stage = job.state === "queued" ? "已恢复，等待继续原会话" : undefined;
              job.lastError = budgetHeld?"已达到目标 Token 预算，尚未标记目标完成":undefined;
              recordRecovery(job, job.state === "queued" ? "resumed" : "stopped");
            }
            job.updatedAt=Date.now();
            job.resumeAfterShutdown=undefined;
            await this.store.save();
          } catch (error) {
            const stop = {stopIntent:job.stopIntent,controlRevision:job.controlRevision};
            restoreJobFields(job, previous);
            if((stop.controlRevision||0)>(previous.controlRevision||0))Object.assign(job,stop);
            throw error;
          }
          this.active.delete(job.id);
          this.log(
            recorded ? "已恢复原完成回执，未重复执行已完成回合" : job.state === "queued"
              ? "中断会话已自动恢复，将继续原任务"
              : "已确认中断会话停止，保留用户的停止状态",
            "info",
            job.id,
          );
        } catch (error) {
          job.lastError = redact(
            error instanceof Error ? error.message : error,
          );
          job.recoveryRequired = true;
          job.state = "needs_attention";
          scheduleRecovery(job, "process");
          this.log(
            `自动恢复暂未完成，将稍后重试：${job.lastError}`,
            "warning",
            job.id,
          );
          await this.store.save();
        } finally {
          this.changed();
        }
      });
      this.recoveryTasks.set(job.id, task);
      void task
        .catch((error) => this.log(error, "error", job.id))
        .finally(() => {
          this.recoveryTasks.delete(job.id);this.changed();
        });
    }
  }
  private async tickOnce() {
    if ((!this.runtimeReady("codex") && !this.runtimeReady("gemini")) || this.ticking || this.closing || this.maintaining) return;
    this.ticking = true;
    try {
      this.awaitingWarmups=true;
      try{await this.warmupRecovery;}finally{this.awaitingWarmups=false;}
      const now = Date.now();
      if (this.closing || this.maintaining) return;
      this.pumpRecovery(now);
      await this.refreshRecoveryDomains();
      if (
        this.globalOwnership().length > 0 ||
        this.store.data.jobs.some(
          (j) =>
            (j.existing &&
              j.existing.phase !== "managed" &&
              !["cancelled", "completed"].includes(j.state)),
        )
      )
        return;
      const findRunnable = () =>
        orderTasks(this.store.data.jobs).find(
          (j) =>
            ["queued", "waiting"].includes(j.state) &&
            this.runtimeReady(providerOf(j)) &&
            !this.windowsPlanHeld(j) && this.windowsPlanCapacity(j) &&
            !this.windowsBudget?.gate(j, this.windowsActiveJobs()).length &&
            !this.windowsLeaseOwners(j).length &&
            !j.autoRecovery && !goalDispatchHeld(j) &&
            !this.ownershipBlockers(j).length &&
            !dispatchHeld(this.store.data, j, process.platform) &&
            projectHasCapacity(this.store.data, j, [...this.active.values()].map(r => r.job), process.platform) &&
            !dependencyBlockers(j, this.store.data.jobs).length &&
            !this.jobControls.has(this.store.jobHome(j.id)) &&
            !this.familyActive(j.id) &&
            this.selectAccount(j),
        );
      let runnable = findRunnable();
      if (
        !this.active.size &&
        !runnable &&
        this.store.data.jobs.some(
          (j) =>
            j.state === "queued" ||
            (j.state === "waiting" && (j.nextWakeAt || 0) <= now),
        )
      ) {
        await this.warmups.yieldToTask();
        runnable = findRunnable();
      }
      if (!this.active.size && !runnable) await this.refreshDue(now);
      else if (this.active.size && !this.backgroundProbe) {
        this.backgroundProbe = this.refreshDue(now)
          .catch((error) => this.log(error, "warning"))
          .finally(() => {
            this.backgroundProbe = undefined;
          });
      }
      if (now - this.lastWarmupRecovery > 30000) {
        this.lastWarmupRecovery = now;
        this.warmupRecovery = this.recoverWarmups();
      }
      this.warmups.pump();
      await this.refreshRecoveryDomains();
      if (this.closing || this.globalOwnership().length)
        return;
      const limit = Math.max(
        1,
        Math.min(8, this.store.data.settings.maxConcurrentTasks ?? 3),
      );
      for (const job of orderTasks(this.store.data.jobs)) {
        if (this.closing || this.maintaining || this.active.size >= limit)
          break;
        if (!this.runtimeReady(providerOf(job))) continue;
        if (
          this.familyActive(job.id) ||
          this.ownershipBlockers(job).length>0 ||
          dispatchHeld(this.store.data, job, process.platform) ||
          !projectHasCapacity(this.store.data, job, [...this.active.values()].map(r => r.job), process.platform) ||
          !this.windowsPlanCapacity(job) ||
          !!this.windowsBudget?.gate(job, this.windowsActiveJobs()).length ||
          this.dependenciesBlocked(job) || goalDispatchHeld(job) ||
          job.autoRecovery ||
          this.jobControls.has(this.store.jobHome(job.id)) ||
          !["queued", "waiting"].includes(job.state)
        )
          continue;
        if (this.windowsProjectLeases.size) {
          if (await this.windowsLeaseBlocked(job)) continue;
          // Resolving a symlink can yield to a later user pause or maintenance
          // command. Recheck ownership and intent after that asynchronous read.
          if (this.closing || this.maintaining) break;
          if (this.familyActive(job.id) || this.ownershipBlockers(job).length || this.dependenciesBlocked(job) || goalDispatchHeld(job) || job.autoRecovery || this.jobControls.has(this.store.jobHome(job.id)) || !["queued", "waiting"].includes(job.state)) continue;
        }
        const selection = this.selectAccount(job);
        if (
          job.state === "waiting" &&
          (job.nextWakeAt ?? 0) > now &&
          !selection
        )
          continue;
        if (!selection) {
          const pool = this.catalogAccounts(providerOf(job), job.mode, now);
          const requestedModels = job.model ? [job.model] : [];
          const modelWait =
            requestedModels.length > 0 &&
            pool.length > 0 &&
            pool.every((a) => requestedModels.some(model => supportsModel(a, model, now) === false));
          const supported = requestedModels.length > 0
            ? pool.filter((a) => requestedModels.every(model => supportsModel(a, model, now) !== false))
            : pool;
          const held = this.domains?.blockedAccounts([...this.recoveryTasks.keys()]);
          const accountBusyOrBlocked = (a: Account) =>
            this.accounts.busy.has(a.id) ||
            Boolean(held?.has(a.id)) ||
            Object.values(a.warmups || {}).some((w) => w.status === "running" || w.processSafe === false) ||
            (job.mode === "desktop" && [...this.childAccounts.values()].includes(a.id)) ||
            [...this.active.values()].some(
              (run) =>
                run.job.id !== job.id &&
                run.job.accountId === a.id &&
                (job.mode === "desktop" || run.job.mode === "desktop"),
            ) ||
            a.status === "offline" ||
            (a.blockedUntil ?? 0) > now ||
            (providerOf(a) === "gemini" && !!job.geminiRuntime && job.geminiRuntime !== "antigravity");
          const quotaWait =
            !modelWait &&
            supported.length > 0 &&
            supported.every((a) => {
              if (accountBusyOrBlocked(a)) return false;
              const bucket = providerBucket(providerOf(a), job.model, job.bucket);
              return (
                hasModelQuotaFailure(a, bucket, now, job.model) ||
                isExhausted(a.quotas[bucket])
              );
            });
          const quotaWaitText = `当前没有可用额度（${job.model || "所选模型"}），将保留任务并在恢复后自动继续`;
          job.state = "waiting";
          job.waitingFor = modelWait ? "model" : undefined;
          job.stage = modelWait
            ? "等待支持所选模型的账户"
            : quotaWait
              ? "当前没有可用额度"
              : "等待可用账户";
          job.lastError = modelWait
            ? "暂时没有参与轮换的账户支持所选模型。会自动复查，也可以切换模型继续原任务。"
            : quotaWait
              ? quotaWaitText
              : undefined;
          job.nextWakeAt = modelWait
            ? Math.max(
                now + 1000,
                Math.min(
                  ...pool.flatMap(a => requestedModels.map(model =>
                    (a.modelDenials?.[model] || a.modelAccess?.observedAt || now) + MODEL_ACCESS_TTL)),
                ),
              )
            : nextWake(
                pool,
                job.bucket,
                Date.now(),
                this.store.data.settings.retrySeconds * 1000,
                job.model,
              );
          this.log(
            modelWait
              ? "暂时没有参与轮换的账户支持所选模型。会自动复查，也可以切换模型继续原任务。"
              : quotaWait
                ? `${quotaWaitText}（预计 ${new Date(job.nextWakeAt).toLocaleString()} 复查）`
                : `暂无可用账户，等待到 ${new Date(job.nextWakeAt).toLocaleString()} 后重新向服务器核实额度`,
            "info",
            job.id,
          );
          await this.store.save();
          this.changed();
          continue;
        }
        let windowsBudgetAdmission: string | undefined;
        if (this.windowsBudget) {
          const observedControl = job.controlRevision || 0;
          try { windowsBudgetAdmission = await this.windowsBudget.reserve(job, this.windowsActiveJobs()); }
          catch (error) { job.stage = "项目预算未允许这次启动，请查看预算记录"; this.log(error, "warning", job.id); this.changed(); continue; }
          // Durable reservation yields to user controls and maintenance. It
          // does not itself authorize ignoring a pause received meanwhile.
          if (this.closing || this.maintaining || this.active.size >= limit || !this.runtimeReady(providerOf(job)) || (job.controlRevision || 0) !== observedControl || !["queued", "waiting"].includes(job.state) || this.familyActive(job.id) || this.ownershipBlockers(job).length || this.dependenciesBlocked(job) || goalDispatchHeld(job) || job.autoRecovery || this.jobControls.has(this.store.jobHome(job.id)) || dispatchHeld(this.store.data, job, process.platform) || this.windowsLeaseOwners(job).length || !this.selectAccount(job)) {
            if (windowsBudgetAdmission) await this.windowsBudget.finished(windowsBudgetAdmission, "not-started", true).catch(error => this.log(error, "warning", job.id));
            continue;
          }
        }
        // A control can arrive while project-lease checks yield, even without a
        // budget hook. Never admit a stale selection across that control lock.
        if (this.jobControls.has(this.store.jobHome(job.id)) || !["queued", "waiting"].includes(job.state)) continue;
        const active: ActiveRun = { job, windowsBudgetAdmission };
        this.active.set(job.id, active);
        this.changed();
        active.done = this.run(job, selection.account).catch((error) => {
          job.state = "needs_attention";
          job.recoveryRequired = true;
          job.lastError = redact(error);
          active.failedStop = true;
          scheduleRecovery(job, "process");
          this.log(error, "error", job.id);
          void this.store.save().catch((e) => this.log(e, "error", job.id));
          this.changed();
        });
      }
    } finally {
      this.ticking = false;
      for (const service of this.teamServices.values()) service.wake();
    }
  }
  private updateQuota(account: Account, quotas: Record<string, Quota>) {
    if (!Object.keys(quotas).length) return;
    const previous = account.quotas;
    const now = Date.now();
    if (quotas.codex) {
      reconcileModelQuotaFailures(account, "codex:", () => quotas.codex, now);
    }
    if (Object.keys(quotas).some((key) => key.startsWith("gemini:"))) {
      reconcileModelQuotaFailures(account, "gemini:", (key) => quotas[key], now);
    }
    account.quotas = { ...account.quotas, ...quotas };
    account.status = Object.values(account.quotas).some(isExhausted)
      ? "limited"
      : Object.values(account.quotas).some(hasQuotaEvidence)
        ? "ready"
        : "unknown";
    this.warmups.observe(
      account,
      previous,
      account.quotas,
      this.accountActive(account.id, true),
    );
    this.changed();
  }
  private async run(job: Job, account: Account) {
    const active = this.active.get(job.id)!;
    const startedAt = Date.now();
    let poll: NodeJS.Timeout | undefined;
    let outcome: Outcome | undefined;
    let quotaPause = false;
    try {
      job.state = "preparing";
      if(this.domains)job.runtimeDomain=undefined;
      if(job.delivery) {job.delivery.blockedCompletion=false;job.delivery.pendingCompletion=false;}
      job.waitingFor = undefined;
      this.syncAgentRoot(job, { status: "pendingInit" });
      job.accountId = account.id;
      if (providerOf(job)==="gemini") job.geminiRuntime="antigravity";
      job.nextWakeAt = undefined;
      job.lastError = undefined;
      job.stage = "核实账户额度与模型权限";
      await this.store.save();
      this.changed();
      const prepared = await this.inspectForWorker(account);
      if (active.reason || this.closing) {
        outcome = { kind: "interrupted" };
      } else {
        if (isExhausted(prepared.quotas[job.bucket]) || (job.model && hasModelQuotaFailure(account, job.bucket, Date.now(), job.model)))
          throw {
            codexErrorInfo: "usageLimitExceeded",
            message: "额度在准备会话时已用尽",
          };
        if (providerOf(job) === "gemini" && !this.teamAccountEligible(account, job))
          throw new ModelRoutingError("Gemini 代理组所选模型的权限或可用额度尚未核实，等待重新选号");
        if (job.model && supportsModel(account, job.model) === false)
          throw new ModelRoutingError("优先使用目录中列有所选模型的账户");
        if (
          job.model &&
          freshModelAccess(account) &&
          account.modelAccess!.complete &&
          !account.modelAccess!.ids.includes(job.model) &&
          this.selectAccount(job)?.account.id !== account.id
        )
          throw new ModelRoutingError("优先使用目录中列有所选模型的账户");
        await this.beforeStart(job);
        await this.refreshRecoveryDomains();
        if(this.ownershipBlockers(job).length||this.domains?.blockedAccounts([...this.recoveryTasks.keys()]).has(account.id))throw new RecoveryError("相关资源正在恢复，等待归属核查后继续");
        if (active.reason || this.closing) {
          throw Error("任务准备已取消");
        }
        const home = this.store.jobHome(job.id);
        await fs.mkdir(home, { recursive: true, mode: 0o700 });
        // New chats inherit the client's configured MCP servers and installed tools.
        // Existing chat-specific settings remain local to that chat.
        const commonHome = path.join(this.store.root, "cli-profile");
        try {
          await fs.copyFile(
            path.join(commonHome, "config.toml"),
            path.join(home, "config.toml"),
            fs.constants.COPYFILE_EXCL,
          );
        } catch (e: any) {
          if (!["ENOENT", "EEXIST"].includes(e.code)) throw e;
        }
        try {
          await fs.copyFile(
            path.join(commonHome, "AGENTS.md"),
            path.join(home, "AGENTS.md"),
          );
        } catch (e: any) {
          if (e.code !== "ENOENT") throw e;
        }
        for (const directory of ["skills", "plugins"]) {
          try {
            const source = await fs.realpath(path.join(commonHome, directory));
            await fs.symlink(
              source,
              path.join(home, directory),
              process.platform === "win32" ? "junction" : "dir",
            );
          } catch (e: any) {
            if (!["ENOENT", "EEXIST"].includes(e.code)) throw e;
          }
        }
        this.catalogSnapshots.set(account.id, {models: prepared.models, quotas: prepared.quotas, observedAt: Date.now()});
        const tokens = workerAuthFor(account, prepared.auth);
        active.worker = this.factories[job.mode]({
          job,
          home,
          persist: async () => { await this.store.save(); this.changed(); },
          domain:this.domains?owner=>captureWindowsDomain(this.store,job,owner):undefined,
          cli: providerCli(account,this.store.data.settings),
          serviceTier: serviceTierFor(account, job),
          // Keep status updates out of the user's message and noninteractive tasks.
          ...(job.interactive && job.mode === "cli" ? { instructions: [
            "For tool-based work, briefly tell the user the goal and first action before starting. For multi-step work, share a short plan and identify the current step.",
            "Report concrete progress at milestones or blockers and roughly every 30–60 seconds during longer work when there is news. Mention what finished and what comes next. Use the user's language. Do not include private reasoning, secrets, or raw logs.",
            "Answer simple questions directly. Respect requests for silence or an exact output format. End with the result, verification, and anything still pending.",
          ].join(" ") } : {}),
          geminiCli: this.store.data.settings.antigravityCliPath||"agy",
          providerModels: async (provider = providerOf(job)) => provider === providerOf(job) ? prepared.models : this.providerModels(provider),
          subagentModelCatalog: provider => this.providerModels(provider),
          canStartChild: child => providerOf(child) === providerOf(job) &&
            prepared.models.some(model => model.id === child.model || model.model === child.model) &&
            this.teamAccountEligible(account, child),
          childRuntime: child => this.acquireChildRuntime(child),
          team: this.teamService(job), projectBudgetAdmission: active.windowsBudgetAdmission,
          prepareContinuation: (child, childHome) => prepareTeamContinuation({root: job, job: child, home: childHome,
            rootHome: this.store.jobHome(job.id), chats: this.chats, persist: async () => { await this.store.save(); }}),
          resumePrompt: this.store.data.settings.resumePrompt,
          checkpoint: async (threadId, turnId, submitted = true) => {
            job.threadId = threadId;
            if (job.goal && providerOf(job) === "gemini" && job.goal.threadId !== threadId) {
              job.goal.threadId = threadId;
            }
            job.importedRollout = undefined;
            if (turnId) {
              this.syncAgentRoot(job, { turnId, status: "running" });
              job.turnId = turnId;
              if (submitted) {
                job.providerHandoff = undefined;
                job.pendingMessage = undefined;
                job.attachments = undefined;
                job.review = undefined;
                job.desktopSubmissionPending = false;
                job.goalStartRequested = false;
              }
            }
            await this.store.save();
            this.changed();
          },
          shouldStart: () => !active.reason && !this.closing,
          refresh: async () => {
            const auth = await this.accounts.refreshTokens(account.id);
            return workerAuthFor(account, auth);
          },
        });
        const worker = active.worker;
        worker.on("chat", (method, params) => {
          if (
            method === "item/completed" &&
            params.item?.type === "agentMessage"
          )
            this.syncAgentRoot(job, { message: params.item.text });
          void this.chats
            .event(job.id, method, params)
            .then(() => this.emit("chatChanged", job.id))
            .catch((error) => this.log(error, "error", job.id));
        });
        worker.on("childChat", (threadId, method, params) => {
          void this.chats
            .event(threadId, method, params)
            .then(() => this.emit("chatChanged", threadId))
            .catch((error) => this.log(error, "error", job.id));
        });
        worker.on("agent", (agent) => {
          const agents = (job.agents ??= []);
          const previous = agents.find((a) => a.threadId === agent.threadId);
          if (previous) Object.assign(previous, agent);
          else agents.push(agent);
          // Independently continued descendants remain visible in every saved
          // ancestor tree, rather than forking a second status history.
          for (const owner of this.store.data.jobs) {
            if (
              owner === job ||
              owner.threadId === agent.threadId ||
              this.store.jobHome(owner.id) !== this.store.jobHome(job.id)
            )
              continue;
            const known = owner.agents?.find(
              (a) => a.threadId === agent.threadId,
            );
            if (known) Object.assign(known, agent);
            else if (owner.agents?.some((a) => a.threadId === job.threadId))
              (owner.agents ??= []).push({ ...agent });
          }
          void this.store
            .save()
            .catch((error) => this.log(error, "error", job.id));
          this.changed();
        });
        worker.on("usage", (usage) => {
          job.tokenUsage = usage;
          if (active.windowsBudgetAdmission && !job.teamExecution) void this.windowsBudget?.usage(active.windowsBudgetAdmission, job).catch(error => this.log(error, "warning", job.id));
          this.changed();
        });
        worker.on("goal", (goal: ThreadGoal | null) => {
          if (goal && goal.threadId !== job.threadId) return;
          if (goal && job.goal && goal.objective !== job.goal.objective) job.goalRevision = (job.goalRevision || 1) + 1;
          job.goal = goal;
          void this.teamServices.get(job.id)?.recheck().catch(error => this.log(error, "warning", job.id));
          void this.store
            .save()
            .catch((error) => this.log(error, "error", job.id));
          this.changed();
        });
        worker.on("stage", (stage: string) => {
          job.stage = stage;
          this.changed();
        });
        worker.on("heartbeat", () => {
          job.lastHeartbeatAt = Date.now();
          this.changed();
        });
        worker.on("quota", (quotas) => { const current = this.store.data.accounts.find(row => row.id === job.accountId); if (current) this.updateQuota(current, quotas); });
        worker.on("childQuota", (accountId: string | undefined, quotas: Record<string, Quota>) => {
          if (!accountId || ![...this.childAccounts.values()].includes(accountId)) return;
          const childAccount = this.store.data.accounts.find(row => row.id === accountId);
          if (childAccount) this.updateQuota(childAccount, quotas);
        });
        worker.on("output", (text) => {
          job.lastActivityAt = Date.now();
          this.log(text, "output", job.id);
        });
        worker.on("log", (text) => this.log(text, "info", job.id));
        worker.on("approval", (approval) => {
          approval.reviewId=randomUUID();
          if (approval.kind === "input")
            void this.recordQuestion(approval, "pending").catch((e) =>
              this.log(e, "error", job.id),
            );
          this.approvals.push(approval);
          this.log(
            "Codex 等待你的审批或输入，任务和账户保持不变",
            "info",
            job.id,
          );
        });
        worker.on("approvalResolved", (id) => {
          const a = this.approvals.find(
            (a) => a.jobId === job.id && a.id === id,
          );
          if (a?.kind === "input") {
            const answers = this.questionReplies.get(a.historyId!);
            this.questionReplies.delete(a.historyId!);
            void this.recordQuestion(
              a,
              answers
                ? active.reason || this.closing
                  ? "unconfirmed"
                  : "answered"
                : "expired",
              active.reason || this.closing ? undefined : answers,
            ).catch((e) => this.log(e, "error", job.id));
          }
          this.approvals = this.approvals.filter(
            (a) => !(a.jobId === job.id && a.id === id),
          );
          this.changed();
        });
        worker.on("stopError", (error) => {
          active.failedStop = true;
          this.log(error, "error", job.id);
        });
        await worker.start(tokens);
        if (active.windowsBudgetAdmission) await this.windowsBudget?.started(active.windowsBudgetAdmission).catch(error => this.log(error, "warning", job.id));
        if (active.reason || this.closing) {
          job.state = "pausing";
          await worker.stop();
        } else {
          job.state = "running";
          this.log(
            `使用 ${account.label} 继续会话 ${job.threadId}`,
            "info",
            job.id,
          );
        }
        await this.store.save();
        this.changed();
        let polling = false;
        poll = setInterval(() => {
          if (polling || active.reason) return;
          polling = true;
          void (providerOf(job) === "gemini" ? this.accounts.inspect(account.id).then(result => result.quotas) : worker.quota())
            .catch((error) =>
              this.log(`额度读取暂时失败：${redact(error)}`, "warning", job.id),
            )
            .finally(() => {
              polling = false;
            });
        }, this.store.data.settings.pollSeconds * 1000);
        outcome = await worker.done;
        if (active.failedStop && outcome.kind !== "quota")
          throw new Error("停止确认失败，保留任务等待检查");
        if (outcome.kind === "completed" && (!active.reason||active.reason==="shutdown") && !job.stopIntent && (!this.closing||this.resumeOnShutdown)) {
          job.completion = {
            revision:(job.completion?.revision ?? 0)+1,
            startedAt,finishedAt:Date.now(),threadId:job.threadId,turnId:job.turnId,
          };
          job.completionPending=true;
          await this.store.save();
        }
      }
    } catch (error) {
      if (error instanceof ProcessSafetyError) active.failedStop = true;
      outcome = {
        kind:
          active.reason === "configuration" && !active.worker && error instanceof Error && error.message === "任务准备已取消"
            ? "interrupted"
            : error instanceof RecoveryError
            ? "recoverable"
            : error instanceof ModelRoutingError
              ? "modelRoute"
              : errorKind(error) === "quota"
                ? "quota"
                : isModelRejection(error, job.model)
                  ? "modelUnavailable"
                  : "error",
        error,
      };
    } finally {
      if (poll) clearInterval(poll);
      if (outcome?.kind === "quota") {
        // Persist the hold before cleanup. A failed close must only retry process
        // verification, never the quota-limited turn.
        account = this.store.data.accounts.find(row => row.id === job.accountId) || account;
        recordProviderOutcome(account, job, outcome, Date.now(), this.store.data.settings.retrySeconds * 1000);
        quotaPause = !job.stopIntent;
        job.stopIntent ??= "pause";
        job.resumeAfterShutdown = undefined;
        await this.store.save().catch(error => this.log(error, "error", job.id));
      }
      try {
        if (active.worker) await active.worker.close();
      } catch (error) {
        active.failedStop = true;
        outcome = { kind: "error", error };
        this.log(`任务进程清理失败：${redact(error)}`, "error", job.id);
      }
      for (const a of this.approvals.filter(
        (a) => a.jobId === job.id && a.kind === "input",
      )) {
        const submitted = this.questionReplies.has(a.historyId!);
        this.questionReplies.delete(a.historyId!);
        await this.recordQuestion(
          a,
          submitted ? "unconfirmed" : "expired",
        ).catch((e) => this.log(e, "error", job.id));
      }
      this.approvals = this.approvals.filter((a) => a.jobId !== job.id);
      await this.chats.flush(job.id);
      for (const agent of job.agents ?? [])
        await this.chats.flush(agent.threadId);
    }
    await this.queueWrites.get(job.id)?.catch(() => {});
    if (job.completionPending && job.completion && !active.failedStop)
      job.completion.finishedAt=Date.now();
    account = this.store.data.accounts.find(row => row.id === job.accountId) || account;
    const hadCompletion=!!job.completionPending;
    let undoCompletionQueue:undefined|(()=>void);
    // Only a separate user stop overrides the quota outcome and native Goal.
    const stopReason = quotaPause && job.stopIntent === "pause" ? active.reason : job.stopIntent || active.reason;
    // A later native/user Goal stop also governs a reconnect already waiting
    // for child cleanup. Never turn it into an ordinary continuation prompt.
    if (outcome && ["quota", "recoverable", "interrupted"].includes(outcome.kind) &&
        !job.pendingMessage && !job.review && !job.submissionUncertain && job.goal &&
        (["paused", "blocked", "budgetLimited"].includes(job.goal.status) || goalBudgetState(job.goal)==="limited"))
      outcome = {kind:"goalStopped"};
    const serviceExit=this.closing&&this.resumeOnShutdown&&!job.stopIntent;
    const resumeSystemPause=serviceExit&&(hadCompletion||!outcome||["completed","interrupted","recoverable"].includes(outcome.kind));
    if (stopReason && !["shutdown", "account", "configuration"].includes(stopReason)) {
      job.goalResumeAfterQuota = false;
      job.goalResumeAfterModelChange = false;
    }
    if (stopReason === "cancel" && !active.failedStop) job.state = "cancelled";
    else if ((stopReason === "pause" || this.closing&&(!serviceExit||resumeSystemPause)) && !active.failedStop)
      job.state = "paused";
    else if (active.failedStop) {
      job.recoveryRequired = true;
      job.state = "needs_attention";
      job.lastError = "无法确认原进程停止，禁止启动第二个任务进程";
      scheduleRecovery(job, "process");
    } else if (stopReason === "configuration" && outcome && ["interrupted", "recoverable"].includes(outcome.kind) && !job.completionPending) {
      job.state = "paused";
    } else if (stopReason === "account" && outcome && ["interrupted", "recoverable"].includes(outcome.kind) && !job.completionPending) {
      job.state = "queued"; job.rotations++;
      this.log("5 小时账户已恢复：原代理组已停止，准备使用优先账户继续原会话", "info", job.id);
    } else if (outcome?.kind === "quota") {
      // Keep the thread and any native Goal continuation for an explicit resume.
      // A quota refresh may admit new work, but cannot restart this turn.
      clearRecovery(job);
      job.state = "paused";
      job.stage = "额度已用尽，任务已暂停";
      job.lastError = "会话已保存，请检查账户额度后手动恢复任务。";
      this.log(`${job.stage}。${job.lastError}`, "warning", job.id);
    } else if (
      outcome?.kind === "modelUnavailable" ||
      outcome?.kind === "modelRoute"
    ) {
      if (outcome.kind === "modelUnavailable" && (outcome.model || job.model))
        denyModel(account, outcome.model || job.model);
      if (
        outcome.kind === "modelUnavailable" &&
        job.goal &&
        ["active", "blocked"].includes(job.goal.status)
      )
        job.goalResumeAfterModelChange = true;
      job.state = "queued";
      job.lastError =
        outcome.kind === "modelUnavailable"
          ? "该账户不支持所选模型，正在自动选择其他账户"
          : "优先使用目录中列有所选模型的账户";
      this.log(`${account.label}: ${job.lastError}`, "info", job.id);
    } else if (outcome?.kind === "teamStopped") {
      job.state = "needs_attention";
      job.lastError = redact(outcome.error || "团队停止新增执行；任务、预算与报告已保留，请重新预演后继续");
      this.log(job.lastError, "info", job.id);
    } else if (outcome?.kind === "goalStopped") {
      job.state = job.goal?.status === "paused" ? "paused" : "needs_attention";
      job.lastError =
        job.goal && goalBudgetState(job.goal) === "limited"
          ? "已达到目标 Token 预算，尚未标记目标完成" :
        (
          {
            paused: "目标已暂停，保留原会话",
            blocked: "目标受阻，请检查现有结果后继续",
            budgetLimited: "已达到目标 Token 预算，尚未标记目标完成",
            usageLimited: "目标因额度限制停止，请检查账户后继续",
          } as Record<string, string>
        )[job.goal?.status || ""] || "目标已停止，请检查会话状态";
      this.log(job.lastError, "info", job.id);
    } else if (outcome?.kind === "incomplete") {
      const retries = job.completionRetries ?? 0;
      const limit = job.maxCompletionRetries ?? 3;
      if (retries < limit) {
        job.completionRetries = retries + 1;
        job.state = "queued";
        job.lastError = `未满足完成标记，将继续原会话检查（${retries + 1}/${limit}）`;
      } else {
        job.state = "needs_attention";
        job.lastError = `完成标记仍未满足，已达到 ${limit} 次自动补完上限；请检查原会话后手动继续`;
      }
      this.log(job.lastError, "warning", job.id);
    } else if (outcome?.kind === "completed" || job.completionPending) {
      undoCompletionQueue=await this.finishRecordedCompletion(job,"automatic");
    } else if (
      outcome?.kind === "recoverable" ||
      outcome?.kind === "interrupted"
    ) {
      if (job.mode === "cli" && !job.historySource?.issue) {
        job.lastError = outcome.error
          ? redact(
              outcome.error instanceof Error
                ? outcome.error.message
                : outcome.error,
            )
          : "会话意外中断，将自动继续原任务";
        scheduleRecovery(
          job,
          outcome.kind === "interrupted" ? "interrupted" : "unknown",
        );
        this.log(job.lastError, "warning", job.id);
      } else job.state = "paused";
    } else if (outcome?.kind === "error") {
      const kind = errorKind(outcome.error);
      job.lastError = redact(
        outcome.error instanceof Error
          ? outcome.error.message
          : JSON.stringify(outcome.error),
      );
      if (kind === "transient" || kind === "auth") {
        if (kind === "auth") account.status = "reauth";
        else
          account.blockedUntil =
            Date.now() + this.store.data.settings.retrySeconds * 1000;
        job.state = "queued";
        this.log(`任务保留，将重新调度：${job.lastError}`, "warning", job.id);
      } else {
        job.state = "needs_attention";
        this.log(job.lastError, "error", job.id);
      }
    } else {
      job.state = "paused";
    }
    const systemPaused=resumeSystemPause&&job.state==="paused";
    if(systemPaused)job.resumeAfterShutdown=true;
    else if(serviceExit&&!active.failedStop&&!["queued","waiting"].includes(job.state))job.resumeAfterShutdown=undefined;
    if (!active.failedStop&&!systemPaused) job.completionPending=undefined;
    job.updatedAt = Date.now();
    this.syncAgentRoot(job, {
      turnId: job.turnId,
      status:
        job.state === "completed"
          ? "completed"
          : job.state === "paused" || job.state === "cancelled"
            ? "interrupted"
            : job.state === "queued"
              ? "waiting"
              : "errored",
    });
    try {await this.store.save();}
    catch(error){
      if(hadCompletion)job.completionPending=true;
      undoCompletionQueue?.();
      throw error;
    }
    if (active.windowsBudgetAdmission) await this.windowsBudget?.finished(active.windowsBudgetAdmission, outcome?.kind ?? "unknown", !active.failedStop).catch(error => this.log(error, "warning", job.id));
    if (!active.failedStop) this.active.delete(job.id);
    this.changed();
  }
  async controlMany(ids: string[], action: "pause" | "resume") {
    if (ids.length > 100) throw Error("一次最多操作 100 个任务");
    const results = await Promise.all([...new Set(ids)].map(async (id) => {
      try {
        const job = this.store.data.jobs.find((j) => j.id === id);
        if (!job || (job.existing && job.existing.phase !== "managed")) throw Error("该任务需要单独完成接入检查");
        if (action === "resume" && !["paused", "needs_attention"].includes(job.state)) throw Error("仅能批量恢复暂停或待处理的任务");
        await this.control(id, action);
        return { id, ok: true };
      } catch (error) {
        return { id, ok: false, error: redact(error instanceof Error ? error.message : error) };
      }
    }));
    return { results };
  }
  controlObserved(id:string,action:"pause"|"resume"|"cancel",expected:string):Promise<{applied:boolean}> {
    const matches=()=>{const job=this.store.data.jobs.find(job=>job.id===id);return !!job&&taskControlSignature(job)===expected;};
    if(action!=="resume"&&(this.recoveryTasks.has(id)||this.closing&&this.resumeOnShutdown)) {
      // Preserve the existing immediate stop-intent path while ownership is
      // checked. The observed state is checked before publishing that intent.
      if(!matches())return Promise.resolve({applied:false});
      return this.control(id,action).then(()=>({applied:true}));
    }
    return this.queueControl(id,async()=>{
      if(!matches())return {applied:false};
      await this.controlOnce(id,action);return {applied:true};
    });
  }
  control(id: string, action: "pause" | "resume" | "cancel"): Promise<void> {
    if (action !== "resume" && (this.recoveryTasks.has(id)||this.closing&&this.resumeOnShutdown)) {
      const job = this.store.data.jobs.find((j) => j.id === id);
      if (job && !["completed", "cancelled"].includes(job.state)) {
        // Ownership checks can take time. Remember Stop immediately instead of
        // leaving it behind that check, where an app restart could lose it.
        if (job.stopIntent !== "cancel") job.stopIntent = action;
        job.resumeAfterShutdown=undefined;
        if(this.closing&&this.resumeOnShutdown){const active=this.active.get(id);if(active)active.reason=job.stopIntent;}
        job.controlRevision=(job.controlRevision||0)+1;
        const saved = this.store.save();
        void saved.catch(() => {}); // Observed below after the recovery control.
        this.changed();
        return this.queueControl(id, async () => {
          await saved;
          // Recovery itself may have fulfilled a queued cancellation.
          if (job.state === "cancelled" && job.stopIntent === "cancel") return;
          return this.controlOnce(id, action);
        });
      }
    }
    return this.queueControl(id, () => this.controlOnce(id, action));
  }
  model(id: string, model: string, effort: string) {
    return this.queueControl(id, async () => {
      const job = this.store.data.jobs.find((j) => j.id === id);
      if (!job) throw Error("会话不存在");
      const liveTeam = this.active.get(id);
      if (job.multiAgent && job.subagentTeam && liveTeam?.worker?.switchMainProvider && !liveTeam.reason && !liveTeam.failedStop && !job.stopIntent) {
        const selected = validateProviderSwitchTarget(providerOf(job), model, effort, await this.providerModels(providerOf(job)));
        const before = {model: job.model, effort: job.effort, bucket: job.bucket, controlRevision: job.controlRevision};
        await liveTeam.worker.switchMainProvider({home: this.store.jobHome(job.id), prepare: async () => {
          job.model = selected.model; job.effort = selected.effort;
          job.bucket = providerBucket(providerOf(job), selected.model, job.bucket); job.controlRevision = (job.controlRevision || 0) + 1;
          try { await this.store.save(); } catch (error) { Object.assign(job, before); throw error; }
        }});
        this.changed(); return {applied: true};
      }
      if (
        this.active.has(id) ||
        job.state !== "waiting" ||
        job.waitingFor !== "model"
      )
        return { applied: false };
      if (model === job.model) {
        for (const account of this.store.data.accounts) {
          if (account.modelAccess && supportsModel(account, model) === false)
            account.modelAccess.observedAt = 0;
          if (
            account.modelDenials &&
            Object.hasOwn(account.modelDenials, model)
          )
            delete account.modelDenials[model];
        }
      }
      job.model = model;
      job.bucket = providerBucket(providerOf(job), model, job.bucket);
      job.effort = effort;
      job.waitingFor = undefined;
      job.state = "queued";
      job.nextWakeAt = undefined;
      job.lastError = undefined;
      job.updatedAt = Date.now();
      await this.store.save();
      this.changed();
      void this.tick().catch((error) => this.log(error, "error", id));
      return { applied: true };
    });
  }
  serviceTier(id: string, serviceTier: "fast" | "default" | "auto") {
    return this.queueControl(id, async () => {
      const job = this.store.data.jobs.find((item) => item.id === id);
      if (!job || job.mode !== "cli") throw Error("请选择 CLI 会话");
      if (providerOf(job) !== "codex")
        throw Error("快速服务层仅适用于 Codex 会话");
      const previous = job.serviceTier;
      if (serviceTier === "auto") delete job.serviceTier;
      else job.serviceTier = serviceTier;
      job.updatedAt = Date.now();
      try {
        await this.store.save();
      } catch (error) {
        if (previous === undefined) delete job.serviceTier;
        else job.serviceTier = previous;
        throw error;
      }
      this.changed();
      return { serviceTier: job.serviceTier ?? "auto" };
    });
  }
  send(input: {
    id: string;
    text: string;
    attachments: ChatAttachment[];
    action: "send" | "queue" | "steer";
    provider?: Provider;
    model?: string;
    effort?: string;
    review?: boolean;
    planMode?: boolean;
    multiAgent?: boolean;
    subagentPolicy?: import("../shared/subagents").SubagentPolicy;
    serviceTier?: string;
  }, requestId?: string, expectedControlRevision?:number) {
    return this.queueControl(input.id, async () => {
      const job = this.store.data.jobs.find((j) => j.id === input.id);
      if (this.closing) throw new Error("Scheduler is shutting down");
      if (!job || job.mode !== "cli") throw new Error("请选择 CLI 会话");
      if (input.provider && input.provider !== providerOf(job)) throw Error("已有会话不能更换平台，请新建会话");
      const fingerprint = requestId ? createHash("sha256").update(JSON.stringify(input)).digest("hex") : undefined;
      const receipt = requestId && job.messageReceipts?.find(r => r.id === requestId);
      if (receipt) {
        // Confirming an existing acceptance must not resume or rewrite a task
        // that the operator has since paused/cancelled.
        if (receipt.fingerprint !== fingerprint) throw Error("请求标识已用于不同消息");
        return;
      }
      if(expectedControlRevision!==undefined&&(job.controlRevision||0)!==expectedControlRevision)throw Error("任务控制状态已变化，确认的追问未投递。");
      if (requestId && (input.action !== "queue" || (job.messageReceipts?.length || 0) >= 1000)) throw Error("可靠投递仅支持排队消息，每个会话最多保留 1000 个投递回执");
      if (
        this.active.has(job.id) &&
        ["completed", "cancelled", "paused"].includes(job.state)
      )
        await this.active.get(job.id)?.done;
      if (job.historySource?.issue) throw new Error(job.historySource.issue);
      if (
        job.recoveryRequired ||
        (job.existing && job.existing.phase !== "managed")
      )
        throw new Error("请先在任务管理中完成安全恢复或交接");
      if (job.archived) throw new Error("请先取消归档");
      if (
        !this.active.has(job.id) &&
        this.familyActive(job.id) &&
        input.action !== "queue"
      )
        throw Error("同组会话正在运行，请排队发送或在主会话的代理面板操作");
      const active =
        this.active.has(job.id) ||
        [
          "queued",
          "waiting",
          "rotating",
          "preparing",
          "running",
          "pausing",
        ].includes(job.state);
      const previous = !active && requestId ? structuredClone(job) : undefined;
      if (input.action === "steer") {
        const running = this.active.get(job.id);
        if (!running || !running.worker?.steer || job.state !== "running")
          throw new Error("当前没有可补充指令的运行轮次");
        await running.worker.steer(input.text, input.attachments);
      } else if (active) {
        if (input.action !== "queue")
          throw new Error("本轮仍在运行，请选择排队发送或立即补充");
        if ((job.queuedMessages?.length ?? 0) >= 100)
          throw new Error("待发送消息已达上限");
        const receipts = job.messageReceipts;
        if (requestId) job.messageReceipts = [...(receipts || []), {id:requestId,fingerprint:fingerprint!}];
        try { await this.persistQueue(job, [...(job.queuedMessages || []), {
          id: randomUUID(),
          text: input.text,
          attachments: input.attachments,
          model: input.model,
          effort: input.effort,
          review: input.review,
          planMode: input.planMode,
          multiAgent: input.multiAgent,
          subagentPolicy: input.subagentPolicy,
          serviceTier: input.serviceTier,
        }]); } catch(error) {job.messageReceipts=receipts;throw error;}
        return;
      } else {
        if (!(await fs.stat(job.cwd)).isDirectory())
          throw new Error("项目目录不存在，请先重新选择目录");
        job.pendingMessage = input.text;
        job.attachments = input.attachments;
        job.review = input.review;
        if (input.planMode !== undefined) job.planMode = input.planMode;
        if (input.multiAgent !== undefined) job.multiAgent = input.multiAgent;
        if (input.subagentPolicy !== undefined) job.subagentPolicy = input.subagentPolicy;
        if (input.serviceTier !== undefined)
          job.serviceTier = input.serviceTier;
        job.state = "queued";
        job.enqueuedAt = Date.now();
        job.lastError = undefined;
        job.nextWakeAt = undefined;
        job.completionRetries = 0;
        job.completionMarker = undefined;
        clearRecovery(job);
        job.recoveryAttempts = 0;
        job.stopIntent = undefined;
        job.submissionUncertain = false;
        if (input.model !== undefined) job.model = input.model;
        job.bucket = providerBucket(providerOf(job), job.model, job.bucket);
        if (input.effort !== undefined) job.effort = input.effort;
      }
      job.interactive = true;
      job.updatedAt = Date.now();
      if (requestId) {
        job.messageReceipts = [...(job.messageReceipts || []), {id:requestId,fingerprint:fingerprint!}];
        try { await this.store.save(); }
        catch(error) {
          if (previous) {restoreJobFields(job, previous);}
          throw error;
        }
        try {await this.chats.user(job.id,input.text,input.attachments.map(a=>a.path).join("\n"),`request:${requestId}`);}
        catch(error) {this.log(error,"warning",job.id);}
        this.changed();return;
      }
      await this.chats.user(
        job.id,
        input.text,
        input.attachments.map((a) => a.path).join("\n"),
      );
      await this.store.save();
      this.changed();
    });
  }
  /** Windows goal plans enter as one paused, durable DAG. Existing workflow.add remains unchanged. */
  addWindowsPlan(requestId: string, title: string, inputs: NewJob[], dependencies: number[][], binding: WindowsPlanAdmission): Promise<Job[]> {
    return this.queueMaintenance(async () => {
      this.maintaining = true;
      const created: Job[] = [];
      let published = false, durable = false;
      try {
        await this.tickInFlight;
        if (this.closing) throw Error("客户端正在关闭");
        const metadata = windowsPlanAdmissionSchema.parse(binding);
        validateWindowsPlanGraph(dependencies, inputs.length);
        if (!title.trim() || title.length > 160 || metadata.stepIds.length !== inputs.length || metadata.gates.length !== inputs.length) throw Error("目标计划的阶段身份不完整");
        const normalized = inputs.map(input => normalizeProviderJob(newJobInputSchema.parse(input)));
        if (normalized.some(input => input.mode !== "cli" || input.attachments?.length || input.sandbox === "dangerFullAccess" || !path.isAbsolute(input.cwd))) throw Error("目标计划仅支持本机 CLI 目录及只读或项目写入权限");
        if (normalized.some(input => input.cwd !== normalized[0].cwd)) throw Error("同一目标计划必须使用同一个项目目录");
        const fingerprint = createHash("sha256").update(JSON.stringify({ title, inputs: normalized, dependencies, binding: metadata })).digest("hex");
        const previous = this.store.data.jobs.filter(job => job.windowsPlan?.requestId === requestId);
        if (previous.length) {
          const ordered = this.windowsPlanJobs(requestId);
          if (ordered.length !== inputs.length || ordered.some((job, index) => job.windowsPlan!.fingerprint !== fingerprint || job.windowsPlan!.stepId !== metadata.stepIds[index] || job.windowsPlan!.gate !== metadata.gates[index] || job.windowsPlan!.runId !== metadata.runId || job.windowsPlan!.workItemId !== metadata.workItemId || JSON.stringify(job.windowsPlan!.dependencies) !== JSON.stringify(dependencies[index]))) throw Error("同一运行请求的冻结输入或依赖图已变化");
          if (this.windowsAdmissions.has(requestId)) { await this.store.save(); this.windowsAdmissions.delete(requestId); }
          return structuredClone(ordered);
        }
        if (this.store.data.jobs.some(job => job.workflow?.id === requestId)) throw Error("该请求已经属于另一个工作流");
        for (const input of normalized) {
          const root = await fs.realpath(input.cwd);
          if (!(await fs.stat(root)).isDirectory() || root !== input.cwd) throw Error("项目目录已移动或发生重定向，请重新核对项目");
        }
        const now = Date.now(), ids = normalized.map(() => randomUUID());
        for (const [index, input] of normalized.entries()) {
          const { deliveryChecks, ...jobInput } = input;
          const windowsPlan = windowsPlanBindingSchema.parse({ version: 1, requestId, fingerprint, index, total: normalized.length, stepId: metadata.stepIds[index], workItemId: metadata.workItemId, runId: metadata.runId, dependencies: dependencies[index], gate: metadata.gates[index], limit: metadata.limit });
          created.push({ ...jobInput, id: ids[index], state: "paused", stopIntent: "pause", interactive: true, pendingMessage: input.prompt,
            ...(deliveryChecks?.length ? { delivery: { revision: 1, checks: deliveryChecks, reports: [] } } : {}),
            priority: metadata.priority, windowsPlan, dependsOn: dependencies[index].map(parent => ids[parent]), projectCwd: input.cwd,
            workflow: { id: requestId, title, step: index + 1, total: normalized.length, fingerprint },
            rotations: 0, createdAt: now, updatedAt: now, enqueuedAt: now });
        }
        for (const job of created) await this.chats.user(job.id, job.prompt);
        this.windowsAdmissions.add(requestId);
        this.store.data.jobs.push(...created); published = true;
        try { await this.store.save(); durable = true; }
        catch (error) {
          // A rename can succeed even if its acknowledgement was lost. Preserve
          // that single batch; never retry with a new set of job identities.
          try {
            const saved = JSON.parse(await fs.readFile(path.join(this.store.root, "state.json"), "utf8"));
            const rows = Array.isArray(saved.jobs) ? saved.jobs.filter((job: Job) => job.windowsPlan?.requestId === requestId) : [];
            durable = rows.length === created.length && created.every(job => rows.some((row: Job) => row.id === job.id && row.windowsPlan?.fingerprint === fingerprint));
            if (!durable) { this.store.data.jobs = this.store.data.jobs.filter(job => !created.includes(job)); published = false; this.windowsAdmissions.delete(requestId); }
          } catch (readError) {
            if ((readError as NodeJS.ErrnoException).code === "ENOENT") { this.store.data.jobs = this.store.data.jobs.filter(job => !created.includes(job)); published = false; this.windowsAdmissions.delete(requestId); }
            // Inaccessible storage is ambiguous. Retain the same paused IDs in
            // memory, held by windowsAdmissions until a successful retry save.
          }
          if (!durable) throw error;
        }
        this.windowsAdmissions.delete(requestId); this.changed(); return structuredClone(created);
      } catch (error) {
        if (!published && !durable) for (const job of created) await fs.rm(this.chats.file(job.id), { force: true }).catch(() => {});
        throw error;
      } finally { this.maintaining = false; }
    });
  }
  private windowsPlanJobs(requestId: string): Job[] {
    const jobs = this.store.data.jobs.filter(job => job.windowsPlan?.requestId === requestId).sort((a, b) => a.windowsPlan!.index - b.windowsPlan!.index);
    if (!jobs.length) throw Error("目标计划任务尚未关联");
    for (const [index, job] of jobs.entries()) {
      const plan = windowsPlanBindingSchema.parse(job.windowsPlan);
      if (plan.index !== index || plan.total !== jobs.length || plan.fingerprint !== jobs[0].windowsPlan!.fingerprint || plan.runId !== jobs[0].windowsPlan!.runId || plan.workItemId !== jobs[0].windowsPlan!.workItemId || JSON.stringify(job.dependsOn || []) !== JSON.stringify(plan.dependencies.map(parent => jobs[parent]?.id))) throw Error("目标计划任务或冻结依赖已变化");
    }
    validateWindowsPlanGraph(jobs.map(job => job.windowsPlan!.dependencies), jobs.length);
    return jobs;
  }
  /** All generic control paths also consult the persisted gate below. */
  releaseWindowsPlan(requestId: string, operationId: string, observed?: WindowsObservedControl) {
    return this.queueMaintenance(async () => {
      this.maintaining = true;
      try {
        await this.tickInFlight;
        const jobs = this.windowsPlanJobs(requestId);
        if (this.closing || this.windowsAdmissions.has(requestId)) throw Error("目标任务尚未完成可靠保存");
        const receipts = jobs.map(job => job.windowsPlan!.controlReceipts?.find(receipt => receipt.requestId === operationId));
        if (receipts.some(Boolean)) {
          if (!receipts.every(receipt => receipt?.action === "start")) throw Error("运行控制请求身份冲突");
          return structuredClone(jobs);
        }
        if (observed && (observed.length !== jobs.length || jobs.some(job => observed.find(entry => entry.jobId === job.id)?.revision !== (job.controlRevision || 0)))) throw Error("任务控制已变化，旧的开始请求未执行；请重新确认当前目标");
        if (jobs.some(job => this.familyActive(job.id) || job.recoveryRequired || job.completionPending || job.state === "cancelled")) throw Error("请先完成目标任务的停止或恢复检查");
        const before = jobs.map(job => structuredClone(job)), now = Date.now();
        try {
          for (const job of jobs) {
            const plan = job.windowsPlan!;
            plan.controlReceipts = [...(plan.controlReceipts || []), { requestId: operationId, action: "start", at: now }];
            plan.released = { requestId: operationId, at: now }; windowsPlanBindingSchema.parse(plan);
            if (job.state === "completed") continue;
            job.controlRevision = (job.controlRevision || 0) + 1; job.resumeAfterShutdown = undefined;
            if (plan.gate === "approval-before-start" && !plan.approved) { job.state = "paused"; job.stopIntent = "pause"; continue; }
            job.state = "queued"; job.stopIntent = undefined; job.enqueuedAt = now; job.updatedAt = now;
            job.lastError = undefined; job.nextWakeAt = undefined; clearRecovery(job);
          }
          await this.store.save();
        } catch (error) {
          jobs.forEach((job, index) => { restoreJobFields(job, before[index]); });
          throw error;
        }
        this.changed(); return structuredClone(jobs);
      } finally { this.maintaining = false; }
    });
  }
  async pauseWindowsPlan(requestId: string, operationId: string, observed?: WindowsObservedControl) {
    const ids = await this.queueMaintenance(async () => {
      this.maintaining = true;
      try {
        await this.tickInFlight;
        const jobs = this.windowsPlanJobs(requestId), before = jobs.map(job => structuredClone(job)), now = Date.now();
        if (this.closing) throw Error("客户端正在关闭");
        const receipts = jobs.map(job => job.windowsPlan!.controlReceipts?.find(receipt => receipt.requestId === operationId));
        if (receipts.some(Boolean)) {
          if (!receipts.every(receipt => receipt?.action === "pause")) throw Error("运行控制请求身份冲突");
          // A delayed retry must not undo a newer explicit start. If this pause
          // remains the latest command, retry only its unfinished safe stops.
          if (jobs.some(job => job.windowsPlan!.controlReceipts?.at(-1)?.requestId !== operationId)) return [];
        }
        if (!receipts.some(Boolean) && observed && (observed.length !== jobs.length || jobs.some(job => observed.find(entry => entry.jobId === job.id)?.revision !== (job.controlRevision || 0)))) throw Error("任务控制已变化，旧的暂停请求未执行；请重新确认当前目标");
        try {
          for (const job of jobs) {
            const plan = job.windowsPlan!, existing = plan.controlReceipts?.find(receipt => receipt.requestId === operationId);
            if (existing && existing.action !== "pause") throw Error("运行控制请求身份冲突");
            if (!existing) plan.controlReceipts = [...(plan.controlReceipts || []), { requestId: operationId, action: "pause", at: now }];
            delete plan.released; windowsPlanBindingSchema.parse(plan);
            if (!["completed", "cancelled"].includes(job.state)) { job.stopIntent = "pause"; job.resumeAfterShutdown = undefined; }
          }
          await this.store.save();
        } catch (error) {
          jobs.forEach((job, index) => { restoreJobFields(job, before[index]); }); throw error;
        }
        this.changed(); return jobs.filter(job => !["completed", "cancelled"].includes(job.state)).map(job => job.id);
      } finally { this.maintaining = false; }
    });
    // Outside maintenance: ordinary stop controls must be able to join their
    // own queue and perform the existing process-ownership recovery protocol.
    return this.controlMany(ids, "pause");
  }
  approveWindowsPlanStep(requestId: string, stepId: string, operationId: string, observedControlRevision?: number) {
    return this.queueMaintenance(async () => {
      this.maintaining = true;
      try {
        await this.tickInFlight;
        const jobs = this.windowsPlanJobs(requestId), job = jobs.find(job => job.windowsPlan!.stepId === stepId);
        if (!job || job.windowsPlan!.gate !== "approval-before-start") throw Error("该阶段不需要人工放行");
        if (job.windowsPlan!.approved) {
          if (job.windowsPlan!.approved.requestId !== operationId) throw Error("该阶段已经通过另一次批准");
          return structuredClone(job);
        }
        if (observedControlRevision !== undefined && (job.controlRevision || 0) !== observedControlRevision) throw Error("阶段控制已变化，旧的批准请求未执行；请重新确认此阶段");
        if (this.closing || this.windowsAdmissions.has(requestId) || this.familyActive(job.id) || job.recoveryRequired || !["paused", "queued", "waiting"].includes(job.state) || dependencyBlockers(job, this.store.data.jobs).length) throw Error("请先完成前置阶段与交付校验，再批准此阶段");
        const before = structuredClone(job);
        try {
          job.windowsPlan!.approved = { requestId: operationId, at: Date.now() }; windowsPlanBindingSchema.parse(job.windowsPlan);
          job.controlRevision = (job.controlRevision || 0) + 1;
          if (job.windowsPlan!.released) { job.state = "queued"; job.stopIntent = undefined; job.enqueuedAt = Date.now(); }
          job.updatedAt = Date.now(); await this.store.save();
        } catch (error) { restoreJobFields(job, before); throw error; }
        this.changed(); return structuredClone(job);
      } finally { this.maintaining = false; }
    });
  }
  reviewWindowsPlan<T>(requestId: string, commit: (jobs: Job[]) => Promise<T>): Promise<T> {
    return this.queueMaintenance(async () => {
      this.maintaining = true;
      try {
        await this.tickInFlight;
        const jobs = this.windowsPlanJobs(requestId);
        if (this.closing || this.windowsAdmissions.has(requestId) || jobs.some(job => this.familyActive(job.id) || job.recoveryRequired || job.completionPending)) throw Error("请先停止目标任务并完成恢复检查，再审阅交付");
        return await commit(structuredClone(jobs));
      } finally { this.maintaining = false; }
    });
  }
  addWorkflow(requestId: string, title: string, inputs: NewJob[], source?: {id:string;step:number}) {
    inputs = inputs.map(input => normalizeProviderJob(input));
    return this.queueMaintenance(async () => {
      this.maintaining = true;
      const created: Job[] = [];
      try {
        await this.tickInFlight;
        if (this.closing || inputs.length < (source ? 1 : 2) || inputs.length > 12 || inputs.some(i => i.mode !== "cli" || i.attachments?.length)) throw Error("工作流需要 2 至 12 个 CLI 阶段，附件请在创建后添加");
        const fingerprint = createHash("sha256").update(JSON.stringify({title,inputs,...(source?{source}:{})})).digest("hex");
        const existing = this.store.data.jobs.filter(j => j.workflow?.id === requestId);
        if (existing.length) {
          if (existing.some(j => j.workflow?.fingerprint !== fingerprint) || existing.length !== inputs.length) throw Error("该创建请求已被处理，请检查现有工作流");
          return existing.sort((a,b) => a.workflow!.step - b.workflow!.step);
        }
        for (const input of inputs) {
          if (!(await fs.stat(input.cwd)).isDirectory()) throw Error("工作目录不存在");
          const {deliveryChecks,...jobInput}=input,checks=deliveryChecksSchema.parse(deliveryChecks||[]);
          const now = Date.now();
          created.push({ ...jobInput, ...(checks.length?{delivery:{revision:1,checks,reports:[]}}:{}),interactive: true, pendingMessage: input.prompt, id: randomUUID(), state: source ? "paused" : "queued", ...(source?{stopIntent:"pause" as const}:{}), rotations: 0, createdAt: now, updatedAt: now, enqueuedAt: now,
            workflow: {id: requestId, title, step: created.length + 1, total: inputs.length, fingerprint,...(source?{source:{id:source.id,step:source.step+created.length}}:{})},
            dependsOn: created.length ? [created.at(-1)!.id] : [] });
        }
        // Prepare journals before publishing any executable task. Failed batches
        // leave no admitted tasks and never begin a worker.
        for (const job of created) await this.chats.user(job.id, job.prompt);
        this.store.data.jobs.push(...created);
        try { await this.store.save(); }
        catch (error) { this.store.data.jobs = this.store.data.jobs.filter(j => !created.includes(j)); throw error; }
        this.changed();
        return created;
      } catch (error) {
        for (const job of created) await fs.rm(this.chats.file(job.id), {force: true}).catch(() => {});
        throw error;
      } finally { this.maintaining = false; }
    });
  }
  addCheckpointTask(value:{restore:import("../shared/checkpoints").CheckpointRestore;manifest:import("../shared/checkpoints").CheckpointManifest;title:string;prompt:string}) {
    return this.queueMaintenance(async()=>{
      this.maintaining=true;
      try{
        await this.tickInFlight;if(this.closing)throw Error("客户端正在关闭");
        const existing=this.store.data.jobs.find(job=>job.checkpoint?.restoreId===value.restore.id);
        if(existing){if(existing.checkpoint!.manifestSha256!==value.restore.manifestSha256||existing.cwd!==value.restore.target)throw Error("恢复目标已经关联其他任务");return existing;}
        if(value.restore.status!=="ready"||!(await fs.stat(value.restore.target)).isDirectory())throw Error("请先核对恢复目标");
        const source=value.manifest.context?this.store.data.jobs.find(job=>job.id===value.manifest.context!.jobId):undefined,now=Date.now();
        const job:Job={id:randomUUID(),title:value.title,prompt:value.prompt,cwd:value.restore.target,mode:"cli",interactive:true,pendingMessage:value.prompt,
          ...(source?.provider?{provider:source.provider}:{}),model:source?.model||"",effort:source?.effort??"medium",bucket:source?.bucket||"codex",approvalPolicy:source?.approvalPolicy||"on-request",sandbox:source?.sandbox||"workspaceWrite",
          review:source?.review,planMode:source?.planMode,multiAgent:source?.multiAgent,serviceTier:source?.serviceTier,
          state:"paused",stopIntent:"pause",rotations:0,createdAt:now,updatedAt:now,
          checkpoint:{id:value.manifest.id,restoreId:value.restore.id,manifestSha256:value.restore.manifestSha256,sourceJobId:value.manifest.context?.jobId,sourceCwd:value.manifest.source,branch:value.restore.branch,mode:value.restore.mode},
          ...(value.manifest.context?.delivery?.checks.length?{delivery:{revision:1,checks:structuredClone(value.manifest.context.delivery.checks),reports:[]}}:{})};
        await this.chats.user(job.id,job.prompt);this.store.data.jobs.push(job);
        try{await this.store.save();}catch(error){this.store.data.jobs=this.store.data.jobs.filter(item=>item!==job);await fs.rm(this.chats.file(job.id),{force:true}).catch(()=>{});throw error;}
        this.changed();return job;
      }finally{this.maintaining=false;}
    });
  }
  addHandoffTask(value:import("../shared/handoff").HandoffTaskAdmission) {
    return this.queueMaintenance(async()=>{
      this.maintaining=true;
      try{
        await this.tickInFlight;if(this.closing)throw Error("客户端正在关闭");
        const existing=this.store.data.jobs.find(job=>job.handoff?.id===value.entry.id&&job.handoff.workspaceId===value.workspace.id);
        if(existing){if(existing.handoff!.commit!==value.workspace.commit)throw Error("该交接候选已关联其他任务内容");return existing;}
        if(value.workspace.state!=="reviewable"||value.review.entryId!==value.entry.id||value.review.workspaceId!==value.workspace.id||value.review.commit!==value.workspace.commit||!["passed","unconfigured"].includes(value.review.status))throw Error("请先完成当前候选的采用验收");
        await value.validate();if(this.closing)throw Error("客户端正在关闭");
        const expected=await fs.realpath(path.join(value.workspace.target,...value.entry.projectRelative.split("/").filter(Boolean))),cwd=await fs.realpath(value.cwd),relative=path.relative(await fs.realpath(value.workspace.target),cwd);
        if(cwd!==expected||relative===".."||relative.startsWith(".."+path.sep)||path.isAbsolute(relative)||!(await fs.stat(cwd)).isDirectory())throw Error("续接任务目录与候选不一致");
        const source=this.store.data.jobs.find(job=>job.id===value.entry.taskJobId),now=Date.now();
        const job:Job={id:randomUUID(),title:value.title,prompt:value.prompt,cwd,mode:"cli",interactive:true,pendingMessage:value.prompt,
          ...(source?.provider?{provider:source.provider}:{}),model:source?.model||"",effort:source?.effort??"medium",bucket:source?.bucket||"codex",approvalPolicy:source?.approvalPolicy||"on-request",sandbox:source?.sandbox||"workspaceWrite",
          review:source?.review,planMode:source?.planMode,multiAgent:source?.multiAgent,serviceTier:source?.serviceTier,
          state:"paused",stopIntent:"pause",rotations:0,createdAt:now,updatedAt:now,
          handoff:{id:value.entry.id,workspaceId:value.workspace.id,reviewId:value.review.id,admissionId:value.admissionId,proofId:value.proof.id,proofSha256:value.proof.sha256,criteriaRevision:value.entry.criteria.revision,commit:value.workspace.commit,sourceJobId:value.entry.taskJobId,checkpointId:value.entry.checkpointId,manifestSha256:value.entry.manifestSha256},
          ...(value.entry.criteria.checks.length?{delivery:{revision:1,checks:structuredClone(value.entry.criteria.checks),reports:[]}}:{})};
        await this.chats.user(job.id,job.prompt);this.store.data.jobs.push(job);
        try{await this.store.save();}catch(error){this.store.data.jobs=this.store.data.jobs.filter(item=>item!==job);await fs.rm(this.chats.file(job.id),{force:true}).catch(()=>{});throw error;}
        this.changed();return job;
      }finally{this.maintaining=false;}
    });
  }
  configure(settings: import("../shared/types").Settings) {
    return this.queueMaintenance(async () => {
      this.maintaining = true;
      try {
        await this.tickInFlight;
        if (this.closing || this.active.size || this.store.data.jobs.some(j => j.recoveryRequired || ["preparing","running","pausing","rotating"].includes(j.state)))
          throw Error("Pause tasks and finish process recovery before changing runtime settings");
        const previous = this.store.data.settings;
        this.store.data.settings = structuredClone(settings);
        try { await this.store.save(); } catch (error) { this.store.data.settings = previous; throw error; }
        this.changed();
        return this.store.data.settings;
      } finally { this.maintaining = false; }
    });
  }
  projectLimit(cwd: string, limit: number | null) {
    return this.queueMaintenance(async () => {
      this.maintaining = true;
      try {
        await this.tickInFlight;
        if (this.closing || limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 8)) throw Error("项目并发上限必须为 1 至 8");
        const key = projectKey(cwd, process.platform);
        const previous = this.store.data.projectLimits;
        const next = (previous || []).filter(p => projectKey(p.cwd, process.platform) !== key);
        if (limit !== null) {
          if (!this.store.data.jobs.some(j => projectKey(j.projectCwd || j.cwd, process.platform) === key)) throw Error("项目不存在");
          if (next.length >= 100) throw Error("最多为 100 个项目设置并发上限");
          next.push({cwd,limit});
        }
        this.store.data.projectLimits = next;
        try { await this.store.save(); } catch(error) { this.store.data.projectLimits = previous; throw error; }
        this.changed();
      } finally { this.maintaining = false; }
    });
  }
  dispatch(paused: boolean, cwd?: string) {
    return this.queueMaintenance(async () => {
      this.maintaining = true;
      try {
        await this.tickInFlight;
        if (this.closing) throw Error("客户端正在关闭");
        const previous = this.store.data.dispatch;
        const next = structuredClone(previous || { paused: false, projects: [], updatedAt: 0 });
        if (cwd !== undefined) {
          const key = projectKey(cwd, process.platform);
          next.projects = next.projects.filter(p => projectKey(p, process.platform) !== key);
          if (paused) {
            if (!this.store.data.jobs.some(j => projectKey(j.projectCwd || j.cwd, process.platform) === key)) throw Error("项目不存在");
            if (next.projects.length >= 100) throw Error("最多暂停 100 个项目的调度");
            next.projects.push(cwd);
          }
        } else next.paused = paused;
        next.updatedAt = Date.now();
        this.store.data.dispatch = next;
        try { await this.store.save(); } catch (error) { this.store.data.dispatch = previous; throw error; }
        this.changed();
        return next;
      } finally { this.maintaining = false; }
    });
  }
  dependencies(id: string, ids: string[]) {
    return this.queueMaintenance(async () => {
      this.maintaining = true;
      try {
        await this.tickInFlight;
        const job = this.store.data.jobs.find(j => j.id === id);
        if (!job || this.closing || this.familyActive(id) || job.recoveryRequired || job.existing && job.existing.phase !== "managed" || !["queued", "waiting", "paused"].includes(job.state)) throw Error("只能调整尚未运行或已暂停任务的依赖");
        if (job.windowsPlan) throw Error("此阶段的依赖图已冻结，请修改下一轮目标计划");
        validateDependencies(this.store.data.jobs, id, ids);
        const previous = job.dependsOn;
        job.dependsOn = [...ids];
        try { await this.store.save(); } catch (error) { job.dependsOn = previous; throw error; }
        this.changed();
      } finally { this.maintaining = false; }
    });
  }
  metadata(id:string, patch:Partial<Pick<Job,"title"|"pinned"|"archived">>) {
    return this.queueControl(id,async()=>{
      const job=this.store.data.jobs.find(j=>j.id===id);
      if(!job || this.closing)throw Error("Task is unavailable");
      if(patch.archived && (this.familyActive(id)||job.recoveryRequired||job.autoRecovery||!["paused","completed","cancelled","needs_attention"].includes(job.state)))throw Error("Pause the task before archiving");
      const previous={title:job.title,pinned:job.pinned,archived:job.archived,archiveRevision:job.archiveRevision};
      Object.assign(job,patch);
      if(patch.archived !== undefined)job.archiveRevision=(job.archiveRevision||0)+1;
      try{await this.store.save();}catch(error){Object.assign(job,previous);throw error;}
      this.changed();
    });
  }
  archiveMany(input:BulkArchiveInput):Promise<BulkArchiveResult> {
    const {entries,archived}=bulkArchiveSchema.parse(input);
    return this.queueMaintenance(async()=>{
      this.maintaining=true;
      try {
        await this.tickInFlight;
        const accepted:{job:Job; archived:Job["archived"]; revision:Job["archiveRevision"]}[]=[];
        const unique=[...new Map(entries.map(entry=>[entry.id,entry])).values()];
        const results:ArchiveResult[]=unique.map(entry=>{
          const job=this.store.data.jobs.find(item=>item.id===entry.id);
          const code=this.closing?"closing":!job?"missing":(job.archiveRevision||0)!==entry.expectedArchiveRevision?"stale":archiveEligibility(job,archived)||(archived&&this.familyActive(job.id)?"active":undefined);
          if(code)return {id:entry.id,ok:false,code,error:archiveErrors[code]};
          accepted.push({job:job!,archived:job!.archived,revision:job!.archiveRevision});
          return {id:entry.id,ok:true,revision:(job!.archiveRevision||0)+1};
        });
        if(!accepted.length)return {archived,results};
        for(const item of accepted){item.job.archived=archived;item.job.archiveRevision=(item.job.archiveRevision||0)+1;}
        try { await this.store.save(); }
        catch {
          for(const item of accepted){
            if(item.archived===undefined)delete item.job.archived;else item.job.archived=item.archived;
            if(item.revision===undefined)delete item.job.archiveRevision;else item.job.archiveRevision=item.revision;
          }
          for(const item of results)if(item.ok){item.ok=false;delete item.revision;item.code="save_failed";item.error=archiveErrors.save_failed;}
        }
        this.changed();return {archived,results};
      } finally {this.maintaining=false;}
    });
  }
  priorityMany(input: BulkPriorityInput): Promise<BulkPriorityResult> {
    const { ids, priority } = bulkPrioritySchema.parse(input);
    return this.queueMaintenance(async () => {
      this.maintaining = true;
      try {
        await this.tickInFlight;
        const accepted: { job: Job; previous: Job["priority"] }[] = [];
        const results: PriorityResult[] = [...new Set(ids)].map(id => {
          const job = this.store.data.jobs.find(item => item.id === id);
          const code = this.closing ? "closing" : priorityRejection(job);
          if (code) return { id, ok: false, code, error: priorityErrors[code] };
          accepted.push({ job: job!, previous: job!.priority });
          return { id, ok: true };
        });
        if (!accepted.length) return { priority, results };
        for (const { job } of accepted) job.priority = priority;
        try {
          // One save for the accepted subset. No success is returned until the
          // complete priority update is durable; controls queue behind it.
          await this.store.save();
        } catch {
          for (const { job, previous } of accepted) {
            if (previous === undefined) delete job.priority;
            else job.priority = previous;
          }
          for (const result of results) if (result.ok) {
            result.ok = false;
            result.code = "save_failed";
            result.error = priorityErrors.save_failed;
          }
          this.changed();
          return { priority, results };
        }
        this.changed();
        return { priority, results };
      } finally { this.maintaining = false; }
    });
  }
  priority(id: string, priority: NonNullable<Job["priority"]>) {
    return this.queueControl(id, async () => {
      const job = this.store.data.jobs.find((j) => j.id === id);
      if (!job || this.closing) throw Error("会话不可用");
      const previous = job.priority;
      job.priority = priority;
      try { await this.store.save(); }
      catch (error) { job.priority = previous; throw error; }
      this.changed();
    });
  }
  editQueue(input: { id: string; messageId: string; revision: number; action: "edit" | "remove" | "up" | "down"; text?: string }) {
    return this.queueControl(input.id, async () => {
      const job = this.store.data.jobs.find((j) => j.id === input.id);
      if (!job || this.closing) throw Error("会话不可用");
      if ((job.queueRevision || 0) !== input.revision) throw Error("队列已变化，请查看最新队列后重试");
      const previous = job.queuedMessages || [];
      const index = previous.findIndex((m) => m.id === input.messageId);
      if (index < 0) throw Error("该消息已发送或移除");
      const next = previous.map((m) => ({ ...m }));
      if (input.action === "remove") next.splice(index, 1);
      else if (input.action === "edit") {
        if (!input.text?.trim() || input.text.length > 100000) throw Error("消息不能为空或过长");
        next[index].text = input.text.trim();
      } else {
        const target = index + (input.action === "up" ? -1 : 1);
        if (target < 0 || target >= next.length) return;
        [next[index], next[target]] = [next[target], next[index]];
      }
      await this.persistQueue(job, next);
    });
  }
  private async persistQueue(job: Job, next: NonNullable<Job["queuedMessages"]>) {
    const previous = job.queuedMessages, revision = job.queueRevision;
    const interactive = job.interactive, updatedAt = job.updatedAt;
    job.interactive = true;
    job.updatedAt = Date.now();
    job.queuedMessages = next;
    job.queueRevision = (revision || 0) + 1;
    const write = this.store.save().catch((error) => {
      job.queuedMessages = previous;
      job.queueRevision = revision;
      job.interactive = interactive;
      job.updatedAt = updatedAt;
      throw error;
    });
    this.queueWrites.set(job.id, write);
    try { await write; }
    finally { this.queueWrites.delete(job.id); this.changed(); }
  }

  operation(id: string, method: string, params: Record<string, unknown>) {
    if (!capabilities.some((c) => c.method === method))
      return Promise.reject(new Error("此操作须通过会话或账户界面执行"));
    if (
      ["thread/goal/get", "thread/goal/set", "thread/goal/clear"].includes(
        method,
      )
    )
      return this.goal(
        id,
        method as "thread/goal/get" | "thread/goal/set" | "thread/goal/clear",
        params,
      );
    return this.queueMaintenance(async () => {
      await this.tickInFlight;
      if (this.closing || this.familyActive(id) || this.maintaining)
        throw new Error("请等待当前任务结束或暂停后再执行 CLI 操作");
      const job = this.store.data.jobs.find((j) => j.id === id);
      if (
        !job ||
        job.mode !== "cli" ||
        !job.threadId ||
        job.recoveryRequired ||
        job.historySource?.issue ||
        (job.existing && job.existing.phase !== "managed")
      )
        throw new Error("当前会话尚不可操作，请先发送一条消息或完成安全恢复");
      this.maintaining = true;
      let rpc: Rpc | undefined;
      try {
        const account = this.selectAccount(job)?.account;
        if (!account) throw new Error("暂无可用账户");
        const prepared = await this.inspectForWorker(account, false);
        rpc = await Rpc.open(
          this.store.data.settings.cliPath,
          this.store.jobHome(id),
        );
        rpc.on("request", (m) =>
          rpc?.reject(m.id, "请在对话中执行需要交互审批的操作"),
        );
        await loginCodexWorker(rpc, workerAuthFor(account, prepared.auth));
        await ensureWindowsSandbox(rpc, job.cwd, job.sandbox);
        const resumed = await prepareThread(
          rpc,
          job.threadId,
          {
            cwd: job.cwd,
            ...(job.preserveNativePermissions
              ? {}
              : {
                  approvalPolicy: job.approvalPolicy,
                  sandbox: {
                    workspaceWrite: "workspace-write",
                    readOnly: "read-only",
                    dangerFullAccess: "danger-full-access",
                  }[job.sandbox],
                }),
            // Loading a thread for inspection must never dispatch its active
            // Goal. The override is local to this maintenance process.
            config: { "features.goals": false },
          },
          job.importedRollout,
        );
        const args = {
          ...params,
          threadId: job.threadId,
          ...(method === "command/exec" || method === "gitDiffToRemote"
            ? { cwd: job.cwd }
            : {}),
        };
        // Commands use the same sandbox as the conversation; no arbitrary policy override.
        if (method === "command/exec") {
          if (
            job.preserveNativePermissions &&
            ![
              "readOnly",
              "workspaceWrite",
              "dangerFullAccess",
              "externalSandbox",
            ].includes(resumed.sandbox?.type)
          )
            throw Error("无法核实子代理原生权限，未执行命令");
          delete (args as any).disableTimeout;
          Object.assign(args, {
            sandboxPolicy: job.preserveNativePermissions
              ? resumed.sandbox
              : job.sandbox === "dangerFullAccess"
                ? { type: "dangerFullAccess" }
                : job.sandbox === "readOnly"
                  ? { type: "readOnly", networkAccess: false }
                  : {
                      type: "workspaceWrite",
                      writableRoots: [job.cwd],
                      networkAccess: false,
                      excludeTmpdirEnvVar: false,
                      excludeSlashTmp: false,
                    },
            timeoutMs: Math.min(Number(params.timeoutMs) || 10000, 60000),
            tty: false,
            streamStdin: false,
            streamStdoutStderr: false,
          });
        }
        if (method === "thread/compact/start") {
          const done = new Promise<void>((resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error("压缩等待超时，请检查会话后重试")),
              60000,
            );
            rpc!.once("turn/completed", () => {
              clearTimeout(timer);
              resolve();
            });
            rpc!.once("disconnected", () => {
              clearTimeout(timer);
              reject(new Error("压缩连接断开"));
            });
          });
          // Attach rejection before awaiting the RPC to avoid an unhandled timer.
          const result = await Promise.all([rpc.call(method, args), done]);
          return result[0];
        }
        return JSON.parse(redact(JSON.stringify(await rpc.call(method, args))));
      } finally {
        try {
          await rpc?.close();
        } finally {
          this.maintaining = false;
          this.changed();
        }
      }
    });
  }
  private localHistory<T>(
    id: string,
    run: (rpc: Rpc, job: Job) => Promise<T>,
    resume = true,
    commit?: (result: T, job: Job) => Promise<void>,
  ) {
    return this.queueMaintenance(async () => {
      await this.tickInFlight;
      if (this.closing || this.familyActive(id) || this.maintaining)
        throw new Error("请等待当前任务结束或暂停后再查看会话历史");
      const job = this.store.data.jobs.find((job) => job.id === id);
      if (job && providerOf(job) === "gemini") throw Error("Gemini CLI 尚未提供此 Codex 原生历史操作；对话记录可直接在聊天中查看");
      if (
        !job?.threadId ||
        job.mode !== "cli" ||
        !(
          ["completed", "paused", "cancelled", "needs_attention"].includes(
            job.state,
          ) ||
          (!resume &&
            job.goalStartRequested &&
            ["queued", "waiting"].includes(job.state))
        ) ||
        job.recoveryRequired ||
        job.historySource?.issue ||
        (job.existing && job.existing.phase !== "managed")
      )
        throw new Error("当前会话尚不可操作，请先发送一条消息或完成安全恢复");
      this.maintaining = true;
      let rpc: Rpc | undefined;
      const close = async () => {
        const owned = rpc;
        rpc = undefined;
        try {
          await owned?.close();
        } catch (error) {
          if (error instanceof ProcessSafetyError) {
            job.recoveryRequired = true;
            job.state = "needs_attention";
            job.lastError = redact(error);
            await this.store.save();
          }
          throw error;
        }
      };
      try {
        // Metadata, paging, and forks are local operations: never log in or start a turn.
        rpc = await Rpc.open(
          this.store.data.settings.cliPath,
          this.store.jobHome(id),
        );
        rpc.on("request", (request) =>
          rpc?.reject(request.id, "历史操作不执行交互式工具"),
        );
        if (resume)
          await prepareThread(
            rpc,
            job.threadId,
            {
              cwd: job.cwd,
              excludeTurns: true,
              config: { "features.goals": false },
            },
            job.importedRollout,
          );
        const result = await run(rpc, job);
        await close();
        await commit?.(result, job);
        return result;
      } finally {
        try {
          await close();
        } finally {
          this.maintaining = false;
          this.changed();
        }
      }
    });
  }
  goal(
    id: string,
    method: "thread/goal/get" | "thread/goal/set" | "thread/goal/clear",
    params: Record<string, unknown> = {},
    intent?: "create" | "start" | "createAndStart" | "edit",
  ) {
    const target = this.store.data.jobs.find(job => job.id === id);
    const isGemini = target ? providerOf(target) === "gemini" : false;
    const run = async (
      rpc: {
        call(method: string, params: Record<string, unknown>): Promise<any>;
      },
      job: Job,
    ) => {
      const activate = intent === "start" || intent === "createAndStart";
      const live = this.active.has(job.id);
      let mutation = params;
      if (intent) {
        if (job.recoveryRequired || (live && job.state !== "running"))
          throw new Error("会话正在恢复或停止，请稍后再操作目标");
        if (
          !live &&
          !["completed", "paused", "cancelled", "needs_attention"].includes(
            job.state,
          )
        )
          throw new Error("请等待当前会话结束或暂停后再开始目标");
        if (
          activate &&
          !live &&
          job.submissionUncertain
        )
          throw new Error("消息提交结果尚未确认，请先继续会话核验，再开始目标");
        const current = (
          await rpc.call("thread/goal/get", { threadId: job.threadId })
        ).goal as ThreadGoal | null;
        if (["create", "createAndStart"].includes(intent) && current)
          throw new Error("会话已有目标，请先编辑或清除原目标");
        if (["start", "edit"].includes(intent) && !current)
          throw new Error("会话尚未设置目标");
        if (intent === "edit")
          mutation = {
            ...params,
            status: current!.status === "complete" ? "paused" : current!.status,
          };
        if (intent === "start" && current?.status === "complete")
          throw new Error("目标已完成，请设置新的目标");
        if (
          activate &&
          current?.tokenBudget != null &&
          current.tokensUsed >= current.tokenBudget
        )
          throw new Error("目标预算已用尽，请先增加或取消预算限制");
      }
      // Native goal methods work on stored, unloaded threads. Do not resume
      // here: loading an active Goal can start a turn without a turn/start call.
      const result = await rpc.call(method, {
        ...mutation,
        ...(method === "thread/goal/set" ? { origin: "user" } : {}),
        ...(job.threadId ? { threadId: job.threadId } : {}),
      });
      const goal = method === "thread/goal/clear" ? null : result.goal;
      if (goal && (!isGemini || job.threadId) && goal.threadId !== (job.threadId || job.id))
        throw new Error("目标会话 ID 不匹配");
      job.goal = goal ?? null;
      if (method !== "thread/goal/get") { job.goalRevision = (job.goalRevision || 1) + 1; job.goalCleared = method === "thread/goal/clear"; }
      if (
        method === "thread/goal/clear" ||
        (method === "thread/goal/set" && goal?.status === "paused")
      ) {
        if (
          (job.goalStartRequested ||
            job.goalResumeAfterQuota ||
            job.goalResumeAfterModelChange) &&
          ["queued", "waiting"].includes(job.state)
        ) {
          job.state = "paused";
          job.nextWakeAt = undefined;
        }
        job.goalStartRequested = false;
        job.goalResumeAfterQuota = false;
        job.goalResumeAfterModelChange = false;
      }
      if (activate) {
        if (goal?.status !== "active") {
          await this.store.save();
          this.changed();
          throw new Error("目标尚未确认激活，未排队执行");
        }
        job.goalResumeAfterQuota = false;
        job.goalResumeAfterModelChange = false;
        job.stopIntent = undefined;
        if (!live) {
          job.goalStartRequested = true;
          job.review = undefined;
          job.state = "queued";
          job.nextWakeAt = undefined;
          job.lastError = undefined;
          job.completionRetries = 0;
          job.updatedAt = Date.now();
        }
      }
      await this.store.save();
      this.changed();
      return { goal: job.goal };
    };
    // The same control chain also owns user pause/send. Never open a second
    // process for the active runtime or race a thread's stopping state.
    if (this.active.has(id)) {
      return this.queueControl(id, async () => {
        const active = this.active.get(id);
        if (
          this.closing ||
          active?.job.id !== id ||
          active.reason ||
          active.failedStop ||
          !active.worker?.operation
        )
          throw new Error("会话正在停止，请稍后再操作目标");
        return run(
          { call: (name, args) => active.worker!.operation!(name, args) },
          active.job,
        );
      });
    }
    if (isGemini) {
      return this.queueMaintenance(async () => {
        await this.tickInFlight;
        if (this.closing || this.familyActive(id) || this.maintaining)
          throw new Error("请等待当前任务结束或暂停后再操作目标");
        const job = this.store.data.jobs.find((item) => item.id === id);
        if (
          !job ||
          job.mode !== "cli" ||
          !(
            ["completed", "paused", "cancelled", "needs_attention"].includes(job.state) ||
            (job.goalStartRequested && ["queued", "waiting"].includes(job.state))
          ) ||
          job.recoveryRequired ||
          job.historySource?.issue ||
          (job.existing && job.existing.phase !== "managed")
        )
          throw new Error("当前会话尚不可操作，请先发送一条消息或完成安全恢复");
        this.maintaining = true;
        try {
          return await run(
            {
              call: async (name, args) =>
                applyGeminiGoalCommand(
                  job,
                  name as "thread/goal/get" | "thread/goal/set" | "thread/goal/clear",
                  args,
                ),
            },
            job,
          );
        } finally {
          this.maintaining = false;
          this.changed();
        }
      });
    }
    return this.localHistory(id, run, false);
  }
  turns(id: string, cursor?: string) {
    return this.localHistory(id, (rpc, job) =>
      rpc.call("thread/turns/list", {
        threadId: job.threadId,
        cursor,
        limit: 20,
        sortDirection: "desc",
        itemsView: "full",
      }),
    );
  }
  openAgent(id: string, threadId: string) {
    const source = this.store.data.jobs.find((job) => job.id === id);
    if (source?.agents?.some(agent => agent.threadId === threadId && agent.managed))
      return Promise.reject(Error("受管子代理由唯一主代理控制，请在子代理面板继续操作"));
    if (!source?.agents?.some((agent) => agent.threadId === threadId))
      return Promise.reject(Error("该子代理不属于当前会话"));
    const existing = this.store.data.jobs.find((job) => job.id === threadId);
    if (existing) {
      if (
        existing.threadId !== threadId ||
        this.store.jobHome(existing.id) !== this.store.jobHome(source.id)
      )
        return Promise.reject(Error("子代理会话标识已被其他运行目录占用"));
      // Opening an already adopted chat is read-only, including while its
      // original worker is active. Never launch a second process to inspect it.
      return Promise.resolve(existing);
    }
    return this.localHistory(
      id,
      async (rpc, parent) => {
        const read = async (target: string) => {
          const value = (
            await rpc.call("thread/read", {
              threadId: target,
              includeTurns: false,
            })
          ).thread;
          if (value?.id !== target) throw Error("原生子代理会话身份不匹配");
          return value;
        };
        const child = await read(threadId);
        const parentOf = (value: any) =>
          value.parentThreadId ||
          value.source?.subAgent?.thread_spawn?.parent_thread_id;
        const directParent = parentOf(child);
        let ancestor = directParent;
        const seen = new Set([threadId]);
        while (ancestor !== parent.threadId) {
          if (!ancestor || seen.has(ancestor) || seen.size > 256)
            throw Error("无法核实原生子代理的父子关系");
          seen.add(ancestor);
          ancestor = parentOf(await read(ancestor));
        }
        if (child.ephemeral) throw Error("临时子代理没有可恢复的持久化历史");
        // No login and Goals explicitly disabled: inspecting saved permissions
        // must not admit a model turn, even if this child has an active Goal.
        const resumed = await rpc.call("thread/resume", {
          threadId,
          excludeTurns: true,
          config: { "features.goals": false },
        });
        if (resumed.thread?.id !== threadId)
          throw Error("原生子代理恢复后的身份不匹配");
        const cwd = resumed.cwd || child.cwd;
        if (typeof cwd !== "string" || !path.isAbsolute(cwd))
          throw Error("子代理的原生项目目录无效");
        const agent = parent.agents!.find(
          (agent) => agent.threadId === threadId,
        )!;
        const rows: import("../shared/types").ChatItem[] = [];
        let cursor: string | undefined, turnId: string | undefined;
        const cursors = new Set<string>();
        do {
          const page = await rpc.call("thread/turns/list", {
            threadId,
            cursor,
            limit: 20,
            sortDirection: "asc",
            itemsView: "full",
          });
          for (const turn of page.data) {
            turnId = turn.id;
            for (const item of turn.items)
              rows.push({
                ...protocolItem(item, `${turn.id}:${item.id}`),
                turnId: turn.id,
                status: turn.status,
                at: turn.startedAt
                  ? turn.startedAt * 1000
                  : child.createdAt * 1000 || Date.now(),
              });
          }
          cursor = page.nextCursor || undefined;
          if (cursor && cursors.has(cursor))
            throw Error("原生历史分页游标重复，停止打开子代理");
          if (cursor) cursors.add(cursor);
        } while (cursor);
        await this.chats.hydrate(threadId, rows);
        const descendants = new Set([threadId]);
        let added = true;
        while (added) {
          added = false;
          for (const a of parent.agents || [])
            if (
              a.parentThreadId &&
              descendants.has(a.parentThreadId) &&
              !descendants.has(a.threadId)
            ) {
              descendants.add(a.threadId);
              added = true;
            }
        }
        const now = Date.now();
        return {
          id: threadId,
          threadId,
          runtimeHomeId: parent.runtimeHomeId || parent.id,
          agentOrigin: { jobId: parent.id, parentThreadId: directParent },
          preserveNativePermissions: true,
          title: (
            child.name ||
            agent.name ||
            child.agentNickname ||
            threadId.slice(0, 8)
          ).slice(0, 120),
          prompt: "",
          cwd,
          mode: "cli" as const,
          model: resumed.model || child.model || agent.model || parent.model,
          effort:
            resumed.reasoningEffort ??
            child.reasoningEffort ??
            agent.effort ??
            "",
          serviceTier: resumed.serviceTier ?? undefined,
          sandbox: (resumed.sandbox?.type === "dangerFullAccess"
            ? "dangerFullAccess"
            : resumed.sandbox?.type === "workspaceWrite"
              ? "workspaceWrite"
              : "readOnly") as Job["sandbox"],
          approvalPolicy: (resumed.approvalPolicy === "never"
            ? "never"
            : "on-request") as Job["approvalPolicy"],
          bucket: parent.bucket,
          interactive: true,
          state: "completed" as const,
          multiAgent: parent.multiAgent,
          turnId,
          rotations: 0,
          createdAt: now,
          updatedAt: now,
          agents: parent
            .agents!.filter(
              (a) => a.threadId !== threadId && descendants.has(a.threadId),
            )
            .map((a) => ({ ...a })),
        };
      },
      false,
      async (child) => {
        this.store.data.jobs.push(child);
        const links: {
          agent: import("../shared/types").AgentState;
          previous?: string;
        }[] = [];
        for (const owner of this.store.data.jobs)
          for (const agent of owner.agents || [])
            if (
              agent.threadId === child.threadId &&
              this.store.jobHome(owner.id) === this.store.jobHome(child.id)
            ) {
              links.push({ agent, previous: agent.conversationId });
              agent.conversationId = child.id;
            }
        try {
          await this.store.save();
        } catch (error) {
          for (const link of links) link.agent.conversationId = link.previous;
          this.store.data.jobs = this.store.data.jobs.filter(
            (job) => job !== child,
          );
          throw error;
        }
        this.emit("chatChanged", child.id);
      },
    );
  }
  fork(id: string, at?: { beforeTurnId?: string; lastTurnId?: string }) {
    return this.localHistory(id, async (rpc, source) => {
      const response = await rpc.call("thread/fork", {
        threadId: source.threadId,
        ...(at?.lastTurnId ? { lastTurnId: at.lastTurnId } : {}),
        excludeTurns: true,
      });
      const threadId = response.thread.id;
      if (!threadId || threadId === source.threadId)
        throw new Error("CLI 没有创建独立会话分支");
      if (at?.beforeTurnId)
        await rpc.call("thread/revert", {
          threadId,
          beforeTurnId: at.beforeTurnId,
        });
      const fork: Job = {
        id: randomUUID(),
        runtimeHomeId: source.runtimeHomeId || source.id,
        checkpoint:source.checkpoint?structuredClone(source.checkpoint):undefined,
        title: `${source.title.slice(0, 100)} · 分支`,
        prompt: "",
        cwd: source.cwd,
        mode: "cli",
        model: source.model,
        effort: source.effort,
        bucket: source.bucket,
        state: "completed",
        interactive: true,
        threadId,
        rotations: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        approvalPolicy: source.approvalPolicy,
        sandbox: source.sandbox,
        planMode: source.planMode,
        multiAgent: source.multiAgent,
        serviceTier: source.serviceTier,
      };
      // Paginated CLI histories live in its local database. Keep an owned runtime
      // for the thread family; copying a metadata-only rollout would lose context.
      let cursor: string | undefined;
      do {
        const page = await rpc.call("thread/turns/list", {
          threadId,
          cursor,
          limit: 20,
          sortDirection: "asc",
          itemsView: "full",
        });
        for (const turn of page.data)
          for (const item of turn.items) {
            const record = protocolItem(item, `${turn.id}:${item.id}`);
            record.turnId = turn.id;
            record.status = "completed";
            await this.chats.append(fork.id, record);
          }
        cursor = page.nextCursor || undefined;
      } while (cursor);
      this.store.data.jobs.push(fork);
      await this.store.save();
      this.changed();
      return fork;
    });
  }
  agentControl(
    id: string,
    threadId: string,
    action: "send" | "interrupt",
    text?: string,
  ) {
    return this.queueControl(id, async () => {
      const active = this.active.get(id);
      if (
        this.closing ||
        !active ||
        active.reason ||
        active.failedStop ||
        active.job.state !== "running" ||
        !active.worker?.agentControl
      )
        throw new Error("主会话当前未运行，请在主会话中继续任务");
      if (!active.job.agents?.some((agent) => agent.threadId === threadId))
        throw Error("该子代理不属于当前会话");
      const result = await active.worker.agentControl(threadId, action, text);
      if (action === "send") await this.chats.user(threadId, text || "");
      return result;
    });
  }
  switchProvider(input: {id: string; provider: Provider; model?: string; effort?: string}): Promise<Job> {
    return this.queueControl(input.id, async () => {
      const job = this.store.data.jobs.find(row => row.id === input.id);
      if (!job || job.mode !== "cli" || job.agentOrigin) throw Error("请选择 CLI 主代理会话");
      const check = () => {
        if (this.closing || this.maintaining || job.archived || job.recoveryRequired || job.autoRecovery || job.historySource?.issue)
          throw Error("会话正在关闭、归档或恢复，请先完成当前操作");
        if (job.existing && job.existing.phase !== "managed") throw Error("请先完成原生会话接管");
        if (this.familyActive(job.id) && !this.active.has(job.id)) throw Error("同组会话仍在运行，请先停止该会话");
        if (this.ownershipBlockers(job).length || this.windowsLeaseOwners(job).length) throw Error("会话资源仍由其他操作占用");
        if (job.windowsPlan) throw Error("此目标阶段的执行配置已冻结，请在下一阶段选择平台");
      };
      check();
      if (providerOf(job) === input.provider) {
        if ((!input.model || input.model === job.model) && (input.effort === undefined || input.effort === job.effort)) return structuredClone(job);
        throw Error("当前已经使用该平台，请直接选择模型");
      }
      if (!this.runtimeReady(input.provider)) throw Error("目标平台的 CLI 尚未准备好");
      const target = validateProviderSwitchTarget(input.provider, input.model, input.effort, await this.providerModels(input.provider));
      check();
      // Verify durable context before interrupting work; reread after cleanup to
      // include messages that arrive while the old main is stopping.
      await ensureConversationTranscript(this.chats, job, this.store.jobHome(job.id));
      check();
      const active = this.active.get(job.id);
      if (active?.worker?.switchMainProvider && job.multiAgent && job.subagentTeam && !active.reason && !active.failedStop && !job.stopIntent) {
        const originalHome = this.store.jobHome(job.id);
        await active.worker.switchMainProvider({home: originalHome, prepare: async () => {
          check();
          const items = await ensureConversationTranscript(this.chats, job, originalHome);
          check();
          const before = structuredClone(job);
          const handoff = buildProviderHandoff({job, items, fromProvider: providerOf(job), toProvider: input.provider,
            toModel: target.model, toEffort: target.effort, transcriptPath: this.chats.file(job.id)});
          applyProviderSwitchMutations({job, toProvider: input.provider, toModel: target.model, toEffort: target.effort, handoff, resumeActiveTask: true});
          job.controlRevision = (job.controlRevision || 0) + 1;
          job.state = "running"; job.stage = "正在接续主代理，团队子代理继续运行";
          try { await this.store.save(); }
          catch (error) {
            const liveKeys = new Set(["subagentTeam", "teamExecution", "goalCompletion", "contextContinuation", "agents", "teamSummary"]);
            for (const key of Object.keys(job)) if (!liveKeys.has(key) && !Object.hasOwn(before, key)) delete (job as any)[key];
            for (const [key, value] of Object.entries(before)) if (!liveKeys.has(key)) (job as any)[key] = value;
            throw error;
          }
        }});
        this.changed(); return structuredClone(job);
      }
      let resume = ["queued", "waiting", "rotating"].includes(job.state) && !job.stopIntent;
      if (active) {
        if (active.reason || active.failedStop) throw Error("主代理正在停止，请等待当前操作完成");
        const previousState = job.state;
        active.reason = "configuration";
        job.state = "pausing";
        job.controlRevision = (job.controlRevision || 0) + 1;
        try { await this.store.save(); }
        catch (error) { active.reason = undefined; job.state = previousState; throw error; }
        this.changed();
        try { await active.worker?.stop(); await active.done; }
        catch (error) {
          active.failedStop = true; job.recoveryRequired = true; job.state = "needs_attention";
          job.lastError = "未能确认原主代理停止，未切换平台";
          await this.store.save(); this.changed(); throw error;
        }
        if (active.failedStop || job.recoveryRequired || this.active.has(job.id)) throw Error("原主代理停止未确认，未切换平台");
        // Completion may win the stop race. Only interrupted work or an already
        // queued follow-up continues; completed work is never resubmitted.
        resume = !job.stopIntent && ["paused", "queued", "waiting", "rotating"].includes(job.state);
      }
      const before = structuredClone(job);
      try {
        check();
        const items = await ensureConversationTranscript(this.chats, job, this.store.jobHome(job.id));
        check();
        if (this.active.has(job.id) || job.completionPending) throw Error("原主代理仍有未完成的收尾操作，未切换平台");
        const handoff = buildProviderHandoff({job, items, fromProvider: providerOf(job), toProvider: input.provider,
          toModel: target.model, toEffort: target.effort, transcriptPath: this.chats.file(job.id)});
        applyProviderSwitchMutations({job, toProvider: input.provider, toModel: target.model, toEffort: target.effort,
          handoff, resumeActiveTask: resume});
        job.controlRevision = (job.controlRevision || 0) + 1;
        await this.store.save();
      }
      catch (error) {
        restoreJobFields(job, before);
        if (active && !this.active.has(job.id)) {
          job.lastError = `平台切换未完成，原对话已保留：${redact(error instanceof Error ? error.message : error)}`;
          await this.store.save().catch(failure => this.log(failure, "error", job.id));
          this.changed();
        }
        throw error;
      }
      this.changed();
      return structuredClone(job);
    });
  }
  subagents(id: string, argument: string) {
    const command = parseSubagentCommand(argument);
    return this.queueControl(id, async () => {
      const job = this.store.data.jobs.find(job => job.id === id);
      if (!job || job.mode !== "cli") throw Error("请选择 CLI 主会话");
      if (job.agentOrigin) throw Error("只有主代理会话可以启用子代理");
      if (command.action === "status") return {
        enabled: job.multiAgent === true, policy: subagentPolicySchema.parse(job.subagentPolicy || {}),
        agents: job.agents || [],
      };
      if (command.action === "on" && (job.subagentTeam?.agents.filter(agent => agent.status !== "shutdown").length || 0) > command.policy.maxAgents)
        throw Error("当前子代理数量超过所设上限，请先终止部分子代理");
      if (job.recoveryRequired) throw Error("请先完成代理组进程恢复检查");
      if (this.familyActive(id) && !this.active.has(id)) throw Error("同组会话正在运行，请在主会话中操作");
      let resume = this.active.has(id) || ["queued", "waiting", "rotating"].includes(job.state);
      const active = this.active.get(id);
      if (active) {
        const oldState = job.state;
        active.reason = "configuration"; job.state = "pausing";
        try { await this.store.save(); }
        catch (error) { active.reason = undefined; job.state = oldState; throw error; }
        this.changed();
        await active.worker?.stop(); await active.done;
        if (active.failedStop || job.recoveryRequired) throw Error("代理组停止未确认，请先完成恢复检查");
        resume = this.store.data.jobs.find(current => current.id === id)?.state === "paused";
      } else if (resume) job.state = "paused";
      const previous = { multiAgent: job.multiAgent, subagentPolicy: job.subagentPolicy };
      const previousAgents = (job.subagentTeam?.agents || []).map(agent => ({ agent, resume: agent.resume, status: agent.status }));
      const previousViews = (job.agents || []).map(agent => ({ agent, status: agent.status }));
      job.multiAgent = command.action === "on";
      if (job.multiAgent) job.subagentPolicy = command.policy;
      else for (const agent of job.subagentTeam?.agents || []) {
        agent.resume = false; agent.status = "shutdown";
        const view = job.agents?.find(view => view.threadId === agent.id);
        if (view) view.status = "shutdown";
      }
      try { await this.store.save(); } catch (error) {
        Object.assign(job, previous);
        for (const {agent, resume, status} of previousAgents) Object.assign(agent, {resume, status});
        for (const {agent, status} of previousViews) agent.status = status;
        throw error;
      }
      if (resume) await this.controlOnce(id, "resume");
      this.changed();
      return { enabled: job.multiAgent, policy: job.subagentPolicy, agents: job.agents || [] };
    });
  }
  private async controlOnce(id: string, action: "pause" | "resume" | "cancel",shutdown=false) {
    const job = this.store.data.jobs.find((j) => j.id === id);
    if (!job) throw new Error("任务不存在");
    if (action === "resume" && this.windowsPlanHeld(job)) throw Error("该目标阶段尚未开始或等待人工门禁批准，请从目标工作台操作");
    if(shutdown&&!this.active.has(id))return;
    if(shutdown&&["completed","cancelled"].includes(job.state))return;
    if(shutdown&&job.stopIntent){shutdown=false;action=job.stopIntent;}
    if (["completed", "cancelled"].includes(job.state))
      throw new Error("终止任务不可再次操作，请新建任务");
    if(!shutdown){job.controlRevision=(job.controlRevision||0)+1;job.resumeAfterShutdown=undefined;}
    if (action !== "resume") {
      if(shutdown)job.resumeAfterShutdown=true;else job.stopIntent = action;
      if (!shutdown&&job.autoRecovery) recordRecovery(job, "stopped");
      const active = this.active.get(id);
      if (active) {active.reason = shutdown?"shutdown":action;if(!active.failedStop)job.state="pausing";}
      this.deliveryControllers.get(id)?.abort();
      // Keep the process-check loop alive after a failed stop, but never resume
      // inference once the user has asked to pause/cancel.
      if (!job.recoveryRequired) clearRecovery(job);
      await this.store.save();
    }
    if(shutdown&&!this.active.has(id))return;
    if (this.active.has(id) && this.active.get(id)!.failedStop) {
      await this.active.get(id)?.done;
      await this.active.get(id)?.worker?.close();
      await this.recover(job);
      await this.store.resumeWrites();
      if (job.teamExecution) await this.teamService(job).confirmRecovery();
      this.active.delete(id);
      job.recoveryRequired = false;
    }
    if (job.recoveryRequired) {
      await this.recover(job);
      await this.store.resumeWrites();
      if (job.teamExecution) await this.teamService(job).confirmRecovery();
      job.recoveryRequired = false;
    }
    if (action === "resume" && this.store.writeBlocked && !this.familyActive(job.id)) {
      await this.recover(job); await this.store.resumeWrites();
      if (job.teamExecution) await this.teamService(job).confirmRecovery();
    }
    if (action === "resume") {
      if (this.active.has(id)) throw new Error("任务仍在执行或正在停止");
      if (["completed", "cancelled"].includes(job.state))
        throw new Error("终止任务不可恢复，请新建任务");
      job.state = "queued";
      job.enqueuedAt = Date.now();
      job.stopIntent = undefined;
      if(job.completionPending) {
        let undo:undefined|(()=>void);
        try {
          undo=await this.finishRecordedCompletion(job,"recovery");
          job.updatedAt=Date.now();await this.store.save();this.changed();return;
        } catch(error) {
          undo?.();job.completionPending=true;job.recoveryRequired=true;job.state="needs_attention";
          job.lastError=redact(error);scheduleRecovery(job,"process");
          await this.store.save();this.changed();throw error;
        }
      }
      clearRecovery(job);
      job.recoveryAttempts = 0;
      job.completionRetries = 0;
      job.lastError = undefined;
      job.nextWakeAt = undefined;
    } else if (this.active.has(id)) {
      this.changed();
      try {
        // User pause/cancel also pauses the native Goal.
        const worker = this.active.get(id)?.worker;
        if (!shutdown&&job.goal?.status === "active" && worker?.operation) {
          try {
            const result = (await worker.operation("thread/goal/set", {
              status: "paused",
              origin: "user",
            })) as { goal?: Job["goal"] };
            if (result.goal) job.goal = result.goal;
          } catch (error) {
            this.log(
              `目标暂停状态暂未确认，继续安全停止任务：${redact(error)}`,
              "warning",
              job.id,
            );
          }
        }
        await this.active.get(id)!.worker?.stop();
        await this.active.get(id)?.done;
        if (this.active.get(id)?.failedStop)
          throw new Error("任务未能安全停止，请处理恢复状态");
      } catch (error) {
        if (this.active.has(id)) this.active.get(id)!.failedStop = true;
        throw error;
      }
    } else {
      job.state = action === "pause" ? "paused" : "cancelled";
      if(!shutdown){job.goalStartRequested = false;job.goalResumeAfterQuota = false;job.goalResumeAfterModelChange = false;}
    }
    if (!job.recoveryRequired) {clearRecovery(job);if(!shutdown)job.completionPending=undefined;}
    await this.store.save();
    this.changed();
  }
  async showDesktop(id: string) {
    const worker = this.active.get(id)?.worker;
    if (!worker?.show) throw new Error("受管客户端尚未启动");
    await worker.show();
  }
  async inspectDesktop(id: string) {
    const worker = this.active.get(id)?.worker;
    if (!worker?.inspect)
      throw new Error("该任务没有已连接的受管客户端，请先启动 Desktop 任务");
    return worker.inspect();
  }
  respond(id: string, value: unknown, jobId?: string) {
    const matches = this.approvals.filter(
      (a) => a.id === id && (!jobId || a.jobId === jobId),
    );
    if (matches.length > 1) throw new Error("请选择要回复的会话");
    const approval = matches[0];
    const active = approval && this.active.get(approval.jobId);
    if (!approval || !active?.worker) throw new Error("请求已过期");
    if (active.reason || active.failedStop || this.closing)
      throw Error("会话正在停止，请等待停止确认后继续");
    if (approval.kind === "input") {
      if (approval.responsePending)
        throw Error("回答已发送，正在等待服务器确认");
      const answers = validateQuestionAnswers(approval.params, value);
      approval.historyId ||= `question:${randomUUID()}`;
      approval.responsePending = true;
      this.questionReplies.set(approval.historyId, answers);
      try {
        active.worker.respond(id, { answers });
      } catch (error) {
        approval.responsePending = false;
        this.questionReplies.delete(approval.historyId);
        throw error;
      }
      this.changed();
      return;
    }
    active.worker.respond(id, value);
    this.approvals = this.approvals.filter((a) => a !== approval);
    this.changed();
  }
  reviewApproval(jobId:string,id:string,reviewId:string) {
    const matches=this.approvals.filter(a=>a.jobId===jobId&&a.id===id);
    const approval=matches[0],active=this.active.get(jobId);
    if(matches.length!==1||!approval||approval.reviewId!==reviewId||!active?.worker)throw Error("审批请求已更新，请重新查看");
    if(active.reason||active.failedStop||this.closing)throw Error("会话正在停止，请等待停止确认后继续");
    return structuredClone(approval);
  }
  private resumeShutdownJobs(failed=false){
    for(const job of this.store.data.jobs){
      if(!job.resumeAfterShutdown)continue;
      if(job.stopIntent){job.resumeAfterShutdown=undefined;continue;}
      if(job.completionPending){
        if(failed&&!job.autoRecovery){job.recoveryRequired=true;job.state="needs_attention";job.lastError="服务退出收尾未完成，正在核查原进程后恢复结果";scheduleRecovery(job,"process");}
        continue;
      }
      if(job.goal&&(job.goal.status==="budgetLimited"||goalBudgetState(job.goal)==="limited")&&!job.pendingMessage&&!job.review){
        job.state="needs_attention";job.lastError="已达到目标 Token 预算，尚未标记目标完成";job.resumeAfterShutdown=undefined;continue;
      }
      if(job.state==="paused"&&!job.recoveryRequired){
        job.state="queued";job.stage="等待服务重启后继续";
        if(job.goal?.status==="active"&&!job.pendingMessage&&!job.review&&!job.submissionUncertain)job.goalStartRequested=true;
      }
      if(["queued","completed","cancelled"].includes(job.state))job.resumeAfterShutdown=undefined;
    }
  }
  async shutdown(options:{resumeOnRestart?:boolean}={}) {
    this.resumeOnShutdown=options.resumeOnRestart===true;
    this.closing = true;
    this.interruptDeliveryChecks();
    if (this.timer) clearInterval(this.timer);
    try {
      await this.warmups.shutdown();
      await this.backgroundProbe;
      await this.controls.catch(() => {});
      await this.tickInFlight;
      await this.deliveryRecovery;
      await Promise.allSettled([...this.jobControls.values()]);
      const stopped = await Promise.allSettled(
        [...this.active.values()]
          .filter((run) => !["completed", "cancelled"].includes(run.job.state))
          .map((run) => this.resumeOnShutdown&&!run.job.stopIntent
            ? this.queueControl(run.job.id,()=>this.controlOnce(run.job.id,"pause",true))
            : this.control(run.job.id,run.job.stopIntent==="cancel"?"cancel":"pause")),
      );
      await this.currentRun;
      if (
        stopped.some((result) => result.status === "rejected") ||
        [...this.active.values()].some((run) => run.failedStop)
      )
        throw new Error("受管进程未确认停止，暂不退出");
      await this.accounts.cancelLogin();
      if (this.accounts.drain) await this.accounts.drain();
      if(this.resumeOnShutdown)this.resumeShutdownJobs();
      await this.store.save();
    } catch (error) {
      this.closing = false;
      if(this.resumeOnShutdown)this.resumeShutdownJobs(true);
      this.start();
      throw error;
    }finally{this.resumeOnShutdown=false;}
  }
}
