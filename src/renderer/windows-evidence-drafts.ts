import { z } from "zod";
import { baselineCaptureInputSchema, baselineDecisionInputSchema, baselineArchiveInputSchema, type BaselineState } from "../shared/windows-baselines";
const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/);
const base = { version: z.literal(1), itemId: id, baselineId: id };
export const baselinePendingSchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("capture"), input: baselineCaptureInputSchema }).strict().refine(value => value.baselineId === value.input.previewId),
  z.object({ ...base, kind: z.literal("decision"), input: baselineDecisionInputSchema }).strict(),
  z.object({ ...base, kind: z.literal("archive"), input: baselineArchiveInputSchema }).strict().refine(value => value.baselineId === value.input.id),
]);
export type BaselinePending = z.infer<typeof baselinePendingSchema>;
const decisionDraftSchema = z.object({ baselineId: id, comparisonFingerprint: digest, outcome: baselineDecisionInputSchema.shape.outcome, note: z.string().max(8000) }).strict();
export const baselineDraftSchema = z.object({ version: z.literal(1), itemId: id,
  capture: z.object({ title: z.string().max(160), paths: z.string().max(60000), runId: z.union([id, z.literal("")]) }).strict(),
  decisions: z.array(decisionDraftSchema).max(150).default([]),
}).strict();
export type BaselineDraft = z.infer<typeof baselineDraftSchema>;
export function baselinePendingResult(command: BaselinePending, state: BaselineState): "saved" | "absent" {
  const baseline = state.baselines.find(value => value.id === command.baselineId);
  if (command.kind === "capture") { if (!baseline) return "absent"; if (baseline.itemId !== command.itemId) throw Error("文件基线回执与当前目标不一致，请保留原请求。"); return "saved"; }
  const receipt = state.receipts.find(value => value.requestId === command.input.requestId); if (!receipt) return "absent";
  if (!baseline || baseline.itemId !== command.itemId || (command.kind === "archive" ? receipt.kind !== "archive" || receipt.id !== baseline.id : receipt.kind === "archive" || !state.decisions.some(value => value.id === receipt.id && value.requestId === command.input.requestId && value.baselineId === baseline.id && value.note === command.input.note.trim() && value.outcome === command.input.outcome))) throw Error("文件基线回执与当前目标不一致，请保留原请求。");
  return "saved";
}
export function baselineDraftMatches(draft: BaselineDraft["decisions"][number] | undefined, baselineId: string, comparisonFingerprint: string) {
  return !draft || !draft.note.trim() || draft.baselineId === baselineId && draft.comparisonFingerprint === comparisonFingerprint;
}
