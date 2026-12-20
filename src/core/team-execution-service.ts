import { createHash, randomUUID } from "node:crypto";
import type { Job } from "../shared/types";
import type { TeamExecutionState, TeamTask, TeamAttempt, TeamBlocker, TeamPreview, TeamAssignment, TeamTaskContract, TeamReference } from "../shared/team-execution";
import { teamReadInputSchema, teamPreviewInputSchema } from "../shared/team-api";
import { subagentPolicySchema } from "../shared/subagents";
import { providerBucket, providerOf, type ProviderModel, type Provider } from "../shared/providers";
import { goalBudgetState } from "../shared/goal";
import { findLatestGoalSnapshot } from "./provider-handoff";
import { goalDispatchHeld } from "./team-goal-gate";
import { createGoalCompletionClaimsState, recordGoalCompletionClaim, recheckGoalCompletionClaims } from "./team-claims";
import { goalClaimInputSchema, teamClaimInputSchema } from "../shared/team-claims";
import type { GoalCompletionClaimsState } from "../shared/team-claims";
import { createTeamState, applyTeamPlan, requestTeamAttempt, updateTeamAttempt, applyTeamControl, dependencyBlockers, refreshTeamState, summarizeTeam, teamFingerprint, teamReportFingerprint, teamWaitingState, teamContractSchema, teamPlanSchema, teamControlSchema } from "./team-graph";
import { findTeamScopeBlockers, normalizeTeamScope, captureTeamWorkspaceSnapshot, buildTeamChangeManifest } from "./team-scope";
import type { createTeamBudgetAdapter } from "./team-budget";
import { teamBudgetCommandSchema } from "../shared/team-budget";
import { resolveTeamAssignment } from "./team-assignment";
import { verifyDelivery } from "./delivery";
import { observeTeamDirectory } from "./team-artifacts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const contractOf = (task: TeamTask) => task.revisions.find(row => row.revision === task.currentRevision)!;
const attemptOf = (task: TeamTask) => task.attempts.find(row => row.id === task.currentAttemptId);
export interface TeamAttemptIdentity { taskId: string; revision: number; attemptId: string }
export interface TeamExecutor {
  start(attempt: TeamAttempt): Promise<void>;
  stop(agentId: string): Promise<void>;
  activeAgentIds(): string[];
  available(): boolean;
  wakeRoot?(): void;
}
export interface TeamExecutionAdapters {
  job: Job;
  persist(draft: TeamExecutionState, goal?: GoalCompletionClaimsState): Promise<void>;
  changed?(): void;
  now?(): number;
  models(provider: Provider): ProviderModel[];
  gates(candidate: Job): TeamBlocker[];
  /** Existing project-budget hooks are consulted through the same adapter for desktop and Web. */
  budget?: ReturnType<typeof createTeamBudgetAdapter>;
  claims?: {
    submit(state: TeamExecutionState, input: unknown, actor: "user" | "agent"): Promise<unknown>;
    recheck(state: TeamExecutionState): Promise<void>;
    repair(state: TeamExecutionState, input: unknown): Promise<TeamTaskContract>;
  };
  readContext?(input: ReturnType<typeof teamReadInputSchema.parse>): Promise<unknown>;
  /** Proves all original process homes idle; returns rollback for scheduler-owned recovery flags. */
  reconcile?(): Promise<() => void>;
}

