import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Project } from "../core/desktop";
import type { Scheduler } from "../core/scheduler";
import type { atomicWrite } from "../core/store";
import { verifyDelivery } from "../core/delivery";
import { deliveryAccepted, type DeliveryCheck, type DeliveryReport } from "../shared/delivery";
import { newJobInputSchema } from "../shared/new-job";
import { dependencyBlockers } from "../shared/task-dependencies";
import type { Job, NewJob } from "../shared/types";
import {
  windowsProjectCreateSchema, windowsProjectPatchSchema, windowsProjectRelocateSchema,
  windowsWorkItemCreateSchema, windowsWorkItemPatchSchema, windowsWorkItemArchiveSchema,
  windowsPrepareRunSchema, windowsRunCommandSchema, windowsGateApproveSchema,
  windowsReviewSubmitSchema, windowsDecisionAddSchema, windowsWorkItemContentSchema,
  windowsPlanDependencies, windowsPlanBindingSchema, windowsStagePrompt,
  type WindowsWorkItem, type WindowsWorkRun, type WindowsProjectProfile,
  type WindowsRunFrozen, type WindowsWorkbenchView, type WindowsWorkItemView,
  type WindowsRunView, type WindowsCriterion,
} from "../shared/windows-workbench";
import { WindowsWorkbenchStore, workbenchFingerprint } from "./windows-workbench-store";

export interface WindowsWorkbenchOptions {
  root: string;
  scheduler: Scheduler;
  platform?: NodeJS.Platform;
  legacyProjects?: () => Project[];
  resolveContext?: (ids: string[], projectId: string) => Promise<string>;
  validateReviewEvidence?: (run: WindowsWorkRun, evidence: { id: string; sha256: string }[]) => Promise<void>;
  withProjectOpen?: <T>(projectId: string, action: () => Promise<T>) => Promise<T>;
  changed?: () => void;
  write?: typeof atomicWrite;
  now?: () => number;
}
const activeStates = ["preparing", "running", "pausing", "rotating", "watching"];
const unsettled = (job: Job) => !!job.recoveryRequired || !!job.completionPending || activeStates.includes(job.state) || ["queued", "waiting"].includes(job.state);
class EvidenceChanged extends Error {
  constructor(readonly jobs: { id: string; revision: number; reportId: string }[]) { super("交付文件已变化或无法重新核验，请重新检查后再审阅"); }
}
function itemContent(item: WindowsWorkItem) {
  const { projectId, title, brief, scope, exclusions, criteria, steps, contextPackIds, priority, dueAt } = item;
  return windowsWorkItemContentSchema.parse({ projectId, title, brief, scope, exclusions, criteria, steps, contextPackIds, priority, dueAt });
}
const checkList = (criteria: WindowsCriterion[]): DeliveryCheck[] => criteria.filter((criterion): criterion is Extract<WindowsCriterion, { kind: "delivery" }> => criterion.kind === "delivery" && criterion.required).map(criterion => criterion.deliveryCheck);

