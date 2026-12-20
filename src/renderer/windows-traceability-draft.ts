import { z } from "zod";
import { traceLinkSchema, traceMapInputSchema, traceAuditInputSchema, type TraceReport, type TraceState } from "../shared/windows-traceability";

const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/);
export const traceDraftSchema = z.object({ version: z.literal(1), itemId: id, runId: id.optional(), planFingerprint: digest,
  baseLinks: z.array(traceLinkSchema).max(30), links: z.array(traceLinkSchema).max(30), note: z.string().max(8000),
}).strict();
export type TraceDraft = z.infer<typeof traceDraftSchema>;
export const tracePendingSchema = z.discriminatedUnion("kind", [
  z.object({ version: z.literal(1), itemId: id, kind: z.literal("mapping"), input: traceMapInputSchema }).strict().refine(value => value.itemId === value.input.itemId),
  z.object({ version: z.literal(1), itemId: id, kind: z.literal("audit"), input: traceAuditInputSchema }).strict(),
]);
export type TracePending = z.infer<typeof tracePendingSchema>;
export const traceReportLinks = (report: TraceReport) => report.rows.filter(row => !row.stepId).map(row => ({ criterionId: row.criterion.id, stepIds: row.ownerIds }));
export const traceLinksIdentity = (links: TraceDraft["links"]) => JSON.stringify(links.map(link => ({ criterionId: link.criterionId, stepIds: [...link.stepIds].sort() })).sort((a, b) => a.criterionId.localeCompare(b.criterionId)));
export const traceDraftFromReport = (report: TraceReport, note = ""): TraceDraft => ({ version: 1, itemId: report.itemId, runId: report.runId, planFingerprint: report.planFingerprint, baseLinks: traceReportLinks(report), links: traceReportLinks(report), note });
export function traceDraftStatus(draft: TraceDraft | undefined, report: TraceReport | undefined) {
  const linksChanged = !!draft && traceLinksIdentity(draft.links) !== traceLinksIdentity(draft.baseLinks);
  const sourceChanged = !!draft && !!report && (draft.itemId !== report.itemId || draft.runId !== report.runId || draft.planFingerprint !== report.planFingerprint || traceLinksIdentity(draft.baseLinks) !== traceLinksIdentity(traceReportLinks(report)));
  const valid = !!report && !!draft && draft.links.every(link => report.rows.some(row => !row.stepId && row.criterion.id === link.criterionId) && link.stepIds.every(stepId => report.rows.some(row => row.stageStates.some(stage => stage.stepId === stepId)) || report.orphanStepIds.includes(stepId)));
  return { linksChanged, sourceChanged, canRebase: valid && draft?.itemId === report?.itemId && draft?.runId === report?.runId, dirty: linksChanged || !!draft?.note.trim(), canAudit: !!report && !linksChanged && !sourceChanged };
}
export function rebaseTraceDraft(draft: TraceDraft, report: TraceReport): TraceDraft {
  if (!traceDraftStatus(draft, report).canRebase) throw Error("草稿中的条件或阶段已不存在，请复制后逐项合并。");
  const next = traceDraftFromReport(report, draft.note); next.links = next.links.map(link => draft.links.find(value => value.criterionId === link.criterionId) ?? link); return next;
}
/** Read the authoritative receipt before retiring an unknown renderer request. */
export function tracePendingResult(pending: TracePending, state: TraceState): "saved" | "absent" {
  const receipt = state.receipts.find(value => value.requestId === pending.input.requestId); if (!receipt) return "absent";
  const valid = pending.kind === "mapping" ? state.mappings.some(value => value.id === receipt.resultId && value.itemId === pending.itemId && value.planFingerprint === pending.input.planFingerprint && traceLinksIdentity(value.links) === traceLinksIdentity(pending.input.links))
    : state.audits.some(value => value.id === receipt.resultId && value.itemId === pending.itemId && value.requestId === pending.input.requestId && value.report.id === pending.input.reportId && value.note === pending.input.note.trim());
  if (!valid) throw Error("追溯保存回执与当前目标不一致，请保留待确认请求。"); return "saved";
}
