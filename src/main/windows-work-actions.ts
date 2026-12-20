import { promises as fs, constants } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { atomicWrite } from "../core/store";
import type { Job } from "../shared/types";
import { projectKey } from "../shared/dispatch";
import {
  windowsWorkItemContentSchema, windowsWorkItemCreateSchema, windowsWorkItemPatchSchema, windowsWorkExecutionContent,
  type WindowsProjectProfile, type WindowsWorkItem, type WindowsWorkItemContent, type WindowsWorkbenchView,
} from "../shared/windows-workbench";
import {
  WORK_ACTION_LIMITS, workActionsStateSchema, adoptWorkPreviewSchema, reworkPreviewSchema,
  restoreWorkPreviewSchema, applyWorkActionSchema, discardWorkActionSchema, closeProjectSchema, reopenProjectSchema,
  workPlanDifferences, type WorkActionsState, type WorkActionsView, type WorkActionPreview,
  type WorkActionIntent, type WorkActionSource, type WorkSourceJob, type ProjectCloseSummary,
  type ProjectClosePreview, type ProjectCloseBlocker, type ProjectHandoff, type ExternalReviewReference, type ComparisonReviewReference, type DeliveryReviewReference,
} from "../shared/windows-work-actions";
import { workbenchFingerprint } from "./windows-workbench-store";
import type { WindowsWorkbench } from "./windows-workbench";

const identity = z.string().uuid();
const active = (job: Job) => !!job.recoveryRequired || !!job.completionPending || !!job.autoRecovery || ["queued", "waiting", "preparing", "running", "pausing", "rotating", "watching"].includes(job.state);
const contentOf = (item: WindowsWorkItem): WindowsWorkItemContent => {
  const { projectId, title, brief, scope, exclusions, criteria, steps, contextPackIds, priority, dueAt } = item;
  return windowsWorkItemContentSchema.parse({ projectId, title, brief, scope, exclusions, criteria, steps, contextPackIds, priority, dueAt });
};
const sourceJob = (job: Job): WorkSourceJob => ({ id: job.id, title: job.title, cwd: job.cwd, state: job.state, updatedAt: job.updatedAt, completionRevision: job.completion?.revision,
  fingerprint: workbenchFingerprint({ id: job.id, title: job.title, prompt: job.prompt, cwd: job.cwd, state: job.state, updatedAt: job.updatedAt, controlRevision: job.controlRevision, queueRevision: job.queueRevision, completion: job.completion, delivery: job.delivery, recoveryRequired: job.recoveryRequired, completionPending: job.completionPending }) });

export interface WindowsWorkActionsOptions {
  root: string; workbench: WindowsWorkbench; jobs: () => Job[];
  platform?: NodeJS.Platform; now?: () => number; write?: typeof atomicWrite; changed?: () => void;
  resolveVerificationRepair?: (evidence: { id: string; sha256: string }, source: { workId: string; runId: string }) => Promise<string>;
  resolveExternalReviewRepair?: (reference: ExternalReviewReference, source: { workId: string; runId: string }) => Promise<string>;
  resolveComparisonRepair?: (reference: ComparisonReviewReference, source: { workId: string; runId: string }) => Promise<string>;
  resolveDeliveryRepair?: (reference: DeliveryReviewReference, source: { workId: string; runId: string }) => Promise<string>;
  acquireLease?: (cwd: string, ownerId: string) => Promise<() => void | Promise<void>>;
}