/** Windows-only coordination. Scheduler remains the authority for processes and task execution. */
export class WindowsWorkbench {
  readonly store: WindowsWorkbenchStore;
  private chain: Promise<unknown> = Promise.resolve();
  private loading?: Promise<void>;
  private loaded = false;
  private closing = false;
  constructor(private options: WindowsWorkbenchOptions) {
    this.store = new WindowsWorkbenchStore(options.root, options);
  }
  private get scheduler() { return this.options.scheduler; }
  private withProjectOpen<T>(projectId: string, action: () => Promise<T>): Promise<T> {
    return this.options.withProjectOpen ? this.options.withProjectOpen(projectId, action) : action();
  }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(Error("目标工作域正在关闭"));
    const next = this.chain.catch(() => {}).then(async () => { await this.load(); return work(); });
    this.chain = next; return next;
  }
  async load() {
    if (this.loaded) { await this.store.load(); return; }
    if (this.loading) return this.loading;
    const pending = (async () => {
      await this.store.load();
      // Finish already-authorized admissions, always using their frozen
      // request and paused jobs. Loading never releases execution gates.
      for (const item of this.store.read().items) for (const run of item.runs) if (run.state === "admitting") {
        try { await this.admit(item.id, run); }
        catch { await this.store.recordAdmissionIssue(item.id, run.id).catch(() => {}); }
      }
      this.loaded = true;
    })();
    this.loading = pending;
    try { await pending; } finally { if (this.loading === pending) this.loading = undefined; }
  }
  private projectById(id: string) {
    const project = this.store.read().projects.find(project => project.id === id);
    if (!project) throw Error("项目配置不存在"); return project;
  }
  private itemById(id: string) {
    const item = this.store.read().items.find(item => item.id === id);
    if (!item) throw Error("目标不存在"); return item;
  }
  private runById(item: WindowsWorkItem, id: string) {
    const run = item.runs.find(run => run.id === id);
    if (!run) throw Error("目标运行不存在"); return run;
  }
  private jobsFor(run: WindowsWorkRun): Array<Job | undefined> {
    return run.frozen.item.steps.map(step => {
      const link = run.jobs.find(link => link.stepId === step.id);
      const job = this.scheduler.store.data.jobs.find(job => job.id === link?.jobId);
      const binding = windowsPlanBindingSchema.safeParse(job?.windowsPlan);
      return job && binding.success && binding.data.runId === run.id && binding.data.requestId === run.requestId && binding.data.stepId === step.id ? job : undefined;
    });
  }
  private evidence(run: WindowsWorkRun, jobs: Array<Job | undefined>): string {
    return workbenchFingerprint({ run: run.fingerprint, jobs: jobs.map(job => job ? {
      id: job.id, state: job.state, completion: job.completion, turnId: job.turnId,
      delivery: job.delivery, recoveryRequired: !!job.recoveryRequired,
      completionPending: !!job.completionPending, queueRevision: job.queueRevision || 0,
      prompt: job.prompt, dependencies: job.dependsOn,
    } : null) });
  }
  private runView(item: WindowsWorkItem, project: WindowsProjectProfile, run: WindowsWorkRun, supplied?: Job[]): WindowsRunView {
    const jobs = supplied ? run.frozen.item.steps.map(step => supplied.find(job => job.windowsPlan?.stepId === step.id)) : this.jobsFor(run);
    const blockers: WindowsRunView["blockers"] = [];
    const archived = item.archivedAt !== undefined || project.archivedAt !== undefined;
    if (archived) blockers.push({ code: "archived", message: "项目或目标已归档，请先恢复后再开始新操作" });
    if (run.state === "admitting" || run.jobs.length !== run.frozen.item.steps.length) blockers.push({ code: "admission", message: run.admissionIssue || "正在恢复同一计划的任务关联" });
    const ready = !blockers.some(blocker => blocker.code === "admission");
    if (ready) for (const [index, job] of jobs.entries()) {
      const step = run.frozen.item.steps[index];
      if (!job) { blockers.push({ code: "missing-job", stepId: step.id, message: "关联的阶段任务缺失或身份已变化" }); continue; }
      if (job.windowsPlan?.gate === "approval-before-start" && !job.windowsPlan.approved) blockers.push({ code: "gate", stepId: step.id, message: "此阶段等待人工放行" });
      if (job.recoveryRequired || job.completionPending) blockers.push({ code: "recovery", stepId: step.id, message: "请先完成原任务的进程恢复" });
      if (job.delivery?.checks.length && !deliveryAccepted(job.delivery) && !["paused", "queued", "waiting"].includes(job.state)) blockers.push({ code: "delivery", stepId: step.id, message: "阶段的自动交付检查尚未通过" });
      if (workbenchFingerprint(job.delivery?.checks || []) !== workbenchFingerprint(run.frozen.inputs[index].deliveryChecks || [])) blockers.push({ code: "stale-evidence", stepId: step.id, message: "阶段验收规则与冻结计划不一致" });
    }
    const evidenceFingerprint = this.evidence(run, jobs);
    const allComplete = ready && jobs.every(job => job?.state === "completed" && deliveryAccepted(job.delivery));
    const lastReview = item.reviews.filter(review => review.runId === run.id && !review.stepId).at(-1);
    const accepted = allComplete && lastReview?.outcome === "accept" && lastReview.evidenceFingerprint === evidenceFingerprint;
    if (lastReview?.outcome === "accept" && !accepted) blockers.push({ code: "stale-evidence", message: "验收后的任务或证据已变化，需要重新审阅" });
    if (!this.scheduler.runtimeReady()) blockers.push({ code: "runtime", message: "执行运行时尚未就绪" });
    let state: WindowsWorkRun["state"];
    if (!ready) state = "admitting";
    else if (jobs.some(job => !job || job.recoveryRequired || job.completionPending || job.state === "needs_attention")) state = "attention";
    else if (accepted) state = "accepted";
    else if (allComplete) state = lastReview?.outcome === "request-changes" || lastReview?.outcome === "reject" ? "attention" : "awaiting-review";
    else if (jobs.every(job => job?.state === "cancelled")) state = "cancelled";
    else if (jobs.some(job => job?.state === "cancelled")) state = "attention";
    else if (jobs.some(job => job && (activeStates.includes(job.state) || ["queued", "waiting"].includes(job.state)))) state = "active";
    else state = run.startedAt ? "paused" : "ready";
    const live = jobs.filter((job): job is Job => !!job);
    const canMutate = ready && !archived && live.length === jobs.length;
    return {
      itemId: item.id, runId: run.id, state, blockers, evidenceFingerprint,
      jobs: run.frozen.item.steps.map((step, index) => ({ stepId: step.id, jobId: jobs[index]?.id || run.jobs.find(link => link.stepId === step.id)?.jobId || "", title: step.title, state: jobs[index]?.state || "missing", evidenceFingerprint: this.evidence(run, [jobs[index]]), gate: step.gate, approved: !!jobs[index]?.windowsPlan?.approved, released: !!jobs[index]?.windowsPlan?.released, recoveryRequired: !!jobs[index]?.recoveryRequired, controlRevision: jobs[index]?.controlRevision || 0, issue: jobs[index]?.lastError, delivery: jobs[index]?.delivery?.reports.at(-1) })),
      allowed: {
        start: canMutate && this.scheduler.runtimeReady() && !allComplete && live.every(job => !job.recoveryRequired && !job.completionPending && !activeStates.includes(job.state) && !["queued", "waiting", "cancelled"].includes(job.state)),
        pause: ready && live.some(job => !["completed", "cancelled"].includes(job.state) && (unsettled(job) || !!job.windowsPlan?.released)),
        review: canMutate && live.every(job => !unsettled(job)),
        retryAdmission: !archived && !ready,
        approve: canMutate ? live.filter(job => job.windowsPlan?.gate === "approval-before-start" && !job.windowsPlan.approved && !job.recoveryRequired && ["paused", "queued", "waiting"].includes(job.state) && dependencyBlockers(job, this.scheduler.store.data.jobs).length === 0).map(job => job.windowsPlan!.stepId) : [],
      },
    };
  }
  async read(): Promise<WindowsWorkbenchView> {
    await this.load(); const state = this.store.read();
    return { schemaVersion: 1, revision: state.revision, projects: state.projects, items: state.items, runViews: state.items.flatMap(item => item.runs.map(run => this.runView(item, state.projects.find(project => project.id === item.projectId)!, run))), updatedAt: state.updatedAt, issue: this.store.issue() };
  }
  async item(id: string): Promise<WindowsWorkItemView> {
    await this.load(); const item = this.itemById(id), project = this.projectById(item.projectId);
    return { item, project, runs: item.runs.map(run => this.runView(item, project, run)), issue: this.store.issue() };
  }
  async history(id: string) { await this.load(); return this.store.history(id); }
  private async directory(cwd: string) {
    if (!path.isAbsolute(cwd) || /[\x00-\x1f]/.test(cwd) || /^\\\\[?.]\\/.test(cwd) || cwd.replace(/^[a-z]:/i, "").includes(":")) throw Error("请选择有效的本机项目目录");
    const resolved = await fs.realpath(cwd);
    if (!(await fs.stat(resolved)).isDirectory()) throw Error("项目目录不存在");
    return resolved;
  }
  private assertNoUnsettled(items: WindowsWorkItem[]) {
    if (items.some(item => item.runs.some(run => run.state === "admitting" || this.jobsFor(run).some(job => job && unsettled(job))))) throw Error("请先暂停目标任务并完成所有恢复，再归档或重新定位项目");
  }
  projectCreate(value: unknown) { const input = windowsProjectCreateSchema.parse(value); return this.serial(() => this.store.projectCreate(input, cwd => this.directory(cwd))); }
  projectPatch(value: unknown) {
    const input = windowsProjectPatchSchema.parse(value);
    return this.serial(async () => {
      if (!this.store.receipt("project.patch", input) && input.archived) {
        const project = this.projectById(input.id);
        if (project.revision !== input.expectedRevision) throw Error("项目版本已变化，请重新载入");
        const items = this.store.read().items.filter(item => item.projectId === input.id); this.assertNoUnsettled(items);
        for (const item of items) for (const run of item.runs) if (run.jobs.length) await this.scheduler.pauseWindowsPlan(run.requestId, input.requestId);
      }
      return this.store.projectPatch(input);
    });
  }
  projectRelocate(value: unknown) {
    const input = windowsProjectRelocateSchema.parse(value);
    return this.serial(async () => {
      if (!this.store.receipt("project.relocate", input)) this.assertNoUnsettled(this.store.read().items.filter(item => item.projectId === input.id));
      return this.store.projectRelocate(input, cwd => this.directory(cwd));
    });
  }
  create(value: unknown) {
    const input = windowsWorkItemCreateSchema.parse(value);
    return this.serial(() => this.store.receipt("item.create", input) ? this.store.create(input) : this.withProjectOpen(input.item.projectId, () => this.store.create(input)));
  }
  patch(value: unknown) { const input = windowsWorkItemPatchSchema.parse(value); return this.serial(() => this.store.patch(input)); }
  archive(value: unknown) {
    const input = windowsWorkItemArchiveSchema.parse(value);
    return this.serial(async () => {
      if (!this.store.receipt("item.archive", input) && input.archived) {
        const item = this.itemById(input.id);
        if (item.revision !== input.expectedRevision) throw Error("目标版本已变化，请重新载入");
        this.assertNoUnsettled([item]);
        // Closing the admission gate prevents the general task list from
        // resuming a paused stage after its parent goal has been archived.
        for (const run of item.runs) if (run.jobs.length) await this.scheduler.pauseWindowsPlan(run.requestId, input.requestId);
      }
      return this.store.archive(input);
    });
  }
  private async freeze(item: WindowsWorkItem, project: WindowsProjectProfile): Promise<WindowsRunFrozen> {
    if (await this.directory(project.cwd) !== project.cwd) throw Error("项目目录已改变，请先重新定位项目");
    if (project.defaults.sandbox === "readOnly" && item.steps.some(step => step.access !== "readOnly")) throw Error("阶段写入权限超出了项目的只读限制");
    const allCriteria = [...item.criteria, ...item.steps.flatMap(step => step.criteria)];
    if (new Set(allCriteria.map(criterion => criterion.id)).size !== allCriteria.length) throw Error("整个目标中的验收条件身份必须唯一");
    let context = "";
    if (item.contextPackIds.length) {
      if (!this.options.resolveContext) throw Error("上下文资料服务尚未就绪");
      context = await this.options.resolveContext(item.contextPackIds, project.id);
      if (typeof context !== "string" || context.length > 700000) throw Error("上下文资料超过允许大小，请减少本轮资料包");
    }
    const inputs: NewJob[] = item.steps.map(step => {
      const prompt = windowsStagePrompt(item, project, step, context);
      if (prompt.length > 100000) throw Error("目标说明、阶段说明和资料合计超过单阶段 100000 字符，请精简后重试；未截断任何指令");
      return newJobInputSchema.parse({ title: step.title, prompt, cwd: project.cwd, mode: "cli", model: step.model ?? project.defaults.model, effort: step.effort ?? project.defaults.effort, bucket: project.defaults.bucket, approvalPolicy: project.defaults.approvalPolicy, sandbox: step.access, interactive: true, deliveryChecks: checkList(step.criteria) });
    });
    return { project, item: itemContent(item), inputs: inputs as WindowsRunFrozen["inputs"], dependencies: windowsPlanDependencies(item.steps), context: { ids: [...item.contextPackIds], prompt: context, fingerprint: workbenchFingerprint(context) } };
  }
  private async admit(itemId: string, run: WindowsWorkRun) {
    const jobs = await this.scheduler.addWindowsPlan(run.requestId, run.frozen.item.title, run.frozen.inputs, run.frozen.dependencies, { workItemId: itemId, runId: run.id, stepIds: run.frozen.item.steps.map(step => step.id), gates: run.frozen.item.steps.map(step => step.gate), limit: run.frozen.project.defaults.maxConcurrency, priority: run.frozen.item.priority });
    return this.store.bindRunJobs(itemId, run.id, run.frozen.item.steps.map((step, index) => ({ stepId: step.id, jobId: jobs[index].id })));
  }
  previewRun(value: unknown) {
    const input = windowsPrepareRunSchema.omit({ requestId: true, expectedFreezeFingerprint: true }).parse(value);
    return this.serial(async () => {
      const item = this.itemById(input.id), project = this.projectById(item.projectId);
      if (item.revision !== input.expectedRevision) throw Error("目标版本已变化，请重新载入");
      if (input.expectedProjectRevision !== undefined && project.revision !== input.expectedProjectRevision) throw Error("项目约定已变化，请重新预览并确认执行权限");
      if (item.archivedAt !== undefined || project.archivedAt !== undefined) throw Error("项目或目标已归档，请先恢复");
      const frozen = await this.freeze(item, project);
      return { itemId: item.id, itemRevision: item.revision, projectRevision: project.revision, frozen, fingerprint: workbenchFingerprint(frozen) };
    });
  }
  prepareRun(value: unknown): Promise<WindowsWorkItemView> {
    const input = windowsPrepareRunSchema.parse(value);
    return this.serial(async () => {
      const receipt = this.store.receipt("run.prepare", input), item = this.itemById(input.id);
      if (receipt && item.runs.find(run => run.id === receipt.resultId)?.jobs.length) return this.item(input.id);
      return this.withProjectOpen(item.projectId, async () => {
        const run = await this.store.prepareRun(input, (item, project) => this.freeze(item, project));
        try { await this.admit(input.id, run); }
        catch (error) { await this.store.recordAdmissionIssue(input.id, run.id).catch(() => {}); throw error; }
        return this.item(input.id);
      });
    });
  }
  retryAdmission(value: unknown): Promise<WindowsWorkItemView> {
    const input = windowsRunCommandSchema.parse(value);
    return this.serial(async () => {
      return this.withProjectOpen(this.itemById(input.id).projectId, async () => {
        const run = await this.store.runCommand(input, "retryAdmission");
        try { await this.admit(input.id, run); }
        catch (error) { await this.store.recordAdmissionIssue(input.id, run.id).catch(() => {}); throw error; }
        return this.item(input.id);
      });
    });
  }
  startRun(value: unknown): Promise<WindowsWorkItemView> {
    const input = windowsRunCommandSchema.parse(value);
    return this.serial(() => this.withProjectOpen(this.itemById(input.id).projectId, async () => {
      if (!this.store.receipt("run.start", input)) {
        const item = this.itemById(input.id), run = this.runById(item, input.runId), view = this.runView(item, this.projectById(item.projectId), run);
        if (input.expectedEvidenceFingerprint !== undefined && view.evidenceFingerprint !== input.expectedEvidenceFingerprint) throw Error("预览后的运行状态已变化，请重新核对后开始");
        if (input.expectedControl !== undefined && workbenchFingerprint(input.expectedControl) !== workbenchFingerprint(view.jobs.map(job => ({ jobId: job.jobId, revision: job.controlRevision || 0 })))) throw Error("预览后的任务控制已变化，请重新确认开始操作");
        if (!view.allowed.start) throw Error("目标尚不可开始，请检查运行、恢复状态与冻结计划");
        if (item.runs.some(other => other.id !== run.id && this.jobsFor(other).some(job => job && unsettled(job)))) throw Error("同一目标已有正在推进的运行，请先暂停后再切换方案");
      }
      const current = this.runById(this.itemById(input.id), input.runId);
      const observed = this.jobsFor(current).filter((job): job is Job => !!job).map(job => ({ jobId: job.id, revision: job.controlRevision || 0 }));
      const run = await this.store.runCommand(input, "start", observed);
      if (run.control?.requestId !== input.requestId) return this.item(input.id);
      await this.scheduler.releaseWindowsPlan(run.requestId, input.requestId, run.control.observed);
      return this.item(input.id);
    }));
  }
  pauseRun(value: unknown): Promise<WindowsWorkItemView> {
    const input = windowsRunCommandSchema.parse(value);
    return this.serial(async () => {
      const current = this.runById(this.itemById(input.id), input.runId);
      const observed = this.jobsFor(current).filter((job): job is Job => !!job).map(job => ({ jobId: job.id, revision: job.controlRevision || 0 }));
      const run = await this.store.runCommand(input, "pause", observed);
      if (run.control?.requestId !== input.requestId) return this.item(input.id);
      const outcome = await this.scheduler.pauseWindowsPlan(run.requestId, input.requestId, run.control.observed);
      if (outcome.results.some(result => !result.ok)) throw Error("部分阶段尚未确认安全停止；已关闭目标调度，请检查恢复状态并重试原暂停请求");
      return this.item(input.id);
    });
  }
  approveGate(value: unknown): Promise<WindowsWorkItemView> {
    const input = windowsGateApproveSchema.parse(value);
    return this.serial(() => this.withProjectOpen(this.itemById(input.id).projectId, async () => {
      if (!this.store.receipt("gate.approve", input)) {
        const item = this.itemById(input.id), run = this.runById(item, input.runId);
        if (!this.runView(item, this.projectById(item.projectId), run).allowed.approve.includes(input.stepId)) throw Error("阶段尚不可批准，请先完成前置任务和交付检查");
      }
      const current = this.runById(this.itemById(input.id), input.runId), job = this.jobsFor(current).find(job => job?.windowsPlan?.stepId === input.stepId);
      const run = await this.store.approveGate(input, job?.controlRevision || 0);
      const approval = run.gateApprovals.filter(approval => approval.stepId === input.stepId).at(-1);
      if (approval?.requestId !== input.requestId) return this.item(input.id);
      await this.scheduler.approveWindowsPlanStep(run.requestId, input.stepId, input.requestId, approval.controlRevision);
      return this.item(input.id);
    }));
  }
  private async freshStageEvidence(run: WindowsWorkRun, jobs: Job[], onlyStepId?: string) {
    const stale: EvidenceChanged["jobs"] = [];
    for (const [index, step] of run.frozen.item.steps.entries()) {
      if (onlyStepId && step.id !== onlyStepId) continue;
      const job = jobs.find(job => job.windowsPlan?.stepId === step.id);
      if (!job || workbenchFingerprint(job.delivery?.checks || []) !== workbenchFingerprint(run.frozen.inputs[index].deliveryChecks || [])) throw Error("阶段与冻结验收契约不一致");
      if (!job.delivery?.checks.length) continue;
      const latest = job.delivery.reports.at(-1);
      if (!latest || !deliveryAccepted(job.delivery)) throw Error("请先完成阶段的自动交付检查");
      const checked = await verifyDelivery(job.cwd, job.delivery.checks, { revision: job.delivery.revision, source: "manual" });
      const signature = (report: DeliveryReport) => report.findings.map(finding => ({ check: finding.check, status: finding.status, code: finding.code, sha256: finding.sha256, bytes: finding.bytes }));
      if (checked.status !== "passed" || workbenchFingerprint(signature(checked)) !== workbenchFingerprint(signature(latest))) stale.push({ id: job.id, revision: job.delivery.revision, reportId: latest.id });
    }
    if (stale.length) throw new EvidenceChanged(stale);
  }
  review(value: unknown): Promise<WindowsWorkItemView> {
    const input = windowsReviewSubmitSchema.parse(value);
    return this.serial(async () => {
      if (this.store.receipt("review.submit", input)) return this.item(input.id);
      const item = this.itemById(input.id), run = this.runById(item, input.runId), project = this.projectById(item.projectId);
      // User request IDs are visible in the renderer. A fresh owner prevents a
      // forged ID from adopting and then releasing a verification's lease.
      const release = await this.scheduler.acquireWindowsProjectLease(run.frozen.project.cwd, `workbench-review-${randomUUID()}`);
      try {
        await this.scheduler.reviewWindowsPlan(run.requestId, async jobs => {
          const view = this.runView(item, project, run, jobs);
          const observed = input.stepId ? view.jobs.find(job => job.stepId === input.stepId)?.evidenceFingerprint : view.evidenceFingerprint;
          if (!view.allowed.review || observed !== input.evidenceFingerprint) throw Error("审阅证据已变化，请载入最新结果后重新确认");
          const step = input.stepId ? run.frozen.item.steps.find(step => step.id === input.stepId) : undefined;
          if (input.stepId && !step) throw Error("审阅阶段不存在");
          const expected = step?.criteria ?? run.frozen.item.criteria;
          if (new Set(input.criteria.map(criterion => criterion.criterionId)).size !== input.criteria.length || input.criteria.some(criterion => !expected.some(candidate => candidate.id === criterion.criterionId))) throw Error("审阅条件与冻结目标不一致");
          for (const criterion of input.criteria) if (criterion.evidence) {
            const job = jobs.find(job => job.id === criterion.evidence!.jobId);
            if (!job || (criterion.evidence.deliveryReportId && job.delivery?.reports.at(-1)?.id !== criterion.evidence.deliveryReportId) || (criterion.evidence.deliveryRevision !== undefined && job.delivery?.revision !== criterion.evidence.deliveryRevision) || criterion.evidence.vaultId || criterion.evidence.checkpointId) throw Error("审阅引用的交付证据无法关联到本轮任务");
          }
          if (input.verificationEvidence.length) {
            if (new Set(input.verificationEvidence.map(evidence => evidence.id)).size !== input.verificationEvidence.length || !this.options.validateReviewEvidence) throw Error("真实验证证据无法核验");
            await this.options.validateReviewEvidence(run, input.verificationEvidence);
          }
          let deliveryEvidence: DeliveryReport | undefined;
          if (input.outcome === "accept") {
            const targetJobs = step ? jobs.filter(job => job.windowsPlan?.stepId === step.id) : jobs;
            if (targetJobs.some(job => job.state !== "completed") || expected.some(criterion => criterion.required && !input.criteria.some(result => result.criterionId === criterion.id && result.outcome === "accepted"))) throw Error("请确认阶段已完成并逐项接受必需的验收条件");
            if (!step) for (const stage of run.frozen.item.steps) {
              if (!stage.criteria.some(criterion => criterion.kind === "manual" && criterion.required)) continue;
              const accepted = item.reviews.filter(review => review.runId === run.id && review.stepId === stage.id).at(-1);
              const fingerprint = view.jobs.find(job => job.stepId === stage.id)?.evidenceFingerprint;
              if (accepted?.outcome !== "accept" || accepted.evidenceFingerprint !== fingerprint) throw Error("仍有阶段的人工验收条件未接受，或阶段证据已经变化");
            }
            await this.freshStageEvidence(run, jobs, step?.id);
            const checks = expected.filter((criterion): criterion is Extract<WindowsCriterion, { kind: "delivery" }> => criterion.kind === "delivery" && (criterion.required || input.criteria.some(result => result.criterionId === criterion.id && result.outcome === "accepted"))).map(criterion => criterion.deliveryCheck);
            if (checks.length) {
              deliveryEvidence = await verifyDelivery(run.frozen.project.cwd, checks, { revision: run.workItemRevision, source: "manual" });
              if (deliveryEvidence.status !== "passed") throw Error("目标验收文件检查未通过，请修正产物后重新审阅");
            }
          }
          await this.store.review(input, deliveryEvidence);
        });
      } catch (error) {
        if (error instanceof EvidenceChanged) for (const stale of error.jobs) await this.scheduler.flagDeliveryEvidence(stale.id, stale.revision, stale.reportId, "changed").catch(() => {});
        throw error;
      } finally { release(); }
      return this.item(input.id);
    });
  }
  decision(value: unknown) { const input = windowsDecisionAddSchema.parse(value); return this.serial(() => this.store.decision(input)); }
  async drain() { await Promise.allSettled([this.chain, this.loading]); await this.store.drain(); }
  async shutdown() { this.closing = true; await this.drain(); await this.store.shutdown(); }
}
