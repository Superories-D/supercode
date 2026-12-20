import { createHash, randomUUID } from "node:crypto";
import type { atomicWrite } from "../core/store";
import type { Snapshot } from "../shared/types";
import type { WindowsWorkbenchView } from "../shared/windows-workbench";
import { knowledgeContentSchema, knowledgeSaveInputSchema, type ContextView, type KnowledgeNote, type KnowledgeSaveInput } from "../shared/windows-context";
import {
  continuityReadSchema, handoffPreviewSchema, handoffCreateSchema, handoffCheckSchema, handoffConfirmSchema, handoffArchiveSchema,
  decisionSaveSchema, decisionCheckSchema, decisionReviewInputSchema, decisionArchiveSchema, decisionPublishSchema, decisionPublicationReconcileSchema, decisionHistorySchema,
  type ContinuityState, type ContinuityView, type DecisionPublication, type DecisionRecord,
} from "../shared/windows-continuity";
import { WindowsContinuityStore, continuityFingerprint as fingerprint } from "./windows-continuity-store";
import { captureContinuityFrame, checkHandoff, checkDecision, decisionImpacts, decisionSources, decisionKnowledgeContent } from "./windows-continuity-model";

export interface WindowsContinuityOptions {
  platform?: NodeJS.Platform; readWorkbench: () => Promise<WindowsWorkbenchView>; snapshot: () => Snapshot;
  knowledge?: { read: () => Promise<ContextView>; save: (input: KnowledgeSaveInput) => Promise<{ note: KnowledgeNote }> };
  write?: typeof atomicWrite; now?: () => number;
}
/** Local, explicit continuity records. It cannot enqueue, start, approve or
 * resume a Job. A confirmation means source drift was checked, not execution. */
