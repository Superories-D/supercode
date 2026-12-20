import { z } from "zod";
import { runConclusionInputSchema, type RunComparison, type RunConclusionInput } from "../shared/windows-run-comparisons";
const id = z.string().uuid();
const draftSchema = z.object({ version: z.literal(1), itemId: id, fingerprint: z.string().regex(/^[a-f0-9]{64}$/), leftRunId: id, rightRunId: id, decision: runConclusionInputSchema.shape.decision, note: z.string().max(8000) }).strict();
const pendingSchema = z.object({ version: z.literal(1), itemId: id, command: runConclusionInputSchema }).strict();
export type ComparisonDraft = z.infer<typeof draftSchema>;
export const comparisonPendingKey = (itemId: string) => `relay.windows.run-comparisons:${id.parse(itemId)}`;
export const comparisonDraftKey = (comparison: RunComparison) => `${comparisonPendingKey(comparison.itemId)}:draft:${comparison.fingerprint}`;
export function readComparisonDraft(raw: string | null, comparison: RunComparison): ComparisonDraft | undefined {
  if (!raw) return undefined;
  if (raw.length > 12000) throw Error("运行比较草稿无法校验，请保留原始内容。");
  const result = draftSchema.safeParse(JSON.parse(raw));
  if (!result.success || result.data.itemId !== comparison.itemId || result.data.fingerprint !== comparison.fingerprint || result.data.leftRunId !== comparison.left.runId || result.data.rightRunId !== comparison.right.runId) throw Error("运行比较草稿不属于当前两侧证据，请保留原始内容。");
  return result.data;
}
export function comparisonDraft(comparison: RunComparison, decision: ComparisonDraft["decision"], note: string) {
  return draftSchema.parse({ version: 1, itemId: comparison.itemId, fingerprint: comparison.fingerprint, leftRunId: comparison.left.runId, rightRunId: comparison.right.runId, decision, note });
}
export function readComparisonPending(raw: string | null, itemId: string): RunConclusionInput | undefined {
  if (!raw) return undefined;
  if (raw.length > 16000) throw Error("待确认运行比较请求过大，请保留原始内容。");
  const result = pendingSchema.safeParse(JSON.parse(raw));
  if (!result.success || result.data.itemId !== itemId) throw Error("待确认运行比较请求不属于当前目标，请保留原始内容。");
  return result.data.command;
}
export function saveComparisonPending(storage: Pick<Storage, "setItem" | "getItem">, itemId: string, command: RunConclusionInput) {
  const value = JSON.stringify(pendingSchema.parse({ version: 1, itemId, command })), key = comparisonPendingKey(itemId);
  storage.setItem(key, value);
  if (storage.getItem(key) !== value) throw Error("运行比较原请求尚未持久保存，请先保留输入。");
}
