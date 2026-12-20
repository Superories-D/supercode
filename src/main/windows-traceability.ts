import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import type { atomicWrite } from "../core/store";
import { verifyDelivery } from "../core/delivery";
import type { DeliveryFinding } from "../shared/delivery";
import { windowsWorkExecutionContent, type WindowsWorkItemView, type WindowsCriterion } from "../shared/windows-workbench";
import { traceStateSchema, traceMapInputSchema, traceAuditInputSchema, type TraceState, type TraceReport } from "../shared/windows-traceability";
import { workbenchFingerprint as hash } from "./windows-workbench-store";
import { WindowsUncertainWrite, writeWindowsJson, writeWindowsBackup } from "./windows-durable-json";
const id = z.string().uuid();
const selection = z.object({ itemId: id, runId: id.optional() }).strict();
const findingIdentity = (finding: DeliveryFinding) => hash({ check: finding.check, status: finding.status, code: finding.code, sha256: finding.sha256, bytes: finding.bytes });
export class WindowsTraceability {
  private state: TraceState = { version: 1, revision: 0, mappings: [], audits: [], receipts: [] }; private loaded?: Promise<void>; private chain: Promise<unknown> = Promise.resolve(); private uncertain?: Error; private reports = new Map<string, TraceReport>();
  constructor(private options: { root: string; item: (id: string) => Promise<WindowsWorkItemView>; acquireLease?: (cwd: string, ownerId: string) => Promise<() => void | Promise<void>>; write?: typeof atomicWrite; now?: () => number }) {}
  private get file() { return path.join(this.options.root, "windows-traceability.json"); } private now() { return (this.options.now ?? Date.now)(); }
  private load() { this.loaded ??= (async () => { try { const info = await fs.lstat(this.file); if (!info.isFile() || info.isSymbolicLink() || info.size > 48 * 1024 * 1024) throw Error("size"); const state = traceStateSchema.parse(JSON.parse(await fs.readFile(this.file, "utf8"))); if (new Set(state.mappings.map(value => value.id)).size !== state.mappings.length || new Set(state.audits.map(value => value.id)).size !== state.audits.length || new Set(state.receipts.map(value => value.requestId)).size !== state.receipts.length || state.receipts.some(receipt => !state.mappings.some(value => value.id === receipt.resultId) && !state.audits.some(value => value.id === receipt.resultId))) throw Error("identity"); for (const audit of state.audits) if (this.reportHash(audit.report) !== audit.report.fingerprint) throw Error("evidence"); this.state = state; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw Error("验收追溯记录无法校验，原文件已保留。"); } })(); return this.loaded; }
  private queue<T>(action: () => Promise<T>) { const pending = this.chain.catch(() => {}).then(async () => { await this.load(); if (this.uncertain) throw this.uncertain; return action(); }); this.chain = pending; return pending; }
  private async commit(next: TraceState) { const parsed = traceStateSchema.parse(next), raw = JSON.stringify(parsed); if (Buffer.byteLength(raw) > 48 * 1024 * 1024) throw Error("验收追溯记录已达到容量上限，请导出历史并检查保留空间。"); if (this.state.revision) await writeWindowsBackup(this.file + ".previous", JSON.stringify(this.state), this.options.write); try { await writeWindowsJson(this.file, raw, this.state.revision ? JSON.stringify(this.state) : undefined, this.options.write); } catch (error) { if (error instanceof WindowsUncertainWrite) this.uncertain = error; throw error; } this.state = parsed; }
  async read(value: unknown) { const input = z.object({ itemId: id }).strict().parse(value); await this.chain.catch(() => {}); await this.load(); return { ...structuredClone(this.state), mappings: this.state.mappings.filter(map => map.itemId === input.itemId), audits: this.state.audits.filter(audit => audit.itemId === input.itemId), ...(this.uncertain ? { issue: this.uncertain.message } : {}) }; }
  private source(view: WindowsWorkItemView, runId?: string) { const run = runId ? view.item.runs.find(run => run.id === runId) : undefined; if (runId && !run) throw Error("验收追溯关联的运行不存在"); const content = run?.frozen.item ?? view.item, planFingerprint = hash(windowsWorkExecutionContent(content)), runView = run && view.runs.find(value => value.runId === run.id); return { content, run, runView, planFingerprint, cwd: run?.frozen.project.cwd ?? view.project.cwd, fingerprint: hash({ content: windowsWorkExecutionContent(content), current: windowsWorkExecutionContent(view.item), project: view.project, run, runView, reviews: view.item.reviews.filter(review => review.runId === runId) }) }; }
  private reportHash(report: TraceReport) { const { id: _id, checkedAt: _time, fingerprint: _fingerprint, ...body } = report; return hash(body); }
  saveMap(value: unknown) { const input = traceMapInputSchema.parse(value); return this.queue(async () => {
    const receipt = this.state.receipts.find(value => value.requestId === input.requestId); if (receipt) { if (receipt.fingerprint !== hash(input)) throw Error("验收追溯请求编号已用于其他内容"); return { revision: this.state.revision, mapping: structuredClone(this.state.mappings.find(value => value.id === receipt.resultId)) }; }
    if (input.expectedRevision !== this.state.revision) throw Error("验收追溯记录已变化，请刷新后重新确认。"); const view = await this.options.item(input.itemId), source = this.source(view, input.runId); if (source.planFingerprint !== input.planFingerprint || view.item.archivedAt || view.project.archivedAt) throw Error("工作约定已变化，请重新读取后关联责任阶段。");
    if (new Set(input.links.map(link => link.criterionId)).size !== input.links.length || input.links.some(link => !source.content.criteria.some(criterion => criterion.id === link.criterionId) || link.stepIds.some(id => !source.content.steps.some(step => step.id === id)))) throw Error("验收追溯只能关联本版条件与阶段");
    const next = structuredClone(this.state), mapping = { id: randomUUID(), itemId: input.itemId, planFingerprint: source.planFingerprint, links: input.links, createdAt: this.now() }; next.mappings.push(mapping); next.receipts.push({ requestId: input.requestId, fingerprint: hash(input), resultId: mapping.id }); next.revision++; await this.commit(next); return { revision: next.revision, mapping };
  }); }
  private async inspect(input: z.infer<typeof selection>): Promise<TraceReport> {
    const view = await this.options.item(input.itemId), source = this.source(view, input.runId), release = await this.options.acquireLease?.(source.cwd, randomUUID());
    try {
      const mapping = this.state.mappings.filter(map => map.itemId === input.itemId && map.planFingerprint === source.planFingerprint).at(-1), rows: TraceReport["rows"] = [], gaps: TraceReport["gaps"] = [];
      const group = async (criteria: WindowsCriterion[], stepId?: string) => {
        const review = source.run && view.item.reviews.filter(review => review.runId === source.run!.id && review.stepId === stepId).at(-1), evidence = stepId ? source.runView?.jobs.find(job => job.stepId === stepId)?.evidenceFingerprint : source.runView?.evidenceFingerprint;
        const deliverable = criteria.filter((criterion): criterion is Extract<WindowsCriterion, { kind: "delivery" }> => criterion.kind === "delivery"), checks = deliverable.map(criterion => criterion.deliveryCheck), report = checks.length ? await verifyDelivery(source.cwd, checks, { revision: view.item.revision, source: "manual" }) : undefined;
        for (const criterion of criteria) {
          const key = `${stepId ?? "goal"}:${criterion.id}`, ownerIds = stepId ? [stepId] : mapping?.links.find(link => link.criterionId === criterion.id)?.stepIds ?? [], outcome = review?.criteria.find(value => value.criterionId === criterion.id)?.outcome ?? "unverified";
          const finding = criterion.kind === "delivery" ? report?.findings[deliverable.findIndex(value => value.id === criterion.id)] : undefined;
          // Passing an existence/content predicate again does not mean the bytes
          // accepted by a person (or recorded at stage completion) are unchanged.
          const recorded = finding && (outcome === "accepted" ? review?.deliveryEvidence : stepId ? source.runView?.jobs.find(job => job.stepId === stepId)?.delivery : undefined)?.findings.find(previous => hash(previous.check) === hash(finding.check));
          const findingChanged = !!finding && (outcome === "accepted" ? !recorded || findingIdentity(recorded) !== findingIdentity(finding) : !!recorded && findingIdentity(recorded) !== findingIdentity(finding));
          const human = review && (review.evidenceFingerprint !== evidence || outcome === "accepted" && findingChanged) ? "stale" as const : outcome;
          rows.push({ key, criterion, stepId, ownerIds, human, reviewId: review?.id, reviewedAt: review?.createdAt, finding, ...(findingChanged ? { findingChanged: true as const } : {}), stageStates: ownerIds.map(id => ({ stepId: id, title: source.content.steps.find(step => step.id === id)!.title, state: source.runView?.jobs.find(job => job.stepId === id)?.state ?? "draft" })) });
          if (criterion.required) { if (!ownerIds.length) gaps.push({ key, code: "unmapped", text: criterion.text }); if ((criterion.kind === "manual" || !stepId) && human !== "accepted") gaps.push({ key, code: human === "failed" ? "failed" : human === "stale" ? "stale" : "unverified", text: criterion.text }); if (findingChanged && !gaps.some(gap => gap.key === key && gap.code === "stale")) gaps.push({ key, code: "stale", text: criterion.text }); if (finding && finding.status !== "passed") gaps.push({ key, code: finding.status === "failed" ? "failed" : "unverified", text: `${criterion.text} · ${finding.check.path}` }); }
        }
      };
      await group(source.content.criteria); for (const step of source.content.steps) await group(step.criteria, step.id);
      if (!rows.length) gaps.push({ key: "empty", code: "empty", text: "这份工作约定尚未定义可追溯的验收条件" });
      if (this.source(await this.options.item(input.itemId), input.runId).fingerprint !== source.fingerprint) throw Error("核对期间工作来源已变化，请重新检查验收追溯。");
      const used = new Set(rows.flatMap(row => row.ownerIds)), report: TraceReport = { id: randomUUID(), itemId: view.item.id, projectId: view.project.id, runId: input.runId, checkedAt: this.now(), planFingerprint: source.planFingerprint, sourceFingerprint: source.fingerprint, fingerprint: "", mappingId: mapping?.id, mappingCurrent: !!mapping, currentGoalMatches: hash(windowsWorkExecutionContent(view.item)) === source.planFingerprint, rows, gaps, orphanStepIds: source.content.steps.filter(step => !used.has(step.id)).map(step => step.id) }; report.fingerprint = this.reportHash(report); return report;
    } finally { await release?.(); }
  }
  inspectTrace(value: unknown) { const input = selection.parse(value); return this.queue(async () => { const report = await this.inspect(input); this.reports.set(report.id, report); while (this.reports.size > 10) this.reports.delete(this.reports.keys().next().value!); return report; }); }
  audit(value: unknown) { const input = traceAuditInputSchema.parse(value); return this.queue(async () => {
    const receipt = this.state.receipts.find(value => value.requestId === input.requestId); if (receipt) { if (receipt.fingerprint !== hash(input)) throw Error("验收追溯请求编号已用于其他内容"); return structuredClone(this.state.audits.find(value => value.id === receipt.resultId)); }
    if (input.expectedRevision !== this.state.revision) throw Error("验收追溯记录已变化，请刷新后重新确认。"); const report = this.reports.get(input.reportId); if (!report || this.now() - report.checkedAt > 10 * 60_000) throw Error("验收追溯检查已过期，请重新检查。"); const current = await this.inspect({ itemId: report.itemId, runId: report.runId }); if (current.fingerprint !== report.fingerprint) throw Error("验收条件、证据或责任关系已变化，请重新检查后记录结论。");
    const next = structuredClone(this.state), audit = { id: randomUUID(), requestId: input.requestId, itemId: report.itemId, createdAt: this.now(), note: input.note, report }; next.audits.push(audit); next.receipts.push({ requestId: input.requestId, fingerprint: hash(input), resultId: audit.id }); next.revision++; await this.commit(next); return structuredClone(audit);
  }); }
  async export(value: unknown) { const input = z.object({ id }).strict().parse(value); await this.chain.catch(() => {}); await this.load(); const audit = this.state.audits.find(audit => audit.id === input.id); if (!audit) throw Error("验收追溯结论不存在"); const content = JSON.stringify({ format: "codex-relay-traceability", version: 1, audit }, null, 2) + "\n"; return { fileName: `traceability-${audit.id}.json`, content, sha256: createHash("sha256").update(content).digest("hex") }; }
  async drain() { await this.chain.catch(() => {}); }
}
