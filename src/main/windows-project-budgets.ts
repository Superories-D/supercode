import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicWrite } from "../core/store";
import { teamProjectCounter } from "../core/team-budget";
import { projectKey } from "../shared/dispatch";
import type { Job } from "../shared/types";
import type { WindowsProjectProfile } from "../shared/windows-workbench";
import { projectBudgetsStateSchema, projectBudgetPreviewSchema, projectBudgetSaveSchema, projectBudgetPeriodCommandSchema, projectBudgetOverrideCommandSchema,
  type ProjectBudgetPolicy, type ProjectBudgetPeriod, type ProjectBudgetMetric, type ProjectBudgetGate, type ProjectBudgetGateCode,
  type ProjectBudgetsState, type ProjectBudgetsView, type ProjectBudgetPreview, type WindowsBudgetHooks } from "../shared/windows-project-budgets";
import { workbenchFingerprint } from "./windows-workbench-store";
import { WindowsUncertainWrite, writeWindowsJson, writeWindowsBackup } from "./windows-durable-json";

const hash = workbenchFingerprint, MAX_BYTES = 64 * 1024 * 1024;
const knownTokens = (job: Job) => Number.isSafeInteger(job.tokenUsage?.totalTokens) && job.tokenUsage!.totalTokens >= 0 ? job.tokenUsage!.totalTokens : undefined;
const overlaps = (a: string, b: string) => { const left = projectKey(a, "win32"), right = projectKey(b, "win32"); return left === right || left.startsWith(right + "/") || right.startsWith(left + "/"); };
const messages: Record<ProjectBudgetGateCode, string> = { unavailable: "项目预算记录尚未就绪，未允许新的调度", capacity: "项目执行容量已满，等待同目录活动工作安全结束", attempts: "已达到本期记录的启动尝试上限", tokens: "已达到本期已报告 Token 阈值", unmeasured: "本期仍有无法完整计量的 Token 用量，需要核对或明确例外" };