/** Sole owner of Job.teamExecution. Graph operations never launch a Worker directly. */
export class TeamExecutionService {
  private chain: Promise<unknown> = Promise.resolve();
  private executor?: TeamExecutor;
  private pumping?: Promise<void>;
  private pendingPump = false;
  private fault?: Error;
  private nativeRuns = new Map<string, {role: "main" | "child"; subject: Job; admissionId: string; projectAdmissionId?: string; baseline: Job; final?: Job; started: boolean; observed?: boolean; outcome?: string; idle?: boolean}>();
  constructor(private readonly options: TeamExecutionAdapters) {}
  owns(job: Job) { return this.options.job === job; }
  private get job() { return this.options.job; }
  private now() { return (this.options.now || Date.now)(); }
  attach(executor: TeamExecutor) { this.executor = executor; this.wake(); }
  detach(executor: TeamExecutor) { if (this.executor === executor) this.executor = undefined; }
  private serial<T>(action: () => Promise<T>): Promise<T> {
    const pending = this.chain.catch(() => {}).then(action); this.chain = pending; return pending;
  }
  private state() {
    if (!this.job.teamExecution) throw Error("当前对话尚未定义团队任务图");
    return this.job.teamExecution;
  }
  private ensureEnabled(allowFault = false) {
    if (!this.job.multiAgent || this.job.agentOrigin || this.job.mode !== "cli") throw Error("请先在 CLI 主会话启用子代理");
    if (this.fault && !allowFault) throw this.fault;
  }
  private async commit<T>(mutate: (draft: TeamExecutionState, goal: {value?: GoalCompletionClaimsState}) => Promise<T> | T, initial?: TeamExecutionState): Promise<T> {
    if (this.fault) throw this.fault;
    const previous = this.job.teamExecution, previousGoal = this.job.goalCompletion, draft = structuredClone(previous || initial || this.state());
    const goal = {value: previousGoal && structuredClone(previousGoal)};
    const value = await mutate(draft, goal);
    if (goal.value) recheckGoalCompletionClaims(goal.value, draft, this.job.goalRevision || 1, this.now());
    if (previous && JSON.stringify(previous) === JSON.stringify(draft) && JSON.stringify(previousGoal) === JSON.stringify(goal.value)) return structuredClone(value);
    draft.updatedAt = this.now();
    if (previous && draft.revision <= previous.revision) draft.revision = previous.revision + 1;
    // Production Store.saveTeam publishes these fields synchronously after its
    // atomic disk write. No concurrent ordinary save can observe this draft.
    await this.options.persist(draft, goal.value);
    this.job.teamExecution = draft; this.job.goalCompletion = goal.value;
    this.options.changed?.();
    return structuredClone(value);
  }
  async plan(raw: unknown) {
    this.ensureEnabled();
    const input = teamPlanSchema.parse(raw);
    return this.serial(async () => {
      for (const contract of input.tasks) await normalizeTeamScope(this.job.cwd, contract.scope);
      const initial = createTeamState({id: randomUUID(), jobId: this.job.id, title: this.job.title, now: this.now()});
      const result = await this.commit(async draft => {
        const receipt = applyTeamPlan(draft, input, this.now());
        if (this.options.budget) draft.budget ??= {version: 1, policyRevision: 0, entries: []};
        for (const [attemptId, run] of this.nativeRuns) if (!draft.budget?.entries.some(entry => entry.attemptId === attemptId)) {
          const observed = run.final || run.subject;
          this.options.budget?.reserveNative(draft, {role: run.role, attemptId, admissionId: run.admissionId, projectAdmissionId: run.projectAdmissionId, job: run.baseline});
          if (run.started) await this.options.budget?.startedMain(draft, attemptId, observed);
          else if (!run.outcome) await this.options.budget?.startingMain(draft, attemptId, observed);
          if (observed.tokenUsage && (run.observed || observed.tokenUsage.totalTokens !== run.baseline.tokenUsage?.totalTokens)) await this.options.budget?.observeMain(draft, attemptId, observed);
          if (run.outcome) await this.options.budget?.settleMain(draft, attemptId, observed, !!run.idle, run.outcome);
        }
        if (!this.job.teamExecution && draft.budget) {
          const historical = new Set<string>();
          for (const agent of this.job.subagentTeam?.agents || []) if (!agent.teamTask && (agent.job.threadId || agent.message) &&
              ![...this.nativeRuns.values()].some(run => run.subject.id === agent.id)) historical.add(agent.id);
          const first = new Map<string, Job>();
          for (const run of this.nativeRuns.values()) if (!first.has(run.subject.id)) first.set(run.subject.id, run.baseline);
          for (const [actorId, baseline] of first) if ((baseline.tokenUsage?.totalTokens || 0) > 0) historical.add(actorId);
          if (!first.has(this.job.id) && (this.job.tokenUsage?.totalTokens || 0) > 0) historical.add(this.job.id);
          if (historical.size) draft.budget.historyUnmeasured = {actorIds: [...historical], reason: "Some native work predates this durable team ledger; prior attempts cannot be reconstructed from cumulative counters. Reported usage below is a lower bound, not a zero-cost history."};
        }
        for (const contract of input.tasks) if (contract.repairOf) {
          const source = draft.tasks.find(row => row.id === contract.repairOf!.taskId);
          if (!source || !source.revisions.some(row => row.revision === contract.repairOf!.revision) ||
            contract.repairOf.attemptId && !source.attempts.some(row => row.id === contract.repairOf!.attemptId && row.revision === contract.repairOf!.revision)) throw Error("修复任务来源不存在或修订不匹配");
          draft.tasks.find(row => row.id === contract.id)!.repairOf = structuredClone(contract.repairOf);
        }
        await this.options.claims?.recheck(draft);
        return receipt;
      }, initial);
      this.wake(); return result;
    });
  }
  async addContract(raw: unknown, requestId: string) {
    const contract = teamContractSchema.parse(raw);
    // Receipt is checked by applyTeamPlan before the observed version guard.
    const receipt = this.job.teamExecution?.receipts.find(row => row.requestId === requestId);
    const expectedVersion = receipt ? Number(receipt.result?.expectedVersion ?? receipt.version - 1) : this.job.teamExecution?.revision || 0;
    return this.plan({requestId, expectedVersion, tasks: [contract]});
  }
  async read(raw: unknown = {}) {
    const input = teamReadInputSchema.parse(raw);
    await this.chain.catch(() => {});
    const state = this.job.teamExecution;
    if (input.kind === "context") return this.options.readContext?.(input) || {available: false, reason: "尚无已生成的接续基线"};
    if (!state) return {enabled: false, version: 0, items: [], total: 0, offset: input.offset};
    const task = input.taskId ? state.tasks.find(task => task.id === input.taskId) : undefined;
    if (input.taskId && !task) throw Error("团队任务不存在");
    if (input.kind === "goal_claims") {
      const all = [...(this.job.goalCompletion?.claims || [])].reverse(), items = all.slice(input.offset, input.offset + input.limit);
      const accepted = state.tasks.flatMap(task => {
        const acceptance = task.acceptances.find(row => row.revision === task.currentRevision && row.staleAt === undefined);
        return task.state === "accepted" && acceptance ? [{taskId: task.id, revision: task.currentRevision, attemptId: acceptance.attemptId, acceptanceId: acceptance.id}] : [];
      });
      return {version: this.job.goalCompletion?.revision || 0, teamVersion: state.revision, goalRevision: this.job.goalRevision || 1,
        objective: findLatestGoalSnapshot(this.job)?.objective, items, total: all.length, offset: input.offset,
        nextOffset: input.offset + items.length < all.length ? input.offset + items.length : undefined,
        acceptedReferences: accepted.slice(0, 20), acceptedReferenceCount: accepted.length};
    }
    if (input.kind === "budget") return {version: state.revision, budget: this.options.budget?.summary(state)};
    if (input.kind === "task") {
      if (!task) throw Error("请选择团队任务");
      // History is paged separately; the default detail is the current contract only.
      const {preview} = await this.evaluate(state);
      return {version: state.revision, task: {...preview.tasks.find(row => row.id === task.id), scope: contractOf(task).scope, objective: contractOf(task).objective,
        blockers: preview.waiting.find(row => row.taskId === task.id)?.reasons || task.blockers, contract: contractOf(task), artifacts: attemptOf(task)?.artifacts || [],
        attemptCount: task.attempts.length, claimCount: task.claims.length, acceptanceCount: task.acceptances.length,
        currentAcceptance: task.acceptances.at(-1)}};
    }
    let values: unknown[];
    if (input.kind === "attempts") values = task ? task.attempts : state.tasks.flatMap(task => task.attempts);
    else if (input.kind === "claims") values = task ? task.claims : state.tasks.flatMap(task => task.claims);
    else if (input.kind === "reports") {
      const ids = task ? new Set(task.attempts.map(attempt => attempt.agentId)) : undefined;
      values = (this.job.subagentTeam?.messages || []).filter(row => (!ids || ids.has(row.agentId)) && row.id > (input.after || 0));
      const items = values.slice(input.offset, input.offset + Math.min(5, input.limit));
      return {version: state.revision, items, total: values.length, offset: input.offset,
        nextOffset: input.offset + items.length < values.length ? input.offset + items.length : undefined};
    } else values = summarizeTeam(state);
    const items = values.slice(input.offset, input.offset + input.limit);
    return {enabled: true, teamId: state.id, title: state.title, paused: state.paused, version: state.revision, items, total: values.length,
      offset: input.offset, nextOffset: input.offset + items.length < values.length ? input.offset + items.length : undefined};
  }
  private candidate(contract: TeamTaskContract, id = randomUUID()): Job {
    const policy = subagentPolicySchema.parse(this.job.subagentPolicy || {}), provider = policy.provider || contract.assignment?.provider || providerOf(this.job);
    const assignment = resolveTeamAssignment(this.job, policy, contract.assignment || {}, this.options.models(provider));
    return {id, title: assignment.name || contract.id, prompt: contract.objective, cwd: this.job.cwd, projectCwd: this.job.projectCwd,
      mode: "cli", interactive: true, provider: assignment.provider, model: assignment.model, effort: assignment.effort,
      bucket: providerBucket(assignment.provider, assignment.model, this.job.bucket), state: "queued", rotations: 0,
      createdAt: this.now(), updatedAt: this.now(), sandbox: this.job.sandbox, approvalPolicy: this.job.approvalPolicy,
      planMode: this.job.planMode, serviceTier: this.job.serviceTier, multiAgent: false};
  }
  private commonGates(state: TeamExecutionState, main = false): TeamBlocker[] {
    const reasons: TeamBlocker[] = [];
    // A new user message can talk to the main agent while expansion remains
    // paused. It does not resume children or bypass native/project/team budgets.
    const explicitMain = main && (!!this.job.pendingMessage || !this.job.multiAgent);
    if (state.paused && !explicitMain || this.job.stopIntent || this.job.archived || !this.job.multiAgent && !main)
      reasons.push({code: "paused", message: "用户已暂停团队扩张或主会话；当前运行任务按现有控制收尾", action: "resume"});
    if (this.job.recoveryRequired || state.recoveryIssue || this.fault)
      reasons.push({code: "reconcile", message: state.recoveryIssue || this.fault?.message || "原进程归属尚未确认", action: "reconcile"});
    const goal = findLatestGoalSnapshot(this.job);
    if (main ? goalDispatchHeld(this.job) : goal && (goalBudgetState(goal) !== "available" || ["paused", "blocked", "budgetLimited"].includes(goal.status)))
      reasons.push({code: "budget", message: "原生目标处于停止或预算限制状态；团队预算不会覆盖目标控制", action: "resume"});
    return reasons;
  }
  private async evaluate(source: TeamExecutionState): Promise<{preview: TeamPreview; candidates: Map<string, Job>}> {
    // A private projection simulates competing admissions in deterministic plan order.
    // No leases, receipts, reservations, or process starts are written by preview.
    const state = structuredClone(source); await this.options.claims?.recheck(state); refreshTeamState(state);
    const executable: string[] = [], waiting: TeamPreview["waiting"] = [], candidates = new Map<string, Job>();
    const initial = this.commonGates(state), held = state.tasks.flatMap(task => task.attempts).filter(attempt => attempt.scopeHeld);
    let mainAdmission: TeamPreview["mainAdmission"];
    if (!this.executor && this.options.budget && !(state.budget?.entries || []).some(entry => entry.role === "main" && entry.process !== "exited")) {
      const input = {attemptId: "preview:main", admissionId: "preview:main", job: this.job};
      const reasons = [...this.commonGates(state, true), ...this.options.gates(this.job), ...this.options.budget.previewMain(state, input)];
      mainAdmission = {required: true, allowed: reasons.length === 0, reasons};
      if (reasons.length) initial.push(...reasons);
      else this.options.budget.reserveMain(state, input);
    }
    const managedIds = new Set(state.tasks.flatMap(task => task.attempts.map(attempt => attempt.agentId)));
    const legacy = (this.job.subagentTeam?.agents || []).filter(agent => !managedIds.has(agent.id) && agent.status !== "shutdown");
    let open = new Set([...held.map(attempt => attempt.agentId || attempt.id), ...legacy.map(agent => agent.id)]).size;
    const max = subagentPolicySchema.parse(this.job.subagentPolicy || {}).maxAgents;
    for (const task of state.tasks) {
      if (["accepted", "cancelled", "running", "produced", "verifying"].includes(task.state)) {
        if (["produced", "verifying"].includes(task.state)) waiting.push({taskId: task.id, reasons: task.blockers.length ? task.blockers : [{code: "evidence", message: "已产出，等待当前完成主张与证据验收", taskId: task.id, action: "evidence"}]});
        else if (task.state === "running" && task.blockers.some(row => row.code === "exit_unknown")) waiting.push({taskId: task.id, reasons: task.blockers});
        continue;
      }
      const contract = contractOf(task), reasons = [...initial, ...dependencyBlockers(state, task.id)];
      const current = attemptOf(task);
      if (current && (current.process === "exit_unknown" || current.scopeHeld)) reasons.push({code: "exit_unknown", message: "原尝试尚未确认退出，不能创建第二个写入者", taskId: task.id, agentId: current.agentId, attemptId: current.id, action: "reconcile"});
      // Failed/uncertain attempts need an explicit retry. Resource release is not retry authorization.
      if (current?.revision === task.currentRevision && ["failed", "cancelled", "uncertain"].includes(current.status)) reasons.push({code: "reconcile", message: "原尝试已结束或结果不确定，请查看报告后重试原任务", taskId: task.id, attemptId: current.id, action: "retry"});
      let candidate: Job | undefined;
      try { candidate = this.candidate(contract); candidates.set(task.id, candidate); reasons.push(...this.options.gates(candidate)); }
      catch (error) { reasons.push({code: "model", message: error instanceof Error ? error.message : String(error), taskId: task.id}); }
      if (open >= max) reasons.push({code: "agent_limit", message: `团队已达到 ${max} 个开放代理上限`, action: "report"});
      try { reasons.push(...await findTeamScopeBlockers(this.job.cwd, contract.scope, held)); }
      catch (error) { reasons.push({code: "scope_conflict", taskId: task.id, action: "repair", message: `Declared scope cannot be checked: ${error instanceof Error ? error.message : String(error)}`}); }
      // Legacy children without a structured lease are deliberately undeclared owners.
      if (legacy.some(agent => agent.resume || ["pendingInit", "running", "interrupting"].includes(agent.status))) {
        for (const agent of legacy.filter(agent => agent.resume || ["pendingInit", "running", "interrupting"].includes(agent.status)))
          reasons.push({code: "scope_conflict", message: "既有自由文本子代理未声明范围，保守等待其实际退出", agentId: agent.id, scope: "workspace", action: "conflict"});
      }
      const virtual: TeamAttempt = {id: `preview:${task.id}`, requestId: `preview:${task.id}`, admissionId: `preview:${task.id}`, taskId: task.id,
        revision: task.currentRevision, contract: structuredClone(contract), status: "reserved", process: "not_started", scopeHeld: true,
        createdAt: this.now(), upstream: [], artifacts: [], provider: candidate?.provider, model: candidate?.model, effort: candidate?.effort};
      if (candidate) reasons.push(...this.options.budget?.preview(state, virtual, candidate) || []);
      task.blockers = reasons;
      if (reasons.length) { task.state = teamWaitingState(reasons); waiting.push({taskId: task.id, reasons}); }
      else {
        task.state = "ready"; executable.push(task.id); open++; held.push(virtual);
        if (candidate) this.options.budget?.reserve(state, virtual, candidate);
      }
    }
    return {preview: {teamId: source.id, version: source.revision, generatedAt: this.now(), paused: source.paused, executable, waiting,
      tasks: summarizeTeam(state), budget: this.options.budget?.summary(source), mainAdmission, stateToken: hash({version: source.revision,
        control: this.job.controlRevision || 0, goal: this.job.goal, executable, waiting, mainAdmission})}, candidates};
  }
  async preview(raw: unknown = {}) {
    const input = teamPreviewInputSchema.parse(raw); await this.chain.catch(() => {});
    if (!this.job.teamExecution) return {enabled: false, version: 0, executable: [], waiting: [], tasks: []};
    const {preview} = await this.evaluate(this.state());
    return {...preview, executable: preview.executable.slice(input.offset, input.offset + input.limit), waiting: preview.waiting.slice(input.offset, input.offset + input.limit).map(row => ({...row,
      reasonCount: row.reasons.length, reasons: row.reasons.slice(0, 8).map(reason => ({...reason, message: reason.message.slice(0, 800), chain: reason.chain?.slice(0, 20)}))})),
      executableCount: preview.executable.length, waitingCount: preview.waiting.length, tasks: preview.tasks.slice(input.offset, input.offset + input.limit), totalTasks: preview.tasks.length,
      nextOffset: input.offset + input.limit < preview.tasks.length ? input.offset + input.limit : undefined};
  }
  async control(raw: unknown) {
    const input = teamControlSchema.parse(raw); this.ensureEnabled(input.action === "reconcile");
    const result = await this.serial(async () => {
      if (input.action === "repair") {
        if (!this.options.claims) throw Error("证据复核适配器不可用");
        const state = this.state();
        const contract = await this.options.claims.repair(structuredClone(state), {taskId: input.taskId, revision: input.revision, expectedVersion: input.expectedVersion});
        if (state.revision !== input.expectedVersion) throw Error("团队预览已过期，请刷新后重试");
        return {version: state.revision, contract, source: contract.repairOf};
      }
      if (input.action === "reconcile") {
        const state = this.state(), receipt = state.receipts.find(row => row.requestId === input.requestId);
        if (receipt) {
          if (receipt.operation !== "control" || receipt.fingerprint !== teamFingerprint(input)) throw Error("Request ID reused with different content");
          return structuredClone(receipt);
        }
        if (state.revision !== input.expectedVersion) throw Error("Stale team version");
        if (!this.options.reconcile) throw Error("当前入口没有进程退出核查适配器，请使用会话安全恢复入口");
        const undo = await this.options.reconcile(), previousFault = this.fault;
        this.fault = undefined;
        try {
          return await this.commit(async draft => {
            await this.recoverDraft(draft);
            draft.revision++;
            const receipt = {requestId: input.requestId, fingerprint: teamFingerprint(input), operation: "control", version: draft.revision,
              taskId: input.taskId, result: {action: input.action, expectedVersion: input.expectedVersion}};
            draft.receipts.push(receipt); return receipt;
          });
        } catch (error) { undo(); this.fault = previousFault; throw error; }
      }
      return this.commit(async draft => {
        const receipt = applyTeamControl(draft, input, this.now());
        if (input.action === "recheck") await this.options.claims?.recheck(draft);
        return receipt;
      });
    });
    if (input.action === "cancel") {
      const tasks = this.state().tasks.filter(task => !input.taskId || task.id === input.taskId);
      for (const task of tasks) for (const attempt of task.attempts.filter(attempt => attempt.scopeHeld && attempt.agentId)) await this.executor?.stop(attempt.agentId!);
    }
    if (input.action === "reconcile") await this.finishRecoveredObservations();
    this.wake(); return result;
  }
  async repair(input: {taskId: string; revision: number; expectedVersion: number}) {
    await this.chain.catch(() => {});
    const state = this.state();
    if (state.revision !== input.expectedVersion) throw Error("团队预览已过期，请刷新后重试");
    const task = state.tasks.find(task => task.id === input.taskId);
    if (!task || task.currentRevision !== input.revision) throw Error("任务修订已变化");
    if (!this.options.claims) throw Error("证据复核适配器不可用");
    const contract = await this.options.claims.repair(structuredClone(state), input);
    return {version: state.revision, contract, source: contract.repairOf};
  }
  async claim(raw: unknown, actor: "user" | "agent") {
    this.ensureEnabled();
    if (raw && typeof raw === "object" && (raw as any).target === "goal") {
      const {target: _target, ...body} = raw as Record<string, unknown>, input = goalClaimInputSchema.parse(body);
      const goal = findLatestGoalSnapshot(this.job);
      if (!goal || input.objective !== goal.objective) throw Error("目标主张与当前原生目标不匹配");
      return this.serial(() => this.commit(async (draft, goalDraft) => {
        await this.options.claims?.recheck(draft);
        const next = structuredClone(goalDraft.value || createGoalCompletionClaimsState());
        const result = recordGoalCompletionClaim(next, draft, input, this.job.goalRevision || 1, actor, this.now());
        goalDraft.value = next; return result;
      }));
    }
    if (!this.options.claims) throw Error("证据核验适配器不可用");
    const input = teamClaimInputSchema.parse(raw);
    const result = await this.serial(async () => {
      if (!this.state().receipts.some(row => row.requestId === input.requestId) && this.state().revision !== input.expectedVersion) throw Error("Stale team version");
      // Persist invalidation first. If freshness changes the version, the caller
      // gets a definitive stale rejection and can retry against the new evidence.
      await this.commit(draft => this.options.claims!.recheck(draft));
      return this.commit(draft => this.options.claims!.submit(draft, input, actor));
    });
    this.wake(); return result;
  }
  async recheck() {
    if (!this.job.teamExecution || !this.options.claims) return;
    await this.serial(() => this.commit(draft => this.options.claims!.recheck(draft)));
  }
  wake() {
    this.executor?.wakeRoot?.();
    if (!this.job.teamExecution || !this.executor) return;
    this.pendingPump = true;
    if (this.pumping) return;
    this.pumping = (async () => {
      while (this.pendingPump) {
        this.pendingPump = false;
        if (!this.executor?.available()) break;
        await this.dispatch();
      }
    })().catch(error => { this.fault = error instanceof Error ? error : Error(String(error)); this.options.changed?.(); })
      .finally(() => { this.pumping = undefined; });
  }
  async drainAdmissions() {
    if (!this.job.teamExecution || !this.executor?.available()) return;
    await this.pumping;
    if (this.executor?.available()) await this.dispatch();
  }
  async dispatch() {
    if (!this.job.teamExecution || !this.executor?.available()) return;
    await this.serial(async () => {
      const executor = this.executor;
      if (!executor?.available()) return;
      if (this.options.claims) await this.commit(draft => this.options.claims!.recheck(draft));
      const {preview, candidates} = await this.evaluate(this.state());
      // Actual admission has its own fresh evaluation. A caller's preview is never trusted.
      for (const taskId of preview.executable) {
        if (this.executor !== executor || !executor.available() || this.commonGates(this.state()).length) break;
        const task = this.state().tasks.find(task => task.id === taskId)!, contract = contractOf(task), candidate = candidates.get(taskId)!;
        let scopeGates: TeamBlocker[];
        try { scopeGates = await findTeamScopeBlockers(this.job.cwd, contract.scope, this.state().tasks.flatMap(task => task.attempts)); }
        catch { continue; }
        const currentGates = [...this.options.gates(candidate), ...scopeGates];
        if (currentGates.length || dependencyBlockers(this.state(), taskId).length) continue;
        const id = randomUUID(), admissionId = randomUUID(), requestId = `dispatch:${teamFingerprint({taskId, revision: task.currentRevision, attempt: task.attempts.length + 1})}`;
        let scopeSnapshot: Awaited<ReturnType<typeof captureTeamWorkspaceSnapshot>>;
        try { scopeSnapshot = await captureTeamWorkspaceSnapshot(this.job.cwd, contract.scope); }
        catch { continue; }
        if (!executor.available() || this.commonGates(this.state()).length) break;
        if (this.options.gates(candidate).length || (this.job.subagentTeam?.agents || []).some(agent => !agent.teamTask &&
            (agent.resume || ["pendingInit", "running", "interrupting"].includes(agent.status)))) continue;
        let admitted: TeamAttempt | undefined;
        await this.commit(draft => {
          const provisional: TeamAttempt = {id, admissionId, requestId, taskId, revision: task.currentRevision, contract,
            status: "reserved", process: "not_started", scopeHeld: true, createdAt: this.now(), upstream: [], artifacts: []};
          // Resource changes during the snapshot read are a wait, not a failed execution.
          if (this.options.budget?.preview(draft, provisional, candidate).length) return;
          const result = requestTeamAttempt(draft, {requestId, expectedVersion: draft.revision, taskId, revision: task.currentRevision,
            attemptId: id, admissionId, assignment: {provider: candidate.provider, model: candidate.model, effort: candidate.effort}}, this.now());
          const attempt = result.attempt;
          attempt.agentId = candidate.id; attempt.scopeSnapshot = scopeSnapshot;
          this.options.budget?.reserve(draft, attempt, candidate);
          admitted = structuredClone(attempt);
        });
        if (!admitted) continue;
        const acceptedAttempt = admitted;
        try { await executor.start(acceptedAttempt); }
        catch (error) {
          // A failed launch is only definitely not-started when no Worker was constructed.
          await this.commit(async draft => {
            updateTeamAttempt(draft, {taskId, revision: acceptedAttempt.revision, attemptId: id}, {status: "failed", nativeOutcome: "not-started",
              process: "exited", error: error instanceof Error ? error.message : String(error)}, this.now());
            const attempt = draft.tasks.find(row => row.id === taskId)!.attempts.find(row => row.id === id)!;
            await this.options.budget?.settle(draft, attempt, candidate, true);
          });
        }
      }
    });
  }
  async starting(identity: TeamAttemptIdentity, child: Job) {
    const rejected = await this.serial(() => this.commit(async draft => {
      const task = draft.tasks.find(task => task.id === identity.taskId), attempt = task?.attempts.find(attempt => attempt.id === identity.attemptId);
      if (!task || !attempt || attempt.revision !== identity.revision) throw Error("团队任务启动授权已变化");
      if (attempt.process !== "not_started" || attempt.status !== "reserved") throw Error("Team attempt is no longer awaiting startup");
      const gates = () => [...this.commonGates(draft), ...(task.cancelledAt !== undefined
        ? [{code: "cancelled" as const, message: "Task was cancelled before startup"}] : [])];
      let blockers = gates();
      if (!blockers.length) {
        await this.options.budget?.starting(draft, attempt, child);
        // Project admission can await IO while native goal controls change.
        blockers = gates();
      }
      if (blockers.length) {
        const error = blockers.map(blocker => blocker.message).join("\n");
        updateTeamAttempt(draft, identity, {status: "failed", process: "exited", nativeOutcome: "not-started", error}, this.now());
        await this.options.budget?.settle(draft, attempt, child, true);
        this.syncAttemptUsage(draft, attempt);
        return error;
      }
      updateTeamAttempt(draft, identity, {status: "starting", process: "running"}, this.now());
    }));
    // Persist the refund and released scope before refusing Worker invocation.
    if (rejected) throw Error(rejected);
  }
  async running(identity: TeamAttemptIdentity, child?: Job) {
    await this.serial(() => this.commit(async draft => {
      const attempt = draft.tasks.find(task => task.id === identity.taskId)?.attempts.find(attempt => attempt.id === identity.attemptId);
      if (!attempt || attempt.process === "exited") return;
      if (child) await this.options.budget?.started(draft, attempt, child);
      return updateTeamAttempt(draft, identity, {status: "running", process: "running"}, this.now());
    }));
  }
  async usage(identity: TeamAttemptIdentity, child: Job) {
    await this.serial(() => this.commit(async draft => {
      const attempt = draft.tasks.find(task => task.id === identity.taskId)?.attempts.find(attempt => attempt.id === identity.attemptId);
      if (!attempt || attempt.revision !== identity.revision) return;
      await this.options.budget?.observe(draft, attempt, child);
      this.syncAttemptUsage(draft, attempt);
    }));
  }
  async completed(identity: TeamAttemptIdentity, child: Job, outcome: string, exitConfirmed: boolean, reportMessageId?: number) {
    const previous = this.job.teamExecution?.tasks.find(task => task.id === identity.taskId)?.attempts.find(attempt => attempt.id === identity.attemptId);
    if (!previous || previous.revision !== identity.revision) throw Error("Unknown completed attempt identity");
    // A late terminal callback cannot regress an already proven exit/result.
    if (previous.process === "exited" && (!exitConfirmed || previous.nativeOutcome && previous.nativeOutcome !== outcome)) return;
    if (previous.process === "exited" && previous.observation && (!reportMessageId || previous.reportMessageId === reportMessageId)) return;
    if (previous.reportMessageId && reportMessageId && previous.reportMessageId !== reportMessageId) throw Error("Attempt report identity already recorded");
    // Commit process truth and settlement first. Optional file observation must
    // never turn a positively closed process into a permanent writing lease.
    await this.serial(() => this.commit(async draft => {
      const task = draft.tasks.find(task => task.id === identity.taskId)!, attempt = task.attempts.find(attempt => attempt.id === identity.attemptId)!;
      updateTeamAttempt(draft, identity, {nativeOutcome: outcome, status: attempt.process === "exited" ? attempt.status : task.cancelledAt !== undefined ? "cancelled" : exitConfirmed ? outcome === "completed" ? "produced" : outcome === "interrupted" ? "cancelled" : "failed" : "uncertain",
        process: exitConfirmed ? "exited" : "exit_unknown", ...(reportMessageId ? {reportMessageId} : {})}, this.now());
      if (exitConfirmed && !attempt.observation) attempt.observationPending = true;
      await this.options.budget?.settle(draft, attempt, child, exitConfirmed);
      this.syncAttemptUsage(draft, attempt);
    }));
    if (!exitConfirmed) { this.wake(); return; }
    const attempt = this.state().tasks.find(task => task.id === identity.taskId)!.attempts.find(attempt => attempt.id === identity.attemptId)!;
    const diagnostics: string[] = [], previousDelivery = child.delivery;
    let delivery: import("../shared/delivery").DeliveryReport | undefined;
    if (outcome === "completed" && attempt.contract.artifacts.some(spec => spec.kind === "file" && spec.path)) {
      try {
        const checks = attempt.contract.artifacts.filter(spec => spec.kind === "file" && spec.path).map(spec => ({kind: "file" as const, path: spec.path!, label: spec.description.slice(0, 200), minBytes: 0}));
        delivery = await verifyDelivery(this.job.cwd, checks, {revision: attempt.revision, source: "automatic", turnId: child.turnId});
        if (delivery.status !== "passed") diagnostics.push("Some declared file artifacts are missing or unverified; inspect the delivery findings");
      } catch (error) { diagnostics.push(`Artifact verification unavailable: ${error instanceof Error ? error.message : String(error)}`); }
    }
    let manifest: import("../shared/team-scope").TeamChangeManifest | undefined;
    const directories: TeamReference[] = [];
    if (outcome === "completed") for (const spec of attempt.contract.artifacts.filter(row => row.kind === "directory" && row.path)) {
      const observed = await observeTeamDirectory(this.job.cwd, spec.path!);
      if (observed.status === "current" && observed.complete && observed.fingerprint) directories.push({kind: "artifact", id: spec.id,
        taskId: attempt.taskId, revision: attempt.revision, attemptId: attempt.id, path: spec.path, fingerprint: observed.fingerprint});
      else diagnostics.push(`Directory artifact ${spec.id}: ${observed.message || observed.status}`);
    }
    if (attempt.scopeSnapshot) {
      try {
        const after = await captureTeamWorkspaceSnapshot(this.job.cwd, attempt.contract.scope, {previousSnapshot: attempt.scopeSnapshot});
        manifest = buildTeamChangeManifest(attempt.scopeSnapshot, after);
      } catch (error) {
        const reason = `Post-exit workspace observation unavailable: ${error instanceof Error ? error.message : String(error)}`;
        diagnostics.push(reason);
        manifest = {version: 1, root: attempt.scopeSnapshot.root, beforeAt: attempt.scopeSnapshot.capturedAt, afterAt: this.now(),
          declared: attempt.scopeSnapshot.scope, observed: [], added: [], modified: [], deleted: [], drift: [], unverifiable: [reason], attribution: "workspace-observation"};
      }
    }
    try { await this.serial(() => this.commit(async draft => {
      const current = draft.tasks.find(task => task.id === identity.taskId)!.attempts.find(attempt => attempt.id === identity.attemptId)!;
      if (current.observation) return;
      if (delivery) {
        child.delivery = {revision: current.revision, checks: delivery.findings.map(row => row.check), reports: [...(previousDelivery?.reports || []), delivery]};
        // Reuse existing delivery records on this child; the graph keeps references only.
        current.artifacts = delivery.findings.filter(row => row.status === "passed" && row.sha256).map(row => ({
          kind: "artifact" as const, id: current.contract.artifacts.find(spec => spec.path === row.check.path)!.id,
          path: row.check.path, taskId: current.taskId, revision: current.revision, attemptId: current.id, fingerprint: row.sha256}));
      }
      current.artifacts.push(...directories);
      const report = current.reportMessageId && this.job.subagentTeam?.messages.find(row => row.id === current.reportMessageId);
      if (report && report.kind === "result" && report.agentId === current.agentId) for (const spec of current.contract.artifacts.filter(spec => spec.kind === "report")) current.artifacts.push({
        kind: "report", id: spec.id, taskId: current.taskId, revision: current.revision, attemptId: current.id, fingerprint: teamReportFingerprint(report)});
      if (manifest) current.manifest = manifest;
      current.observation = {status: diagnostics.length ? "unverified" : "complete", at: this.now(), reasons: diagnostics};
      current.observationPending = false;
      await this.options.claims?.recheck(draft);
      refreshTeamState(draft);
    })); } catch (error) { child.delivery = previousDelivery; throw error; }
    this.wake();
  }
  async budget(raw: unknown) {
    this.ensureEnabled(); const input = teamBudgetCommandSchema.parse(raw);
    if (!this.options.budget) throw Error("团队预算适配器不可用");
    const result = await this.serial(() => this.commit(draft => this.options.budget!.applyPolicy(draft, input)));
    this.wake(); return result;
  }
  private syncAttemptUsage(state: TeamExecutionState, attempt: TeamAttempt) {
    const entry = state.budget?.entries.find(row => row.attemptId === attempt.id);
    if (!entry) return;
    attempt.usage = {reportedTokens: entry.measured ? entry.reportedTokens : undefined, reliable: entry.reliable,
      measured: entry.measured, observedAt: entry.observedAt,
      durationMs: entry.startedAt === undefined ? 0 : Math.max(0, (entry.exitedAt || this.now()) - entry.startedAt)};
  }
  mainStart(attemptId: string, admissionId: string, projectAdmissionId?: string) {
    return this.nativeStart("main", this.job, attemptId, admissionId, projectAdmissionId);
  }
  legacyStart(child: Job, attemptId: string, admissionId: string) { return this.nativeStart("child", child, attemptId, admissionId); }
  private async nativeStart(role: "main" | "child", subject: Job, attemptId: string, admissionId: string, projectAdmissionId?: string) {
    if (!this.job.multiAgent && !this.job.teamExecution) return {allowed: true, reasons: [] as TeamBlocker[]};
    const baseline = structuredClone({...subject, teamExecution: undefined, subagentTeam: undefined, agents: undefined});
    if (!this.job.teamExecution) {
      this.nativeRuns.set(attemptId, {role, subject, admissionId, projectAdmissionId, baseline, started: false});
      return {allowed: true, reasons: [] as TeamBlocker[]};
    }
    return this.serial(async () => {
      const input = {role, attemptId, admissionId, projectAdmissionId, job: baseline};
      const reasons = [...this.commonGates(this.state(), role === "main"), ...this.options.budget?.previewNative(this.state(), input) || []];
      if (role === "child" && this.state().tasks.some(task => task.attempts.some(attempt => attempt.scopeHeld)))
        reasons.push({code: "scope_conflict", message: "自由文本代理未声明范围；等待结构化任务实际退出", scope: "workspace", action: "conflict"});
      if (reasons.length) return {allowed: false, reasons};
      await this.commit(async draft => {
        this.options.budget?.reserveNative(draft, input);
        await this.options.budget?.startingMain(draft, attemptId, baseline);
      });
      this.nativeRuns.set(attemptId, {role, subject, admissionId, projectAdmissionId, baseline, started: false});
      return {allowed: true, reasons};
    });
  }
  mainStarted(attemptId: string) { return this.nativeStarted(attemptId, this.job); }
  legacyStarted(attemptId: string, child: Job) { return this.nativeStarted(attemptId, child); }
  private async nativeStarted(attemptId: string, subject: Job) {
    const run = this.nativeRuns.get(attemptId); if (!run || run.subject !== subject) return; run.started = true;
    if (!this.job.teamExecution?.budget?.entries.some(entry => entry.attemptId === attemptId)) return;
    await this.serial(() => this.commit(draft => this.options.budget?.startedMain(draft, attemptId, subject)));
  }
  mainUsage(attemptId: string) { return this.nativeUsage(attemptId, this.job); }
  legacyUsage(attemptId: string, child: Job) { return this.nativeUsage(attemptId, child); }
  private async nativeUsage(attemptId: string, subject: Job) {
    const run = this.nativeRuns.get(attemptId); if (run?.subject !== subject) return; run.observed = true;
    if (!this.job.teamExecution?.budget?.entries.some(entry => entry.attemptId === attemptId)) return;
    await this.serial(() => this.commit(draft => this.options.budget?.observeMain(draft, attemptId, subject)));
  }
  mainEnd(attemptId: string, outcome: string, idle: boolean) { return this.nativeEnd(attemptId, this.job, outcome, idle); }
  legacyEnd(attemptId: string, child: Job, outcome: string, idle: boolean) { return this.nativeEnd(attemptId, child, outcome, idle); }
  private async nativeEnd(attemptId: string, subject: Job, outcome: string, idle: boolean) {
    const run = this.nativeRuns.get(attemptId); if (!run || run.subject !== subject) return;
    run.outcome = outcome; run.idle = idle;
    run.final = structuredClone({...subject, teamExecution: undefined, subagentTeam: undefined, agents: undefined});
    if (!this.job.teamExecution?.budget?.entries.some(entry => entry.attemptId === attemptId)) return;
    await this.serial(() => this.commit(draft => this.options.budget?.settleMain(draft, attemptId, subject, idle, outcome)));
    this.nativeRuns.delete(attemptId);
    this.wake();
  }
  private async recoverDraft(draft: TeamExecutionState) {
    for (const task of draft.tasks) for (const attempt of task.attempts.filter(attempt => attempt.scopeHeld || attempt.process === "exit_unknown")) {
      const agent = this.job.subagentTeam?.agents.find(agent => agent.id === attempt.agentId), child = agent?.job;
      const recorded = !!child?.completionPending && agent?.teamTask?.attemptId === attempt.id && agent.teamTask.revision === attempt.revision;
      const completed = attempt.nativeOutcome === "completed" || recorded;
      const budget = draft.budget?.entries.find(entry => entry.attemptId === attempt.id);
      // No durable child acceptance can precede Worker construction in this protocol.
      const neverStarted = !agent && !!budget && !budget.startedAt && !budget.measured;
      if (neverStarted && budget) budget.process = "reserved";
      updateTeamAttempt(draft, {taskId: task.id, revision: attempt.revision, attemptId: attempt.id}, {
        process: "exited", nativeOutcome: completed ? "completed" : neverStarted ? "not-started" : attempt.nativeOutcome,
        status: completed ? "produced" : neverStarted ? "failed" : "uncertain",
        error: completed ? undefined : neverStarted ? "原尝试尚未交给 Worker；可显式重试" : "原进程已确认退出；结果未确认，需要读取报告并明确重试",
      }, this.now());
      if (completed && !attempt.observation) attempt.observationPending = true;
      const subject: Job = child || {...this.job, id: attempt.agentId || budget?.jobId || attempt.id, provider: attempt.provider,
        model: attempt.model || this.job.model, effort: attempt.effort || "", tokenUsage: undefined, threadId: undefined, teamExecution: undefined, subagentTeam: undefined};
      if (budget) await this.options.budget?.settle(draft, attempt, subject, true);
      this.syncAttemptUsage(draft, attempt);
    }
    // Main and legacy free-text native executions share this ledger, without
    // inventing logical tasks for independent existing children.
    for (const entry of draft.budget?.entries.filter(entry => entry.process !== "exited") || []) {
      const subject = entry.role === "main" ? this.job : this.job.subagentTeam?.agents.find(agent => agent.id === entry.jobId)?.job;
      await this.options.budget?.settleMain(draft, entry.attemptId, subject || {...this.job, id: entry.jobId, cwd: entry.cwd,
        projectCwd: entry.projectCwd, tokenUsage: undefined, teamExecution: undefined, subagentTeam: undefined}, true, entry.outcome || "unknown");
    }
    delete draft.recoveryIssue;
    await this.options.claims?.recheck(draft); refreshTeamState(draft);
  }
  private async finishRecoveredObservations() {
    const pending = this.state().tasks.flatMap(task => task.attempts.filter(attempt => attempt.process === "exited" &&
      attempt.nativeOutcome === "completed" && !attempt.observation).map(attempt => ({taskId: task.id, attemptId: attempt.id, revision: attempt.revision})));
    for (const identity of pending) {
      const attempt = this.state().tasks.find(task => task.id === identity.taskId)!.attempts.find(attempt => attempt.id === identity.attemptId)!;
      const team = this.job.subagentTeam, agent = team?.agents.find(agent => agent.id === attempt.agentId && agent.teamTask?.attemptId === attempt.id);
      if (!team || !agent) continue;
      let reportId = attempt.reportMessageId || team.messages.find(message => message.agentId === agent.id && message.kind === "result")?.id;
      if (!reportId) {
        await this.serial(async () => {
          const messages = team.messages, sequence = team.sequence;
          reportId = sequence + 1;
          team.sequence = reportId;
          team.messages = [...messages, {id: reportId, agentId: agent.id, name: agent.name, kind: "result",
            text: (agent.message || "子代理原始完成回执已恢复；未返回文本报告").slice(0, 50000), at: agent.job.completion?.finishedAt || this.now()}];
          try { await this.commit(draft => {
            draft.tasks.find(task => task.id === identity.taskId)!.attempts.find(attempt => attempt.id === identity.attemptId)!.reportMessageId = reportId;
            draft.revision++;
          }); } catch(error) { team.messages = messages; team.sequence = sequence; throw error; }
        });
      }
      await this.completed(identity, agent.job, "completed", true, reportId);
    }
  }
  async confirmRecovery() {
    if (!this.job.teamExecution) return;
    await this.serial(async () => {
      const previousFault = this.fault; this.fault = undefined;
      try { await this.commit(draft => this.recoverDraft(draft)); }
      catch(error) { this.fault = previousFault; throw error; }
    });
    await this.finishRecoveredObservations();
  }
}
