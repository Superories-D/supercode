import { z } from "zod";
import { blueprintKindSchema, blueprintApplySchema, blueprintRetrySchema, blueprintDiscardSchema, type BlueprintsView } from "../shared/windows-blueprints";
const id = z.string().uuid();
export const blueprintLocalDraftSchema = z.object({ version: z.literal(1), projectId: id, kind: blueprintKindSchema, title: z.string().max(160), outcome: z.string().max(12000), constraints: z.string().max(25000), paths: z.string().max(16000), language: z.enum(["zh-CN", "zh-TW", "en", "ja"]) }).strict();
export type BlueprintLocalDraft = z.infer<typeof blueprintLocalDraftSchema>;
export const blueprintPendingSchema = z.discriminatedUnion("kind", [
  z.object({ projectId: id, kind: z.literal("apply"), input: blueprintApplySchema }).strict(),
  z.object({ projectId: id, kind: z.literal("retry"), input: blueprintRetrySchema }).strict(),
  z.object({ projectId: id, kind: z.literal("discard"), input: blueprintDiscardSchema }).strict(),
]);
export type BlueprintPending = z.infer<typeof blueprintPendingSchema>;
export function blueprintPendingRecord(pending: BlueprintPending, view: BlueprintsView) {
  const intentId = pending.kind === "apply" ? pending.input.previewId : pending.input.intentId;
  const intent = view.intents.find(value => value.id === intentId);
  if (intent && intent.preview.input.projectId !== pending.projectId) throw Error("起步操作回执属于其他项目，请保留原请求。");
  if (pending.kind !== "retry") {
    const receipt = view.receipts.find(value => value.requestId === pending.input.requestId);
    if (receipt && (!intent || receipt.intentId !== intentId || receipt.kind !== pending.kind)) throw Error("起步操作回执与原提交不一致，请保留原请求。");
    if (!receipt) return undefined;
  }
  return intent;
}