/** Durable workflow/provenance ledger. It creates or revises WorkItems, never Jobs. */
export class WindowsWorkActions {
  private state: WorkActionsState = { version: 1, revision: 0, intents: [], handoffs: [] };
  private ready = false;
  private loading?: Promise<void>;
  private chain: Promise<unknown> = Promise.resolve();
  private projectQueues = new Map<string, Promise<unknown>>();
  private previews = new Map<string, WorkActionPreview>();
  private closePreviews = new Map<string, ProjectClosePreview>();
  private lastGood?: string;
  private stamp?: string;
  private issue?: string;
  private closing = false;
  readonly file: string;
  constructor(private options: WindowsWorkActionsOptions) { this.file = path.join(options.root, "windows-work-actions.json"); }
  private now() { return this.options.now?.() ?? Date.now(); }
  private async fileStamp(file: string) {
    try { const stat = await fs.lstat(file); if (!stat.isFile() || stat.isSymbolicLink()) throw Error("工作动作记录必须是普通文件"); return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
  }
  private async generation(file: string): Promise<{ kind: "valid"; text: string; state: WorkActionsState; stamp: string } | { kind: "missing" } | { kind: "invalid"; stamp: string }> {
    const stamp = await this.fileStamp(file); if (stamp === undefined) return { kind: "missing" };
    if ((await fs.stat(file)).size > WORK_ACTION_LIMITS.bytes) return { kind: "invalid", stamp };
    const bytes = await fs.readFile(file);
    if (stamp !== await this.fileStamp(file) || bytes.length > WORK_ACTION_LIMITS.bytes) throw Error("工作动作记录读取期间发生变化");
    try {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes), state = workActionsStateSchema.parse(JSON.parse(text));
      if (new Set(state.intents.map(intent => intent.id)).size !== state.intents.length || new Set(state.handoffs.map(handoff => handoff.requestId)).size !== state.handoffs.length || state.intents.some(intent => state.handoffs.some(handoff => handoff.requestId === intent.id))) throw Error("Duplicate requests");
      if (state.intents.some(intent => intent.kind !== "adopt" && !intent.source.workId || intent.state === "applied" && !intent.itemId || intent.proposal.projectId !== intent.source.projectId)) throw Error("Invalid action relationships");
      return { kind: "valid", text, state, stamp };
    } catch { return { kind: "invalid", stamp }; }
  }
  async load() {
    if ((this.options.platform ?? process.platform) !== "win32") throw Error("工作承接与结项仅在 Windows 可用");
    if (this.ready) return;
    if (this.loading) return this.loading;
    const pending = (async () => {
      const primary = await this.generation(this.file);
      if (primary.kind === "valid") { this.state = primary.state; this.lastGood = primary.text; this.stamp = primary.stamp; }
      else {
        const previous = await this.generation(this.file + ".previous");
        if (previous.kind === "valid") {
          if (primary.kind === "invalid") await fs.copyFile(this.file, `${this.file}.invalid-${randomUUID()}.json`, constants.COPYFILE_EXCL);
          this.state = previous.state; this.lastGood = previous.text; this.stamp = primary.kind === "invalid" ? primary.stamp : undefined;
          this.issue = "工作动作已从上一完整版本恢复，原文件已保留，请核对最近的操作";
        } else if (primary.kind !== "missing" || previous.kind !== "missing") throw Error("工作动作记录无法校验，原文件已保留；未覆盖承接或结项历史");
      }
      this.ready = true;
    })(); this.loading = pending;
    try { await pending; } finally { if (this.loading === pending) this.loading = undefined; }
  }
  private queue<T>(action: () => Promise<T>) {
    if (this.closing) return Promise.reject(Error("工作动作服务正在关闭"));
    const next = this.chain.catch(() => {}).then(async () => { await this.load(); return action(); }); this.chain = next; return next;
  }
  private projectLock<T>(projectId: string, action: () => Promise<T>) {
    identity.parse(projectId);
    const next = (this.projectQueues.get(projectId) ?? Promise.resolve()).catch(() => {}).then(action); this.projectQueues.set(projectId, next);
    void next.finally(() => { if (this.projectQueues.get(projectId) === next) this.projectQueues.delete(projectId); }).catch(() => {}); return next;
  }
  private latest(projectId: string) { return this.state.handoffs.filter(handoff => handoff.projectId === projectId).at(-1); }
  async assertOpen(projectId: string) {
    await this.load(); if (this.latest(projectId)?.kind === "close") throw Error("项目已经结项，请先重新打开项目再创建或执行工作目标");
  }
  withProjectOpen<T>(projectId: string, action: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(Error("工作动作服务正在关闭"));
    return this.projectLock(projectId, async () => { await this.assertOpen(projectId); return action(); });
  }
  private view(): WorkActionsView {
    const latest = new Map<string, ProjectHandoff>(); for (const handoff of this.state.handoffs) latest.set(handoff.projectId, handoff);
    return { ...structuredClone(this.state), issue: this.issue, projectStates: [...latest.values()].map(handoff => ({ projectId: handoff.projectId, state: handoff.kind === "close" ? "closed" : "open", handoffId: handoff.id, status: handoff.status, at: handoff.at })) };
  }
  async read() { await this.chain.catch(() => {}); await this.load(); return this.view(); }
  private async commit(value: WorkActionsState) {
    const next = workActionsStateSchema.parse(value), text = JSON.stringify(next);
    if (Buffer.byteLength(text) > WORK_ACTION_LIMITS.bytes) throw Error("工作动作记录达到容量上限，请先导出项目档案");
    if (await this.fileStamp(this.file) !== this.stamp) throw Error("工作动作记录被其他进程修改，请重新启动并核对");
    const write = this.options.write ?? atomicWrite;
    if (this.lastGood !== undefined) await write(this.file + ".previous", this.lastGood);
    try { await write(this.file, text); }
    catch (error) {
      try { const current = await this.generation(this.file); if (current.kind !== "valid" || current.text !== text) { if (current.kind !== "missing" && current.stamp !== this.stamp) this.ready = false; throw error; } }
      catch (failure) { this.ready = false; throw failure; }
    }
    try { this.stamp = await this.fileStamp(this.file); } catch (error) { this.ready = false; throw error; }
    this.state = next; this.lastGood = text;
    try { this.options.changed?.(); } catch { /* Committed records remain authoritative if a UI observer fails. */ }
  }
  private expect(expected: number) { if (this.state.revision !== expected) throw Error("工作动作记录已变化，请重新预览后提交"); }
  private project(workspace: WindowsWorkbenchView, id: string): WindowsProjectProfile {
    const project = workspace.projects.find(project => project.id === id);
    if (!project || project.archivedAt !== undefined) throw Error("项目不存在或已经归档，请先恢复项目"); return project;
  }
  private cache(preview: WorkActionPreview) { this.previews.set(preview.id, preview); while (this.previews.size > 12) this.previews.delete(this.previews.keys().next().value!); return structuredClone(preview); }
  private preview(kind: WorkActionPreview["kind"], source: WorkActionSource, proposed: WindowsWorkItemContent, expectedRevision: number, before?: WindowsWorkItemContent): WorkActionPreview {
    const now = this.now(), value = windowsWorkItemContentSchema.parse(proposed), jobs = this.options.jobs();
    return this.cache({ id: randomUUID(), kind, createdAt: now, expiresAt: now + WORK_ACTION_LIMITS.previewMs, actionRevision: this.state.revision, expectedRevision, source, proposed: value,
      changes: workPlanDifferences(before ?? {}, value), fingerprint: workbenchFingerprint({ kind, source, proposed: value, expectedRevision }),
      blockers: source.jobs.filter(source => { const current = jobs.find(job => job.id === source.id); return !current || active(current); }).map(source => `请先停止并核实来源任务：${source.title}`) });
  }
  async previewAdopt(value: unknown): Promise<WorkActionPreview> {
    const input = adoptWorkPreviewSchema.parse(value); await this.chain.catch(() => {}); await this.load(); await this.assertOpen(input.projectId);
    const workspace = await this.options.workbench.read(), project = this.project(workspace, input.projectId), jobs = input.jobIds.map(id => this.options.jobs().find(job => job.id === id));
    if (jobs.some(job => !job)) throw Error("所选来源任务已经不可用");
    const selected = jobs as Job[], stepIds = selected.map(() => randomUUID()), index = new Map(selected.map((job, position) => [job.id, position]));
    const proposed = windowsWorkItemContentSchema.parse({ projectId: project.id, title: input.title, brief: input.purpose,
      scope: ["复核所选历史任务的现有结果，再执行本次明确提出的承接目标"], exclusions: ["历史完成状态不代表当前目标已验收；不自动重复发布、提交或其他已完成的外部操作"],
      criteria: [{ id: randomUUID(), kind: "manual", text: "已核对历史结果与本次承接目标，并确认当前交付满足需求", required: true }],
      steps: selected.map((job, position) => {
        const prompt = [`Continue from historical task ${JSON.stringify(job.title)} (source ${job.id}, historical state ${job.state}).`,
          "First inspect existing output and determine what remains. Historical completion is not current acceptance. Do not repeat completed external actions.",
          `Current user objective:\n${input.purpose}`, input.includeOriginal ? `Original task instruction:\n${job.prompt}` : "The user chose not to include the original instruction; use only the explicit new objective and inspect current output."].join("\n\n");
        if (prompt.length > 48000) throw Error("来源说明超过阶段限制，请取消包含原始说明并明确填写本次承接目标");
        return { id: stepIds[position], title: job.title, prompt, dependsOn: (job.dependsOn || []).filter(parent => index.has(parent)).map(parent => stepIds[index.get(parent)!]), criteria: [], access: project.defaults.sandbox, gate: "approval-before-start" };
      }), priority: "normal", contextPackIds: [],
    });
    return this.preview("adopt", { projectId: project.id, projectRevision: project.revision, jobs: selected.map(sourceJob), purpose: input.purpose, retainedSteps: [], rerunSteps: [] }, proposed, workspace.revision);
  }
  async previewRework(value: unknown): Promise<WorkActionPreview> {
    const input = reworkPreviewSchema.parse(value); await this.chain.catch(() => {}); await this.load();
    const view = await this.options.workbench.item(input.workId), { item, project } = view; await this.assertOpen(project.id);
    const run = item.runs.find(run => run.id === input.runId); if (!run) throw Error("返工来源运行不存在");
    const jobs = run.jobs.map(link => this.options.jobs().find(job => job.id === link.jobId)); if (jobs.some(job => !job)) throw Error("返工来源阶段任务不完整");
    const review = item.reviews.filter(review => review.runId === run.id && ["request-changes", "reject"].includes(review.outcome)).at(-1);
    if (!review && !jobs.some(job => job!.state === "needs_attention" || job!.state === "cancelled" || job!.delivery?.reports.at(-1)?.status === "failed") && !input.verification && !input.externalReview && !input.comparisonReview && !input.deliveryReview) throw Error("请先记录需要修改的审阅结果，或选择真实失败的验证证据");
    const rerun = new Set(input.stepIds); if (input.stepIds.some(id => !run.frozen.item.steps.some(step => step.id === id))) throw Error("所选返工阶段不属于本次运行");
    for (let previous = -1; previous !== rerun.size;) { previous = rerun.size; for (const step of run.frozen.item.steps) if (step.dependsOn.some(id => rerun.has(id))) rerun.add(step.id); }
    const retained = run.frozen.item.steps.filter(step => !rerun.has(step.id));
    let repair = "", reviewRepair = "";
    if (input.verification) { if (!this.options.resolveVerificationRepair) throw Error("真实验证修复提示尚不可用"); repair = await this.options.resolveVerificationRepair(input.verification, { workId: item.id, runId: run.id }); }
    if (input.externalReview) { if (!this.options.resolveExternalReviewRepair) throw Error("外部反馈的权威返工来源尚不可用"); reviewRepair = await this.options.resolveExternalReviewRepair(input.externalReview, { workId: item.id, runId: run.id }); }
    if (input.comparisonReview) { if (!this.options.resolveComparisonRepair) throw Error("运行比较的权威返工来源尚不可用"); reviewRepair = await this.options.resolveComparisonRepair(input.comparisonReview, { workId: item.id, runId: run.id }); }
    if (input.deliveryReview) { if (!this.options.resolveDeliveryRepair) throw Error("封存交付的权威返工来源尚不可用"); reviewRepair = await this.options.resolveDeliveryRepair(input.deliveryReview, { workId: item.id, runId: run.id }); }
    if ((input.externalReview || input.comparisonReview || input.deliveryReview) && (!reviewRepair.trim() || reviewRepair.length > 12000)) throw Error("权威审阅返工说明为空或超过上限");
    const current = contentOf(item), proposed = structuredClone(current);
    proposed.steps = run.frozen.item.steps.filter(step => rerun.has(step.id)).map(step => {
      const prompt = [step.prompt, `Rework requested by the user:\n${input.reason}`, repair, reviewRepair, retained.length ? `Retained historical stages (references, not fresh acceptance):\n${retained.map(stage => `- ${stage.title} (${stage.id})`).join("\n")}\nInspect those results before relying on them.` : ""].filter(Boolean).join("\n\n");
      if (prompt.length > 48000) throw Error("返工说明与验证提示超过阶段上限，请缩小修复范围或精简说明");
      return { ...structuredClone(step), prompt, dependsOn: step.dependsOn.filter(id => rerun.has(id)), gate: step.dependsOn.some(id => !rerun.has(id)) ? "approval-before-start" : step.gate };
    });
    if (retained.length) proposed.criteria.push({ id: randomUUID(), kind: "manual", text: "已重新核对本轮保留的历史阶段结果仍适用于当前返工目标", required: true });
    if (project.defaults.sandbox === "readOnly" && proposed.steps.some(step => step.access === "workspaceWrite")) throw Error("当前项目为只读，请先调整返工计划的权限");
    return this.preview("rework", { projectId: project.id, projectRevision: project.revision, workId: item.id, workRevision: item.revision, runId: run.id, runFingerprint: run.fingerprint,
      reviewId: review?.id, verification: input.verification, externalReview: input.externalReview, comparisonReview: input.comparisonReview, deliveryReview: input.deliveryReview, ...(reviewRepair ? { reviewRepair } : {}), jobs: (jobs as Job[]).map(sourceJob), purpose: input.reason, retainedSteps: retained.map(step => step.id), rerunSteps: [...rerun] }, proposed, item.revision, current);
  }
  async previewRestore(value: unknown): Promise<WorkActionPreview> {
    const input = restoreWorkPreviewSchema.parse(value); await this.chain.catch(() => {}); await this.load();
    const view = await this.options.workbench.item(input.workId); await this.assertOpen(view.project.id);
    const version = (await this.options.workbench.history(input.workId)).find(version => version.id === input.versionId);
    if (!version) throw Error("历史计划版本不存在");
    if (view.project.defaults.sandbox === "readOnly" && version.content.steps.some(step => step.access === "workspaceWrite")) throw Error("历史计划包含写入阶段，当前项目只读，不能直接恢复");
    return this.preview("restore", { projectId: view.project.id, projectRevision: view.project.revision, workId: view.item.id, workRevision: view.item.revision, versionId: version.id, versionRevision: version.revision,
      jobs: [], purpose: `Restore historical plan revision ${version.revision} as a new revision`, retainedSteps: [], rerunSteps: [] }, version.content, view.item.revision, contentOf(view.item));
  }
  private command(intent: WorkActionIntent) {
    if (intent.kind === "adopt") return { name: "item.create", value: windowsWorkItemCreateSchema.parse({ requestId: intent.commandId, expectedRevision: intent.expectedRevision, item: intent.proposal }) };
    const { projectId: _projectId, ...patch } = intent.proposal;
    return { name: "item.patch", value: windowsWorkItemPatchSchema.parse({ requestId: intent.commandId, expectedRevision: intent.expectedRevision, id: intent.source.workId, patch: { ...patch, dueAt: patch.dueAt ?? null } }) };
  }
  private async accepted(intent: WorkActionIntent): Promise<WindowsWorkItem | undefined> {
    await this.options.workbench.read(); const command = this.command(intent), receipt = this.options.workbench.store.receipt(command.name, command.value);
    return receipt ? (await this.options.workbench.item(receipt.targetId)).item : undefined;
  }
  private async sourceCurrent(source: WorkActionSource) {
    await this.assertOpen(source.projectId);
    const workspace = await this.options.workbench.read(), project = this.project(workspace, source.projectId);
    if (project.revision !== source.projectRevision) throw Error("项目配置已变化，请重新预览工作动作");
    if (source.workId) {
      const item = workspace.items.find(item => item.id === source.workId);
      if (!item || item.revision !== source.workRevision || item.archivedAt !== undefined) throw Error("目标版本已变化，请重新预览，不会覆盖后来的修改");
      if (source.runId && item.runs.find(run => run.id === source.runId)?.fingerprint !== source.runFingerprint) throw Error("来源运行已经变化");
    }
    for (const record of source.jobs) {
      const job = this.options.jobs().find(job => job.id === record.id);
      if (!job || sourceJob(job).fingerprint !== record.fingerprint) throw Error("来源任务已经变化，请重新预览承接或返工范围");
      if (active(job)) throw Error("请先暂停来源任务并完成恢复检查；工作动作不会自动停止原会话");
    }
    if (source.verification) {
      if (!this.options.resolveVerificationRepair || !source.workId || !source.runId) throw Error("真实验证来源无法核验");
      await this.options.resolveVerificationRepair(source.verification, { workId: source.workId, runId: source.runId });
    }
    if (source.externalReview) {
      if (!this.options.resolveExternalReviewRepair || !source.workId || !source.runId) throw Error("外部反馈的权威返工来源尚不可用");
      if (await this.options.resolveExternalReviewRepair(source.externalReview, { workId: source.workId, runId: source.runId }) !== source.reviewRepair) throw Error("审阅返工依据已经变化，请重新预览");
    }
    if (source.comparisonReview) {
      if (!this.options.resolveComparisonRepair || !source.workId || !source.runId) throw Error("运行比较的权威返工来源尚不可用");
      if (await this.options.resolveComparisonRepair(source.comparisonReview, { workId: source.workId, runId: source.runId }) !== source.reviewRepair) throw Error("审阅返工依据已经变化，请重新预览");
    }
    if (source.deliveryReview) {
      if (!this.options.resolveDeliveryRepair || !source.workId || !source.runId) throw Error("封存交付的权威返工来源尚不可用");
      if (await this.options.resolveDeliveryRepair(source.deliveryReview, { workId: source.workId, runId: source.runId }) !== source.reviewRepair) throw Error("审阅返工依据已经变化，请重新预览");
    }
  }
  apply(value: unknown) {
    const input = applyWorkActionSchema.parse(value);
    return this.queue(async () => {
      let intent = this.state.intents.find(intent => intent.id === input.requestId);
      if (intent) { if (intent.fingerprint !== workbenchFingerprint(input)) throw Error("该操作请求已用于另一份预览"); return this.finish(intent.id); }
      if (this.state.handoffs.some(handoff => handoff.requestId === input.requestId)) throw Error("该请求已用于项目交接");
      this.expect(input.expectedRevision); const preview = this.previews.get(input.previewId);
      if (!preview || preview.expiresAt < this.now() || preview.actionRevision !== input.expectedRevision) throw Error("工作动作预览已过期，请重新预览");
      await this.sourceCurrent(preview.source);
      const before = preview.source.workId ? contentOf((await this.options.workbench.item(preview.source.workId)).item) : undefined;
      intent = { id: input.requestId, kind: preview.kind, fingerprint: workbenchFingerprint(input), previewId: preview.id, source: preview.source, proposal: preview.proposed, before,
        expectedRevision: preview.expectedRevision, commandId: randomUUID(), state: "pending", createdAt: this.now() };
      const next = structuredClone(this.state); next.intents.push(intent); next.revision++; await this.commit(next);
      return this.finish(intent.id);
    });
  }
  retry(value: unknown) { const input = z.object({ id: identity }).strict().parse(value); return this.queue(() => this.finish(input.id)); }
  private async finish(id: string): Promise<{ view: WorkActionsView; item: WindowsWorkItem }> {
    const intent = this.state.intents.find(intent => intent.id === id); if (!intent) throw Error("工作动作记录不存在");
    if (intent.state === "dismissed") throw Error("该未提交操作已取消，请重新预览");
    if (intent.state === "applied") return { view: this.view(), item: (await this.options.workbench.item(intent.itemId!)).item };
    try {
      let item = await this.accepted(intent);
      if (!item) {
        await this.sourceCurrent(intent.source); const command = this.command(intent);
        try { item = intent.kind === "adopt" ? await this.options.workbench.create(command.value) : await this.options.workbench.patch(command.value); }
        catch (error) { item = await this.accepted(intent); if (!item) throw error; }
      }
      const next = structuredClone(this.state), record = next.intents.find(record => record.id === id)!;
      record.state = "applied"; record.itemId = item.id; record.resultRevision = item.revision; record.finishedAt = this.now(); delete record.issue; next.revision++;
      await this.commit(next); return { view: this.view(), item };
    } catch (error) {
      // Do not write an obsolete in-memory state after an uncertain ledger
      // commit. Reload it before adding a diagnostic to a pending intent.
      await this.load();
      const next = structuredClone(this.state), record = next.intents.find(record => record.id === id);
      if (record?.state === "pending") { record.issue = error instanceof Error ? error.message.slice(0, 2000) : "工作动作尚未确认，请核对后重试"; next.revision++; await this.commit(next); }
      throw error;
    }
  }
  discard(value: unknown) {
    const input = discardWorkActionSchema.parse(value);
    return this.queue(async () => {
      const intent = this.state.intents.find(intent => intent.id === input.id); if (!intent) throw Error("工作动作记录不存在");
      if (intent.state === "applied" || intent.state === "dismissed") return this.view();
      this.expect(input.expectedRevision); const accepted = await this.accepted(intent);
      const next = structuredClone(this.state), target = next.intents.find(intent => intent.id === input.id)!;
      if (accepted) { target.state = "applied"; target.itemId = accepted.id; target.resultRevision = accepted.revision; }
      else target.state = "dismissed";
      target.finishedAt = this.now(); delete target.issue; next.revision++; await this.commit(next); return this.view();
    });
  }
  private async closeSummary(projectId: string): Promise<ProjectCloseSummary> {
    const workspace = await this.options.workbench.read(), project = this.project(workspace, projectId), items = workspace.items.filter(item => item.projectId === projectId);
    const linked = new Set(items.flatMap(item => item.runs.flatMap(run => run.jobs.map(link => link.jobId))));
    const root = projectKey(project.cwd, "win32");
    const jobs = this.options.jobs().filter(job => { const cwd = projectKey(job.projectCwd || job.cwd, "win32"); return linked.has(job.id) || cwd === root || cwd.startsWith(root + "/"); });
    const blockers: ProjectCloseBlocker[] = [], work: ProjectCloseSummary["work"] = [];
    for (const item of items) {
      const latest = item.runs.at(-1), currentPlan = !!latest && workbenchFingerprint(windowsWorkExecutionContent(contentOf(item))) === workbenchFingerprint(windowsWorkExecutionContent(latest.frozen.item));
      const current = latest && workspace.runViews.find(view => view.runId === latest.id);
      work.push({ id: item.id, title: item.title, revision: item.revision, state: current?.state || "draft", archived: item.archivedAt !== undefined, runId: latest?.id, currentPlan });
      for (const run of item.runs) {
        const stageJobs = run.jobs.map(link => this.options.jobs().find(job => job.id === link.jobId));
        if (run.state === "admitting" || !stageJobs.length || stageJobs.some(job => !job || job.recoveryRequired || job.completionPending || job.autoRecovery || !["completed", "cancelled"].includes(job.state))) {
          blockers.push({ id: `unfinished-run:${run.id}`, severity: "hard", code: stageJobs.some(job => !job) ? "missing-task" : "unfinished-run", title: item.title, detail: "该运行仍可继续执行或需要恢复；请在目标中完成、明确取消或处理恢复，不能用结项代替停止", workId: item.id, runId: run.id });
        }
      }
      if (!latest && item.archivedAt === undefined) blockers.push({ id: `unexecuted-goal:${item.id}`, severity: "hard", code: "unexecuted-goal", title: item.title, detail: "该目标尚未执行；请完成目标或明确归档未继续的目标", workId: item.id });
      else if (latest && !currentPlan) blockers.push({ id: `new-plan:${item.id}`, severity: "hard", code: "new-plan", title: item.title, detail: "当前目标内容与最后一次运行不同，历史接受不能代表新计划已经完成", workId: item.id, runId: latest.id });
      if (!latest || current?.state !== "accepted") blockers.push({ id: `unaccepted-work:${item.id}`, severity: "conditional", code: "unaccepted-work", title: item.title, detail: "该目标尚无当前版本的接受记录，交接时必须明确保留的责任与限制", workId: item.id, runId: latest?.id });
    }
    for (const job of jobs) if (!linked.has(job.id)) blockers.push({ id: `legacy:${job.id}`, severity: active(job) ? "hard" : "conditional", code: active(job) ? "legacy-active" : "legacy-unreviewed", title: job.title, detail: active(job) ? "同目录原会话仍在排队、运行或恢复，请先处理" : "原会话未纳入目标验收；目录仍可从原会话访问，结项只管理工作目标", jobId: job.id });
    for (const intent of this.state.intents) if (intent.source.projectId === projectId && intent.state === "pending") blockers.push({ id: `pending-action:${intent.id}`, severity: "hard", code: "pending-action", title: intent.proposal.title, detail: "仍有未确认的承接、返工或恢复操作，请重试或核实取消", workId: intent.source.workId });
    const facts = { projectId, projectRevision: project.revision, projectName: project.name, cwd: project.cwd, work, jobs: jobs.map(sourceJob), blockers };
    return { ...facts, workbenchRevision: workspace.revision, fingerprint: workbenchFingerprint(facts) };
  }
  async previewClose(value: unknown): Promise<ProjectClosePreview> {
    const input = z.object({ projectId: identity }).strict().parse(value); await this.chain.catch(() => {}); await this.load(); await this.assertOpen(input.projectId);
    const summary = await this.closeSummary(input.projectId), now = this.now(), preview = { ...summary, id: randomUUID(), createdAt: now, expiresAt: now + WORK_ACTION_LIMITS.previewMs, actionRevision: this.state.revision };
    this.closePreviews.set(preview.id, preview); while (this.closePreviews.size > 10) this.closePreviews.delete(this.closePreviews.keys().next().value!); return structuredClone(preview);
  }
  closeProject(value: unknown) {
    const input = closeProjectSchema.parse(value);
    return this.queue(async () => {
      const recorded = this.state.handoffs.find(handoff => handoff.requestId === input.requestId);
      if (recorded) { if (recorded.commandFingerprint !== workbenchFingerprint(input) || recorded.kind !== "close") throw Error("交接请求身份冲突"); return { view: this.view(), handoff: structuredClone(recorded) }; }
      if (this.state.intents.some(intent => intent.id === input.requestId)) throw Error("该请求已用于工作动作");
      this.expect(input.expectedRevision); const preview = this.closePreviews.get(input.previewId);
      if (!preview || preview.expiresAt < this.now() || preview.actionRevision !== input.expectedRevision) throw Error("结项预览已过期，请重新检查");
      return this.projectLock(preview.projectId, async () => {
        await this.assertOpen(preview.projectId);
        if (!this.options.acquireLease) throw Error("无法锁定项目运行，未执行结项");
        const release = await this.options.acquireLease(preview.cwd, `project-close-${randomUUID()}`);
        try {
          const current = await this.closeSummary(preview.projectId);
          if (current.fingerprint !== preview.fingerprint) throw Error("项目状态已变化，请重新预览结项条件");
          if (current.blockers.some(blocker => blocker.severity === "hard")) throw Error("项目仍有未结束或未执行的工作，不能结项");
          const conditional = current.blockers.filter(blocker => blocker.severity === "conditional");
          if (new Set(input.conditions.map(condition => condition.blockerId)).size !== input.conditions.length || input.conditions.length !== conditional.length || conditional.some(blocker => !input.conditions.some(condition => condition.blockerId === blocker.id))) throw Error("请逐项说明所有未接受工作的交接责任，不能遗漏或增加未知条件");
          const handoff: ProjectHandoff = { id: randomUUID(), projectId: current.projectId, requestId: input.requestId, commandFingerprint: workbenchFingerprint(input), at: this.now(), kind: "close", status: conditional.length ? "conditional" : "complete", note: input.note, conditions: input.conditions, snapshot: current, previousId: this.latest(current.projectId)?.id };
          const next = structuredClone(this.state); next.handoffs.push(handoff); next.revision++; await this.commit(next); return { view: this.view(), handoff: structuredClone(handoff) };
        } finally { await release(); }
      });
    });
  }
  reopenProject(value: unknown) {
    const input = reopenProjectSchema.parse(value);
    return this.queue(async () => {
      const recorded = this.state.handoffs.find(handoff => handoff.requestId === input.requestId);
      if (recorded) { if (recorded.commandFingerprint !== workbenchFingerprint(input) || recorded.kind !== "reopen") throw Error("交接请求身份冲突"); return { view: this.view(), handoff: structuredClone(recorded) }; }
      if (this.state.intents.some(intent => intent.id === input.requestId)) throw Error("该请求已用于工作动作");
      this.expect(input.expectedRevision);
      return this.projectLock(input.projectId, async () => {
        const previous = this.latest(input.projectId); if (previous?.kind !== "close") throw Error("项目尚未结项");
        const handoff: ProjectHandoff = { id: randomUUID(), projectId: input.projectId, requestId: input.requestId, commandFingerprint: workbenchFingerprint(input), at: this.now(), kind: "reopen", status: "open", note: input.note, conditions: [], previousId: previous.id };
        const next = structuredClone(this.state); next.handoffs.push(handoff); next.revision++; await this.commit(next); return { view: this.view(), handoff: structuredClone(handoff) };
      });
    });
  }
  async drain() { await Promise.allSettled([this.chain, this.loading, ...this.projectQueues.values()]); }
  async shutdown() { this.closing = true; await this.drain(); }
}