export class WindowsContinuity {
  readonly store: WindowsContinuityStore;
  constructor(root: string, private readonly options: WindowsContinuityOptions) { this.store = new WindowsContinuityStore(root, options); }
  private now() { return this.options.now?.() ?? Date.now(); }
  private view(resultId?: string, projectId?: string): ContinuityView {
    const { receipts: _receipts, versions: _versions, ...state } = structuredClone(this.store.state);
    return { ...state, ...(projectId ? { handoffs: state.handoffs.filter(record => record.projectId === projectId), decisions: state.decisions.filter(record => record.content.projectId === projectId), publications: state.publications.filter(record => state.decisions.some(decision => decision.id === record.decisionId && decision.content.projectId === projectId)) } : {}), ...(this.store.issue ? { issue: this.store.issue } : {}), ...(resultId ? { resultId } : {}) };
  }
  private receipt(command: string, input: { requestId: string }) {
    const existing = this.store.state.receipts.find(receipt => receipt.requestId === input.requestId);
    if (existing && (existing.command !== command || existing.fingerprint !== fingerprint(input))) throw Error("交接或决策请求身份已用于其他内容，请保留原请求后重试。");
    return existing;
  }
  private expect(revision: number) { if (revision !== this.store.state.revision) throw Error("交接与决策记录已有新版本，请保留输入并重新读取后确认。"); }
  private appendReceipt(next: ContinuityState, command: string, input: { requestId: string }, resultId: string) {
    if (next.receipts.length >= 10000) throw Error("交接与决策收据已达到容量，请先检查保留策略。");
    next.receipts.push({ requestId: input.requestId, command, fingerprint: fingerprint(input), resultId });
  }
  private mutate(command: string, input: { requestId: string; expectedRevision: number }, change: (next: ContinuityState) => Promise<string> | string) {
    return this.store.enqueue(async () => {
      const previous = this.receipt(command, input); if (previous) return this.view(previous.resultId);
      this.expect(input.expectedRevision); const next = structuredClone(this.store.state), resultId = await change(next);
      this.appendReceipt(next, command, input, resultId); next.revision++; await this.store.commit(next); return this.view(resultId);
    });
  }
  async read(args?: unknown) { const input = continuityReadSchema.parse(args ?? {}); await this.store.read(); return this.view(undefined, input.projectId); }
  async reload(args?: unknown) { const input = continuityReadSchema.parse(args ?? {}); await this.store.reload(); return this.view(undefined, input.projectId); }
  async drain() { await this.store.drain(); }
  private async workbench() { const value = await this.options.readWorkbench(); if (value.issue) throw Error(`工作目标来源尚未核实：${value.issue}`); return value; }
  private activeProject(view: WindowsWorkbenchView, projectId: string) { if (!view.projects.some(project => project.id === projectId && project.archivedAt === undefined)) throw Error("原项目已不存在或已归档，请先恢复项目。"); }
  private decision(next: ContinuityState, id: string) { const record = next.decisions.find(value => value.id === id); if (!record) throw Error("这个决策已不存在，请刷新后重新选择。"); return record; }
  private version(next: ContinuityState, record: DecisionRecord) { if (next.versions.length >= 4000) throw Error("决策版本记录已达到容量，请先导出并检查保留记录。"); next.versions.push({ id: randomUUID(), decisionId: record.id, revision: record.revision, content: structuredClone(record.content), at: this.now() }); }
  private async publish(command: string, raw: unknown) {
    const input = decisionPublishSchema.parse(raw);
    return this.store.enqueue(async () => {
      const known = this.receipt(command, input); if (known) return this.view(known.resultId);
      if (!this.options.knowledge) throw Error("当前入口尚未连接项目知识库，请稍后重试。");
      let publication = this.store.state.publications.find(value => value.requestId === input.requestId);
      if (publication && publication.fingerprint !== fingerprint(input)) throw Error("这个资料发布请求已用于其他决策内容。");
      if (publication?.state === "abandoned") throw Error("这条资料发布已确认取消，请核对决策后重新发布。");
      if (!publication) {
        this.expect(input.expectedRevision); const record = this.decision(this.store.state, input.id), workbench = await this.workbench(); this.activeProject(workbench, record.content.projectId);
        if (record.revision !== input.decisionRevision || record.archivedAt !== undefined || record.content.status !== "decided") throw Error("请重新预览当前已确定的决策，再保存为可选资料。");
        const context = await this.options.knowledge.read(), note = knowledgeContentSchema.parse(decisionKnowledgeContent(record));
        const next = structuredClone(this.store.state); if (next.publications.length >= 1000) throw Error("决策资料发布记录已达到容量。");
        publication = { id: randomUUID(), requestId: input.requestId, fingerprint: fingerprint(input), decisionId: record.id, decisionRevision: record.revision, createdAt: this.now(), state: "pending", input: knowledgeSaveInputSchema.parse({ revision: context.revision, requestId: randomUUID(), note }) };
        next.publications.push(publication); next.revision++; await this.store.commit(next);
      }
      try {
        const result = await this.options.knowledge.save(publication.input), next = structuredClone(this.store.state), pending = next.publications.find(value => value.id === publication!.id)!;
        pending.state = "published"; pending.noteId = result.note.id; pending.noteRevision = 1; delete pending.issue;
        this.appendReceipt(next, command, input, pending.id); next.revision++; await this.store.commit(next); return this.view(pending.id);
      } catch (error) {
        const next = structuredClone(this.store.state), pending = next.publications.find(value => value.id === publication!.id)!;
        pending.issue = (error instanceof Error ? error.message : String(error)).slice(0, 2000); next.revision++;
        try { await this.store.commit(next); } catch { /* Keep the durable original intent; never invent a successful note. */ }
        throw error;
      }
    });
  }
  private async reconcilePublication(command: string, raw: unknown) {
    const input = decisionPublicationReconcileSchema.parse(raw);
    return this.mutate(command, input, async next => {
      if (!this.options.knowledge) throw Error("当前入口尚未连接项目知识库，请稍后重试。");
      const publication = next.publications.find(value => value.id === input.publicationId); if (!publication) throw Error("资料发布记录已不存在。");
      if (publication.state !== "pending") return publication.id;
      const context = await this.options.knowledge.read(), receipt = context.receipts.find(value => value.requestId === publication.input.requestId);
      if (receipt) {
        const signature = createHash("sha256").update(JSON.stringify(publication.input)).digest("hex");
        if (receipt.fingerprint !== signature || !context.notes.some(note => note.id === receipt.noteId)) throw Error("知识库收据与原发布内容不一致，请保留记录并检查。");
        publication.state = "published"; publication.noteId = receipt.noteId; publication.noteRevision = 1; delete publication.issue;
      } else if (input.abandonIfMissing) { publication.state = "abandoned"; delete publication.issue; }
      else publication.issue = "知识库尚无这条发布的收据，可重试原请求或明确取消后重新发布。";
      return publication.id;
    });
  }
  async handle(command: string, raw?: unknown): Promise<unknown> {
    this.store.windows();
    if (command === "windows.continuity.read") return this.read(raw);
    if (command === "windows.continuity.reload") return this.reload(raw);
    if (command === "windows.continuity.handoff.preview") {
      const input = handoffPreviewSchema.parse(raw); await this.store.read(); const workbench = await this.workbench(); this.activeProject(workbench, input.source.projectId);
      return captureContinuityFrame(input.source, workbench, this.options.snapshot(), this.store.state, this.now());
    }
    if (command === "windows.continuity.handoff.create") {
      const input = handoffCreateSchema.parse(raw);
      return this.mutate(command, input, async next => {
        const workbench = await this.workbench(); this.activeProject(workbench, input.source.projectId);
        const frame = captureContinuityFrame(input.source, workbench, this.options.snapshot(), next, this.now());
        if (frame.fingerprint !== input.fingerprint) throw Error("交接现场已经变化，请保留说明并重新预览后保存。");
        if (next.handoffs.length >= 500) throw Error("交接记录已达到容量，请先检查保留记录。");
        const id = randomUUID(); next.handoffs.push({ ...input.notes, id, revision: 1, projectId: frame.project.id, itemId: frame.work.id, frame, createdAt: this.now(), acknowledgements: [] }); return id;
      });
    }
    if (command === "windows.continuity.handoff.check") {
      const input = handoffCheckSchema.parse(raw); await this.store.read(); const record = this.store.state.handoffs.find(value => value.id === input.id); if (!record) throw Error("这个交接已不存在，请刷新后重新选择。");
      return checkHandoff(record, await this.workbench(), this.options.snapshot(), this.store.state, this.now());
    }
    if (command === "windows.continuity.handoff.confirm") {
      const input = handoffConfirmSchema.parse(raw); return this.mutate(command, input, async next => {
        const record = next.handoffs.find(value => value.id === input.id); if (!record || record.archivedAt !== undefined) throw Error("这个交接已不存在或已归档，请重新选择。");
        const check = checkHandoff(record, await this.workbench(), this.options.snapshot(), next, this.now());
        if (!check.available || !check.location) throw Error("原交接位置暂不可继续，请先处理核对结果。");
        if (check.fingerprint !== input.fingerprint) throw Error("接回核对之后现场再次变化，请重新核对再确认。");
        if (record.acknowledgements.length >= 100) throw Error("这份交接的接回记录已达到容量，请建立新交接。");
        record.acknowledgements.push({ id: randomUUID(), at: this.now(), fingerprint: check.fingerprint, note: input.note, differences: check.differences, location: check.location }); record.revision++; return record.id;
      });
    }
    if (command === "windows.continuity.handoff.archive") {
      const input = handoffArchiveSchema.parse(raw); return this.mutate(command, input, next => { const record = next.handoffs.find(value => value.id === input.id); if (!record) throw Error("这个交接已不存在，请刷新后重新选择。"); if (input.archived) record.archivedAt = this.now(); else delete record.archivedAt; record.revision++; return record.id; });
    }
    if (command === "windows.continuity.decision.save") {
      const input = decisionSaveSchema.parse(raw); return this.mutate(command, input, async next => {
        const workbench = await this.workbench(); this.activeProject(workbench, input.decision.projectId);
        const old = input.id ? this.decision(next, input.id) : undefined;
        if (old && input.decisionRevision !== old.revision) throw Error("决策编辑基线已有变化，请比较并合并当前版本后再保存。");
        if (old && old.content.projectId !== input.decision.projectId) throw Error("决策不能移动到其他项目，请另建决策。");
        if (old?.archivedAt !== undefined) throw Error("请先恢复这条归档决策，再修改内容。");
        for (const itemId of [...input.decision.affectedItemIds, ...input.decision.nextActions.flatMap(action => action.itemId ? [action.itemId] : [])]) if (!workbench.items.some(item => item.id === itemId && item.projectId === input.decision.projectId)) throw Error("受影响目标或行动必须关联本项目中的真实目标。");
        for (const source of input.decision.sources) {
          if (source.kind === "handoff") { if (!next.handoffs.some(handoff => handoff.id === source.handoffId && handoff.projectId === input.decision.projectId)) throw Error("决策交接来源不存在或不属于本项目。"); }
          else if (!workbench.items.some(item => item.id === source.itemId && item.projectId === input.decision.projectId && (!source.runId || item.runs.some(run => run.id === source.runId)))) throw Error("决策工作来源不存在或运行不属于本目标。");
        }
        if (!old && next.decisions.length >= 500) throw Error("决策记录已达到容量，请先检查保留记录。");
        const at = this.now(), id = old?.id ?? randomUUID(), currentImpact = decisionImpacts(input.decision.affectedItemIds, workbench);
        const record: DecisionRecord = { id, revision: (old?.revision ?? 0) + 1, content: input.decision, createdAt: old?.createdAt ?? at, updatedAt: at, baseline: currentImpact.map(value => old?.baseline.find(before => before.itemId === value.itemId) || value), sourceBaseline: decisionSources(input.decision, workbench, next).map(source => old?.sourceBaseline.find(before => before.key === source.key) || source), reviews: old?.reviews || [] };
        if (old) next.decisions[next.decisions.indexOf(old)] = record; else next.decisions.push(record); this.version(next, record); return id;
      });
    }
    if (command === "windows.continuity.decision.check" || command === "windows.continuity.decision.previewSource") {
      const input = decisionCheckSchema.parse(raw); await this.store.read(); const record = this.decision(this.store.state, input.id), check = checkDecision(record, await this.workbench(), this.store.state, this.now());
      return command.endsWith("previewSource") ? { decisionId: record.id, decisionRevision: record.revision, note: knowledgeContentSchema.parse(decisionKnowledgeContent(record)), check } : check;
    }
    if (command === "windows.continuity.decision.review") {
      const input = decisionReviewInputSchema.parse(raw); return this.mutate(command, input, async next => {
        const record = this.decision(next, input.id); if (record.archivedAt !== undefined) throw Error("请先恢复这条归档决策，再复核。");
        const check = checkDecision(record, await this.workbench(), next, this.now()); if (check.fingerprint !== input.fingerprint) throw Error("决策影响已在核对后变化，请重新核对再复核。");
        if (input.outcome === "affirm" && (record.content.status !== "decided" || check.issues.length)) throw Error("请先解决来源问题并确定方案，再确认决策继续适用。");
        if (record.reviews.length >= 100) throw Error("决策复核记录已达到容量，请另建后续决策。");
        record.reviews.push({ id: randomUUID(), at: this.now(), outcome: input.outcome, note: input.note, fingerprint: check.fingerprint, impact: check.impact.map(({ changed: _changed, ...value }) => value), decisionRevision: record.revision });
        record.baseline = check.impact.map(({ changed: _changed, ...value }) => value); record.sourceBaseline = check.sources.map(({ changed: _changed, ...value }) => value); record.content.status = input.outcome === "affirm" ? "decided" : input.outcome === "reopen" ? "open" : "retired"; record.revision++; record.updatedAt = this.now(); this.version(next, record); return record.id;
      });
    }
    if (command === "windows.continuity.decision.archive") {
      const input = decisionArchiveSchema.parse(raw); return this.mutate(command, input, next => { const record = this.decision(next, input.id); if (input.archived) record.archivedAt = this.now(); else delete record.archivedAt; record.revision++; record.updatedAt = this.now(); return record.id; });
    }
    if (command === "windows.continuity.decision.history") { const input = decisionHistorySchema.parse(raw); await this.store.read(); this.decision(this.store.state, input.id); return structuredClone(this.store.state.versions.filter(value => value.decisionId === input.id)); }
    if (command === "windows.continuity.decision.publish") return this.publish(command, raw);
    if (command === "windows.continuity.publication.reconcile") return this.reconcilePublication(command, raw);
    throw Error("不支持的工作交接或决策命令");
  }
}