export class WindowsProjectBudgets {
  private state: ProjectBudgetsState = { version: 1, revision: 0, policies: [], periods: [], attempts: [], overrides: [], audits: [], receipts: [] };
  private loaded?: Promise<void>; private ready = false; private closing = false; private issue?: string; private uncertain?: Error;
  private chain: Promise<unknown> = Promise.resolve(); private stamp?: string; private lastGood?: string;
  private resolved = new Map<string, string>(); private previews = new Map<string, ProjectBudgetPreview>();
  readonly hooks: WindowsBudgetHooks;
  constructor(private options: { root: string; projects: () => WindowsProjectProfile[]; jobs: () => Job[]; activeJobs: () => Job[];
    acquireLease: (cwd: string, ownerId: string) => Promise<() => void | Promise<void>>; platform?: NodeJS.Platform; now?: () => number; write?: typeof atomicWrite; changed?: () => void }) {
    this.hooks = { gate: (job, active, existingId) => this.gate(job, active, existingId), reserve: (job, active, stableId, baseline) => this.reserve(job, active, stableId, baseline), started: id => this.started(id), usage: (id, job, observation) => this.usage(id, job, observation), finished: (id, outcome, idle) => this.finished(id, outcome, idle) };
  }
  private get file() { return path.join(this.options.root, "windows-project-budgets.json"); }
  private now() { return (this.options.now ?? Date.now)(); }
  private notify() { try { this.options.changed?.(); } catch {} }
  private async fileStamp() { try { const stat = await fs.lstat(this.file); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) throw Error("项目预算文件不是容量范围内的普通文件"); return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; } }
  async load() {
    if ((this.options.platform ?? process.platform) !== "win32") throw Error("项目预算仅在 Windows 可用");
    this.loaded ??= (async () => {
      try {
        const stamp = await this.fileStamp(); if (stamp) {
          const bytes = await fs.readFile(this.file); if (await this.fileStamp() !== stamp || bytes.length > MAX_BYTES) throw Error("changed");
          const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes), state = projectBudgetsStateSchema.parse(JSON.parse(raw));
          if (new Set(state.policies.map(value => value.projectId)).size !== state.policies.length || new Set(state.periods.map(value => value.id)).size !== state.periods.length || new Set(state.attempts.map(value => value.id)).size !== state.attempts.length || new Set(state.overrides.map(value => value.id)).size !== state.overrides.length || new Set(state.receipts.map(value => value.requestId)).size !== state.receipts.length) throw Error("duplicate");
          for (const policy of state.policies) if (!state.periods.some(period => period.id === policy.periodId && period.projectId === policy.projectId && period.endedAt === undefined)) throw Error("current period");
          for (const period of state.periods) if (new Set(period.usage.map(value => value.jobId)).size !== period.usage.length) throw Error("duplicate usage");
          for (const attempt of state.attempts) if (!state.periods.some(period => period.id === attempt.periodId && period.projectId === attempt.projectId) || attempt.overrideId && !state.overrides.some(override => override.id === attempt.overrideId && override.usedBy === attempt.admissionId && override.jobId === attempt.jobId && override.projectId === attempt.projectId)) throw Error("attempt relation");
          this.state = state; this.stamp = stamp; this.lastGood = raw;
        }
        this.ready = true;
      } catch (error) { this.issue = "项目预算记录无法校验，原文件已保留；新的调度保持阻塞"; throw Error(this.issue, { cause: error }); }
    })(); return this.loaded;
  }
  private queue<T>(action: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(Error("项目预算服务正在关闭"));
    const pending = this.chain.catch(() => {}).then(async () => { await this.load(); if (this.uncertain) throw this.uncertain; return action(); }); this.chain = pending; return pending;
  }
  private async commit(next: ProjectBudgetsState) {
    if (this.uncertain) throw this.uncertain;
    if (await this.fileStamp() !== this.stamp) { this.issue = "项目预算文件已被其他进程修改，请重新打开客户端核对"; throw Error(this.issue); }
    const parsed = projectBudgetsStateSchema.parse(next), raw = JSON.stringify(parsed); if (Buffer.byteLength(raw) > MAX_BYTES) { this.issue = "项目预算记录达到容量上限，新的调度保持阻塞"; throw Error(this.issue); }
    try {
      if (this.lastGood !== undefined) await writeWindowsBackup(this.file + ".previous", this.lastGood, this.options.write);
      await writeWindowsJson(this.file, raw, this.lastGood, this.options.write); this.stamp = await this.fileStamp();
    } catch (error) { if (error instanceof WindowsUncertainWrite) this.uncertain = error; this.issue = error instanceof Error ? error.message : "项目预算保存失败"; throw error; }
    this.state = parsed; this.lastGood = raw; this.issue = undefined; this.notify();
  }
  private expect(expected: number) { if (expected !== this.state.revision) throw Error("项目预算已有新记录，请刷新后重新确认"); }
  private known(kind: ProjectBudgetsState["receipts"][number]["kind"], value: { requestId: string }) {
    const receipt = this.state.receipts.find(receipt => receipt.requestId === value.requestId);
    if (receipt && (receipt.kind !== kind || receipt.fingerprint !== hash(value))) throw Error("项目预算请求编号已用于其他内容"); return receipt;
  }
  private rootFor(cwd: string) { return this.resolved.get(cwd) ?? cwd; }
  private matches(policy: ProjectBudgetPolicy, job: Job) { return policy.roots.some(root => overlaps(root, this.rootFor(job.cwd)) || !!job.projectCwd && overlaps(root, this.rootFor(job.projectCwd))); }
  private async resolveJob(job: Job) { for (const cwd of new Set([job.cwd, job.projectCwd].filter((cwd): cwd is string => !!cwd))) this.resolved.set(cwd, await fs.realpath(cwd)); }
  private usageBaseline(job: Job, supplied?: {cumulativeTokens?: number; reliable: boolean}): ProjectBudgetPeriod["usage"][number] {
    const observation = supplied || (job.teamExecution && teamProjectCounter(job.teamExecution, job.id, true));
    const value = observation ? observation.cumulativeTokens : knownTokens(job), known = value !== undefined || !observation && !job.threadId;
    return {jobId: job.id, baseline: value ?? 0, baselineKnown: known, last: value ?? 0, reported: 0, unreliable: !known || observation?.reliable === false};
  }
  private metric(policy: ProjectBudgetPolicy, active: Job[] = this.options.activeJobs(), state = this.state): ProjectBudgetMetric {
    const attempts = state.attempts.filter(attempt => attempt.projectId === policy.projectId && attempt.periodId === policy.periodId && attempt.outcome !== "not-started"), period = state.periods.find(period => period.id === policy.periodId)!;
    const activeIds = new Set(active.filter(job => this.matches(policy, job)).map(job => job.id));
    for (const job of this.options.jobs()) if ((job.recoveryRequired || job.completionPending) && this.matches(policy, job)) activeIds.add(job.id);
    const reservations = new Set(attempts.filter(attempt => !attempt.idleConfirmed).map(attempt => attempt.jobId));
    return { projectId: policy.projectId, periodId: policy.periodId, attempts: attempts.length, confirmedStarts: attempts.filter(attempt => attempt.startedAt !== undefined).length, unconfirmedStarts: attempts.filter(attempt => attempt.startedAt === undefined).length,
      openReservations: reservations.size, reportedTokens: period.usage.reduce((sum, usage) => sum + usage.reported, 0), unmeasuredAttempts: attempts.filter(attempt => !attempt.tokenReported).length,
      resetCounters: period.usage.filter(usage => usage.unreliable).length, active: new Set([...activeIds, ...reservations]).size };
  }
  private rawGates(policy: ProjectBudgetPolicy, active: Job[], state = this.state, existingAdmissionId?: string): ProjectBudgetGate[] {
    const metric = this.metric(policy, active, state), codes: ProjectBudgetGateCode[] = [];
    const own = existingAdmissionId && state.attempts.find(attempt => attempt.admissionId === existingAdmissionId &&
      attempt.projectId === policy.projectId && attempt.periodId === policy.periodId && !attempt.idleConfirmed);
    if (own) {
      metric.active = Math.max(0, metric.active - 1);
      metric.attempts = Math.max(0, metric.attempts - 1);
      // Preparation has no actual spend yet. After a confirmed native start,
      // absent usage remains unknown even when reusing the outer admission.
      if (!own.tokenReported && own.startedAt === undefined) metric.unmeasuredAttempts = Math.max(0, metric.unmeasuredAttempts - 1);
    }
    if (metric.active >= policy.rules.capacity) codes.push("capacity");
    if (policy.rules.maxAttempts !== undefined && metric.attempts >= policy.rules.maxAttempts) codes.push("attempts");
    if (policy.rules.maxReportedTokens !== undefined) {
      if (metric.reportedTokens >= policy.rules.maxReportedTokens) codes.push("tokens");
      if (policy.rules.unknownTokens === "block" && (metric.unmeasuredAttempts || metric.resetCounters)) codes.push("unmeasured");
    }
    return codes.map(code => ({ projectId: policy.projectId, code, message: messages[code] }));
  }
  gate(job: Job, active: Job[], existingAdmissionId?: string): ProjectBudgetGate[] {
    if (!this.ready || this.issue || this.uncertain || this.closing) return [{ projectId: "", code: "unavailable", message: this.issue ?? messages.unavailable }];
    return this.state.policies.filter(policy => policy.rules.enabled && this.matches(policy, job)).flatMap(policy => {
      const permit = this.state.overrides.find(override => override.projectId === policy.projectId && override.jobId === job.id && override.policyRevision === policy.revision && !override.usedBy && override.expiresAt > this.now());
      const existing = existingAdmissionId && this.state.attempts.some(attempt => attempt.admissionId === existingAdmissionId && attempt.jobId === job.id && !attempt.idleConfirmed)
        ? existingAdmissionId : undefined;
      return this.rawGates(policy, active, this.state, existing).filter(gate => gate.code === "capacity" || !permit?.codes.includes(gate.code as "attempts" | "tokens" | "unmeasured"));
    });
  }
  private async view(): Promise<ProjectBudgetsView> {
    const active = this.options.activeJobs(), jobs = this.options.jobs();
    return { ...structuredClone(this.state), metrics: this.state.policies.map(policy => this.metric(policy, active)), gates: jobs.filter(job => !["completed", "cancelled"].includes(job.state)).map(job => ({ jobId: job.id, title: job.title, reasons: this.gate(job, active) })).filter(row => row.reasons.length), issue: this.issue ?? this.uncertain?.message };
  }
  async read() { await this.chain.catch(() => {}); await this.load(); for (const job of [...this.options.activeJobs(), ...this.options.jobs().filter(job => ["queued", "waiting", "paused", "needs_attention"].includes(job.state))]) await this.resolveJob(job).catch(() => {}); return this.view(); }
  preview(value: unknown) {
    const input = projectBudgetPreviewSchema.parse(value);
    return this.queue(async () => {
      const project = this.options.projects().find(project => project.id === input.projectId && !project.archivedAt); if (!project) throw Error("项目不存在或已经归档");
      const cwd = await fs.realpath(project.cwd), existing = this.state.policies.find(policy => policy.projectId === project.id), now = this.now();
      const policy: ProjectBudgetPolicy = existing ? { ...existing, roots: [...new Set([...existing.roots, cwd])], rules: input.rules } : { projectId: project.id, projectRevision: project.revision, revision: 0, name: project.name, roots: [cwd], rules: input.rules, periodId: randomUUID(), createdAt: now, updatedAt: now };
      const jobs = this.options.jobs(), active = this.options.activeJobs(); for (const job of [...jobs, ...active]) await this.resolveJob(job).catch(() => {});
      const previewState = existing ? this.state : { ...this.state, periods: [...this.state.periods, { id: policy.periodId, projectId: policy.projectId, startedAt: now, note: "Preview", usage: jobs.filter(job => this.matches(policy, job)).map(job => this.usageBaseline(job)) }] };
      const preview: ProjectBudgetPreview = { id: randomUUID(), expiresAt: now + 10 * 60_000, revision: this.state.revision, projectId: project.id, projectRevision: project.revision, name: project.name, cwd, rules: input.rules,
        current: existing ? this.metric(existing, active) : undefined,
        affected: input.rules.enabled ? jobs.filter(job => this.matches(policy, job) && !["completed", "cancelled"].includes(job.state)).map(job => ({ jobId: job.id, title: job.title, codes: this.rawGates(policy, active, previewState).map(gate => gate.code) })).filter(row => row.codes.length) : [] };
      this.previews.set(preview.id, preview); while (this.previews.size > 10) this.previews.delete(this.previews.keys().next().value!); return structuredClone(preview);
    });
  }
  async save(value: unknown) {
    const input = projectBudgetSaveSchema.parse(value);
    await this.load();
    const proposed = this.previews.get(input.previewId), previous = proposed && this.state.policies.find(policy => policy.projectId === proposed.projectId);
    // A newly accounted directory must be idle before its baseline is taken;
    // an already-running worker has no reservation in this ledger. Acquire
    // before the write queue so an in-flight dispatch can finish its reserve.
    const extending = !this.known("save", input) && proposed && !previous?.roots.some(root => projectKey(root, "win32") === projectKey(proposed.cwd, "win32"));
    const release = extending ? await this.options.acquireLease(proposed.cwd, `budget-baseline-${randomUUID()}`) : undefined;
    try { return await this.queue(async () => {
      if (this.known("save", input)) return this.view(); this.expect(input.expectedRevision);
      const preview = this.previews.get(input.previewId); if (!preview || preview.expiresAt < this.now() || preview.revision !== input.expectedRevision) throw Error("项目预算预览已过期，请重新检查");
      const project = this.options.projects().find(project => project.id === preview.projectId && !project.archivedAt); if (!project || project.revision !== preview.projectRevision || await fs.realpath(project.cwd) !== preview.cwd) throw Error("项目目录或约定已变化，请重新预览预算");
      const next = structuredClone(this.state), now = this.now(); let policy = next.policies.find(policy => policy.projectId === project.id);
      if (policy) { policy.rules = preview.rules; policy.roots = [...new Set([...policy.roots, preview.cwd])]; policy.name = project.name; policy.projectRevision = project.revision; policy.revision++; policy.updatedAt = now; }
      else {
        const periodId = randomUUID(); policy = { projectId: project.id, projectRevision: project.revision, revision: 1, name: project.name, roots: [preview.cwd], rules: preview.rules, periodId, createdAt: now, updatedAt: now }; next.policies.push(policy);
        next.periods.push({ id: periodId, projectId: project.id, startedAt: now, note: input.note, usage: this.options.jobs().filter(job => this.matches(policy!, job)).map(job => this.usageBaseline(job)) });
      }
      next.audits.push({ id: randomUUID(), projectId: project.id, at: now, kind: "rules", note: input.note, rules: preview.rules, periodId: policy.periodId }); next.receipts.push({ requestId: input.requestId, fingerprint: hash(input), kind: "save", targetId: project.id }); next.revision++;
      await this.commit(next); this.previews.delete(preview.id); return this.view();
    }); } finally { await release?.(); }
  }
  reserve(job: Job, active: Job[], stableAdmissionId?: string, baseline?: {cumulativeTokens?: number; reliable: boolean}) {
    const snapshot = structuredClone(job), activeSnapshot = structuredClone(active);
    return this.queue(async () => {
      if (stableAdmissionId !== undefined) {
        if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(stableAdmissionId)) throw Error("项目预算稳定启动编号必须是 UUID");
        const existing = this.state.attempts.filter(attempt => attempt.admissionId === stableAdmissionId);
        if (existing.length) {
          await this.resolveJob(snapshot);
          if (existing.some(attempt => attempt.jobId !== snapshot.id || attempt.cwd !== this.rootFor(snapshot.cwd))) throw Error("项目预算启动编号已用于其他任务或目录");
          if (existing.some(attempt => attempt.idleConfirmed)) throw Error("项目预算启动编号已经结束，不能用于新的执行");
          return stableAdmissionId;
        }
      }
      if (!this.state.policies.length) return undefined;
      await this.resolveJob(snapshot); for (const current of activeSnapshot) await this.resolveJob(current);
      const gates = this.gate(snapshot, activeSnapshot); if (gates.length) throw Error(gates.map(gate => gate.message).join("\n"));
      const policies = this.state.policies.filter(policy => this.matches(policy, snapshot)); if (!policies.length) return undefined;
      const next = structuredClone(this.state), admissionId = stableAdmissionId ?? randomUUID(), now = this.now();
      for (const policy of policies) {
        const raw = policy.rules.enabled ? this.rawGates(policy, activeSnapshot) : [], permit = raw.length ? next.overrides.find(override => override.projectId === policy.projectId && override.jobId === snapshot.id && override.policyRevision === policy.revision && !override.usedBy && override.expiresAt > now) : undefined;
        if (permit) permit.usedBy = admissionId;
        next.attempts.push({ id: randomUUID(), admissionId, projectId: policy.projectId, periodId: policy.periodId, policyRevision: policy.revision, jobId: snapshot.id, runId: snapshot.windowsPlan?.runId, title: snapshot.title, cwd: this.rootFor(snapshot.cwd), reservedAt: now, tokenReported: false, idleConfirmed: false, overrideId: permit?.id });
        const period = next.periods.find(period => period.id === policy.periodId)!; if (!period.usage.some(usage => usage.jobId === snapshot.id)) period.usage.push(this.usageBaseline(snapshot, baseline));
      }
      next.revision++; await this.commit(next); return admissionId;
    });
  }
  started(admissionId: string) { return this.queue(async () => { const next = structuredClone(this.state), attempts = next.attempts.filter(attempt => attempt.admissionId === admissionId); if (!attempts.length) throw Error("项目启动记录不存在"); if (attempts.every(attempt => attempt.startedAt !== undefined)) return; for (const attempt of attempts) attempt.startedAt ??= this.now(); next.revision++; await this.commit(next); }); }
  usage(admissionId: string, job: Job, observation?: {cumulativeTokens?: number; reliable: boolean}) {
    const observed = observation ? observation.cumulativeTokens : knownTokens(job);
    if (observed !== undefined && (!Number.isSafeInteger(observed) || observed < 0)) return Promise.reject(Error("项目用量不是有效的累计 Token 计数"));
    return this.queue(async () => {
      const next = structuredClone(this.state), attempts = next.attempts.filter(attempt => attempt.admissionId === admissionId && attempt.jobId === job.id); if (!attempts.length) throw Error("项目用量缺少原启动记录");
      let changed = false;
      for (const attempt of attempts) {
        const usage = next.periods.find(period => period.id === attempt.periodId)!.usage.find(usage => usage.jobId === job.id)!;
        if (observation?.reliable === false && !usage.unreliable) { usage.unreliable = true; changed = true; }
        if (observed === undefined) { if (!usage.unreliable) { usage.unreliable = true; changed = true; } continue; }
        if (!attempt.tokenReported) { attempt.tokenReported = true; changed = true; }
        if (!usage.baselineKnown) { usage.baseline = observed; usage.last = observed; usage.baselineKnown = true; usage.unreliable = true; changed = true; }
        else if (observed !== usage.last) {
          if (observed < usage.last) usage.unreliable = true;
          // Retain the high-water mark: a lower/replayed counter cannot be
          // distinguished from a reset. Only growth above that mark adds to
          // the known lower bound; the missing reset segment stays unknown.
          else { usage.reported += observed - usage.last; usage.last = observed; }
          changed = true;
        }
        if (changed) usage.observedAt = this.now();
      }
      if (changed) { next.revision++; await this.commit(next); }
    });
  }
  finished(admissionId: string, outcome: string, idleConfirmed: boolean) { return this.queue(async () => {
    const next = structuredClone(this.state), attempts = next.attempts.filter(attempt => attempt.admissionId === admissionId); if (!attempts.length) throw Error("项目结束记录不存在");
    if (attempts.every(attempt => attempt.idleConfirmed)) return;
    for (const attempt of attempts) { attempt.outcome = outcome.slice(0, 80); if (idleConfirmed) { attempt.idleConfirmed = true; attempt.finishedAt = this.now(); } }
    next.revision++; await this.commit(next);
  }); }
  override(value: unknown) {
    const input = projectBudgetOverrideCommandSchema.parse(value);
    return this.queue(async () => {
      if (this.known("override", input)) return this.view(); this.expect(input.expectedRevision);
      const policy = this.state.policies.find(policy => policy.projectId === input.projectId && policy.rules.enabled), job = this.options.jobs().find(job => job.id === input.jobId);
      if (!policy || policy.revision !== input.policyRevision || !job || ["completed", "cancelled"].includes(job.state)) throw Error("例外对应的项目规则或任务已变化");
      await this.resolveJob(job); if (!this.matches(policy, job)) throw Error("该任务不在项目预算范围内");
      const codes = this.rawGates(policy, this.options.activeJobs()).map(gate => gate.code).filter((code): code is "attempts" | "tokens" | "unmeasured" => ["attempts", "tokens", "unmeasured"].includes(code));
      if (!codes.length) throw Error("该任务当前没有可例外处理的预算阈值阻塞");
      const next = structuredClone(this.state), now = this.now(), overrideId = randomUUID();
      if (next.overrides.some(override => override.projectId === policy.projectId && override.jobId === job.id && override.policyRevision === policy.revision && !override.usedBy && override.expiresAt > now)) throw Error("该任务已有尚未使用的单次例外");
      next.overrides.push({ id: overrideId, projectId: policy.projectId, jobId: job.id, policyRevision: policy.revision, createdAt: now, expiresAt: now + input.minutes * 60_000, reason: input.reason, codes });
      next.audits.push({ id: randomUUID(), projectId: policy.projectId, at: now, kind: "override", note: input.reason, overrideId }); next.receipts.push({ requestId: input.requestId, fingerprint: hash(input), kind: "override", targetId: overrideId }); next.revision++; await this.commit(next); return this.view();
    });
  }
  private async quietChange(value: unknown, kind: "period" | "reconcile") {
    const input = projectBudgetPeriodCommandSchema.parse(value); await this.load();
    const known = this.known(kind, input); if (known) return this.read();
    const policy = this.state.policies.find(policy => policy.projectId === input.projectId); if (!policy) throw Error("项目预算规则不存在");
    // Acquire Scheduler maintenance before taking the budget write queue. A
    // tick awaiting reserve must never deadlock with a reset awaiting tick.
    const releases: Array<() => void | Promise<void>> = [];
    try {
      const roots = policy.roots.filter(root => !policy.roots.some(parent => projectKey(parent, "win32") !== projectKey(root, "win32") && projectKey(root, "win32").startsWith(projectKey(parent, "win32") + "/")));
      for (const root of roots) releases.push(await this.options.acquireLease(root, `budget-${kind}-${randomUUID()}`));
      return await this.queue(async () => {
        if (this.known(kind, input)) return this.view(); this.expect(input.expectedRevision);
        const current = this.state.policies.find(value => value.projectId === input.projectId)!;
        const metric = this.metric(current); if (kind === "period" && (metric.unconfirmedStarts || metric.unmeasuredAttempts || metric.resetCounters) && !input.acknowledgeUnknown) throw Error("本期含未确认或无法计量记录，请明确确认保留这些历史事实再开始新周期");
        const next = structuredClone(this.state), now = this.now(), target = next.policies.find(value => value.projectId === input.projectId)!;
        for (const attempt of next.attempts.filter(attempt => attempt.projectId === target.projectId && !attempt.idleConfirmed)) { attempt.idleConfirmed = true; attempt.finishedAt = now; attempt.outcome = "interrupted-reconciled"; }
        if (kind === "period") {
          next.periods.find(period => period.id === target.periodId)!.endedAt = now; target.periodId = randomUUID(); target.revision++; target.updatedAt = now;
          next.periods.push({ id: target.periodId, projectId: target.projectId, startedAt: now, note: input.note, usage: this.options.jobs().filter(job => this.matches(target, job)).map(job => this.usageBaseline(job)) });
        }
        next.audits.push({ id: randomUUID(), projectId: target.projectId, at: now, kind, note: input.note, periodId: target.periodId }); next.receipts.push({ requestId: input.requestId, fingerprint: hash(input), kind, targetId: target.periodId }); next.revision++; await this.commit(next); return this.view();
      });
    } finally { for (const release of releases.reverse()) await release(); }
  }
  resetPeriod(value: unknown) { return this.quietChange(value, "period"); }
  reconcile(value: unknown) { return this.quietChange(value, "reconcile"); }
  async shutdown() { this.closing = true; await Promise.allSettled([this.chain, this.loaded]); }
}
