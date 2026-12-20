import { z } from "zod";
import { feedbackCaptureInputSchema, feedbackImportInputSchema, feedbackDecideInputSchema, type FeedbackDecision, type FeedbackResponse, type FeedbackView, type FeedbackDetail } from "../shared/windows-feedback";

const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/), identityOrBlank = z.union([id, z.literal("")]);
const exportInputSchema = z.object({ requestId: id, previewId: id, fingerprint: digest }).strict();
const base = { version: z.literal(1), projectId: id, packageId: id };
export const feedbackPendingSchema = z.discriminatedUnion("kind", [
  z.object({ ...base, kind: z.literal("capture"), input: feedbackCaptureInputSchema }).strict(),
  z.object({ ...base, kind: z.literal("import"), externalId: id, rawSha256: digest, duplicateResponseId: id.optional(), input: feedbackImportInputSchema }).strict(),
  z.object({ ...base, kind: z.literal("decide"), input: feedbackDecideInputSchema }).strict(),
  z.object({ ...base, kind: z.literal("export"), manifestSha256: digest, input: exportInputSchema }).strict(),
]);
export type FeedbackPending = z.infer<typeof feedbackPendingSchema>;
export const feedbackDraftSchema = z.object({ version: z.literal(1), projectId: id,
  request: z.object({ deliveryId: identityOrBlank, title: z.string().max(200), questions: z.string().max(26000), language: z.enum(["zh-CN", "zh-TW", "en", "ja"]) }).strict(),
  decisions: z.array(z.object({ responseId: id, entryId: id, responseFingerprint: digest, decision: z.enum(["adopt", "decline", "clarify"]), note: z.string().max(8000) }).strict()).max(200),
  rework: z.array(z.object({ responseId: id, responseFingerprint: digest, entryIds: z.array(id).max(100) }).strict()).max(200),
}).strict();
export type FeedbackDraft = z.infer<typeof feedbackDraftSchema>;
export type FeedbackDecisionDraft = FeedbackDraft["decisions"][number];
export type FeedbackRecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type FeedbackRecovered<T> = { value?: T; raw?: string; issue?: string };
export const feedbackDraftKey = (projectId: string) => `relay.windows.external-feedback.v1:${projectId}:draft`;
export const feedbackPendingKey = (projectId: string) => `relay.windows.external-feedback.v1:${projectId}:pending`;
export const blankFeedbackDraft = (projectId: string, language: FeedbackDraft["request"]["language"]): FeedbackDraft => ({ version: 1, projectId, request: { deliveryId: "", title: "", questions: "", language }, decisions: [], rework: [] });
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Native save-dialog cancellation happens before an export receipt exists. */
export function feedbackExportCancelled(answer: unknown): boolean {
  if (!answer || typeof answer !== "object") return false;
  const value = answer as Record<string, unknown>; return value.canceled === true || value.cancelled === true || value.saved === false;
}
export function feedbackResponseDetailMatches(response: FeedbackResponse, detail: FeedbackDetail): boolean {
  return detail.entry.id === response.packageId && detail.entry.manifestSha256 === response.manifestSha256 && detail.entry.projectId === response.projectId
    && detail.payload.id === response.document.reviewId && detail.payload.fingerprint === response.document.requestFingerprint
    && detail.payload.delivery.id === response.document.deliveryId && detail.payload.delivery.manifestSha256 === response.document.deliveryManifestSha256
    && detail.payload.delivery.projectId === response.projectId && detail.payload.delivery.workId === response.workId && detail.payload.delivery.runId === response.runId;
}

export function readFeedbackDraft(storage: FeedbackRecoveryStorage | undefined, projectId: string): FeedbackRecovered<FeedbackDraft> {
  let raw: string | undefined;
  try { raw = storage?.getItem(feedbackDraftKey(projectId)) ?? undefined; if (!raw) return {}; if (raw.length > 2 * 1024 * 1024) throw Error("size"); const value = feedbackDraftSchema.parse(JSON.parse(raw)); if (value.projectId !== projectId) throw Error("identity"); return { raw, value }; }
  catch { return { raw, issue: "外部审阅草稿无法恢复，原记录已保留；请复制后再重新建立。" }; }
}
export function readFeedbackPending(storage: FeedbackRecoveryStorage | undefined, projectId: string): FeedbackRecovered<FeedbackPending> {
  let raw: string | undefined;
  try { raw = storage?.getItem(feedbackPendingKey(projectId)) ?? undefined; if (!raw) return {}; if (raw.length > 24000) throw Error("size"); const value = feedbackPendingSchema.parse(JSON.parse(raw)); if (value.projectId !== projectId) throw Error("identity"); return { raw, value }; }
  catch { return { raw, issue: "外部审阅原请求无法恢复，请保留记录并核对持久回执。" }; }
}
export function persistFeedbackDraft(storage: FeedbackRecoveryStorage, draft: FeedbackDraft) {
  const value = feedbackDraftSchema.parse(draft), previous = readFeedbackDraft(storage, value.projectId); if (previous.issue) throw Error(previous.issue);
  const raw = JSON.stringify(value); if (raw.length > 2 * 1024 * 1024) throw Error("外部审阅草稿超过本机保留范围，请复制内容后精简。");
  const key = feedbackDraftKey(value.projectId); storage.setItem(key, raw); if (storage.getItem(key) !== raw) throw Error("外部审阅草稿未能可靠保存，请复制或重试后再离开。"); return value;
}
export function persistFeedbackPending(storage: FeedbackRecoveryStorage, pending: FeedbackPending) {
  const value = feedbackPendingSchema.parse(pending), previous = readFeedbackPending(storage, value.projectId); if (previous.issue) throw Error(previous.issue);
  if (previous.value && !same(previous.value, value)) throw Error("另一条外部审阅操作仍待确认，请先核对原请求。");
  const key = feedbackPendingKey(value.projectId), raw = JSON.stringify(value); storage.setItem(key, raw); if (storage.getItem(key) !== raw) throw Error("外部审阅原请求未能可靠保存，本次操作尚未发送。"); return value;
}
export function clearFeedbackPending(storage: FeedbackRecoveryStorage, pending: FeedbackPending) {
  const existing = readFeedbackPending(storage, pending.projectId); if (existing.issue || existing.value && !same(existing.value, pending)) throw Error(existing.issue || "另一条外部审阅操作仍待确认，请先核对原请求。");
  const key = feedbackPendingKey(pending.projectId); storage.removeItem(key); if (storage.getItem(key) !== null) throw Error("外部审阅结果已返回，但本机请求标记未清除，请核对原请求。");
}
/** Only an explicit recovery action calls this after reading authoritative state. */
export function retainFeedbackLocal(storage: FeedbackRecoveryStorage, projectId: string, kind: "draft" | "pending", suffix: string) {
  id.parse(suffix); const key = kind === "draft" ? feedbackDraftKey(projectId) : feedbackPendingKey(projectId), raw = storage.getItem(key);
  if (raw) { const retained = `${key}:retained:${suffix}`; storage.setItem(retained, raw); if (storage.getItem(retained) !== raw) throw Error("外部审阅原始记录未能保留，请复制内容后再继续。"); }
  storage.removeItem(key); if (storage.getItem(key) !== null) throw Error("外部审阅原始记录未能保留，请复制内容后再继续。");
}

export type FeedbackPendingResult = { state: "absent" | "active" | "confirmed" | "failed"; packageId?: string; responseId?: string; decisionId?: string; issue?: string };
export function feedbackPendingResult(pending: FeedbackPending, view: FeedbackView): FeedbackPendingResult {
  if (view.issue) throw Error(view.issue); if (view.packages.issue) throw Error(view.packages.issue);
  const entry = view.packages.entries.find(value => value.id === pending.packageId);
  if (entry && entry.projectId !== pending.projectId) throw Error("外部审阅回执属于其他项目，原请求仍需保留。");
  if (pending.kind === "capture") {
    const receipt = view.packages.entries.find(value => value.requestId === pending.input.requestId);
    if (!receipt) return { state: view.packages.active?.id === pending.packageId ? "active" : "absent" };
    if (receipt.id !== pending.packageId || receipt.projectId !== pending.projectId) throw Error("外部审阅封存回执与原方案不一致。");
    return { state: receipt.status === "ready" ? "confirmed" : receipt.status === "copying" ? "active" : "failed", packageId: receipt.id, issue: receipt.issue };
  }
  if (pending.kind === "export") {
    const receipt = view.packages.exports.find(value => value.requestId === pending.input.requestId);
    if (!receipt) return { state: view.packages.active?.id === pending.input.requestId ? "active" : "absent" };
    if (!entry || entry.manifestSha256 !== pending.manifestSha256 || receipt.packageId !== pending.packageId || receipt.previewId !== pending.input.previewId || receipt.fingerprint !== pending.input.fingerprint) throw Error("外部审阅导出回执与固定清单不一致。");
    return { state: receipt.state === "ready" ? "confirmed" : ["packing", "publishing"].includes(receipt.state) ? "active" : "failed", packageId: receipt.packageId, issue: receipt.issue };
  }
  const receipt = view.receipts.find(value => value.requestId === pending.input.requestId); if (!receipt) return { state: "absent" };
  if (receipt.kind !== (pending.kind === "decide" ? "decision" : "import")) throw Error("外部审阅回执与原操作类型不一致。");
  if (pending.kind === "import") {
    const response = view.responses.find(value => value.id === receipt.resultId);
    if (!response || response.projectId !== pending.projectId || response.packageId !== pending.packageId || response.document.id !== pending.externalId || response.rawSha256 !== pending.rawSha256 && response.id !== pending.duplicateResponseId) throw Error("外部反馈导入回执与原文件不一致。");
    return { state: "confirmed", packageId: pending.packageId, responseId: response.id };
  }
  const decision = view.decisions.find(value => value.id === receipt.resultId), response = view.responses.find(value => value.id === pending.input.responseId);
  if (!decision || !response || response.projectId !== pending.projectId || response.packageId !== pending.packageId || decision.requestId !== pending.input.requestId || decision.responseId !== pending.input.responseId || decision.entryId !== pending.input.entryId || decision.responseFingerprint !== pending.input.responseFingerprint || decision.decision !== pending.input.decision || decision.note !== pending.input.note) throw Error("外部反馈决定回执与原提交内容不一致。");
  return { state: "confirmed", packageId: pending.packageId, responseId: response.id, decisionId: decision.id };
}
export function latestFeedbackDecision(decisions: FeedbackDecision[], responseId: string, entryId: string) {
  return decisions.filter(value => value.responseId === responseId && value.entryId === entryId).reduce<FeedbackDecision | undefined>((latest, value) => !latest || value.revision > latest.revision ? value : latest, undefined);
}
export function feedbackReworkEligibility(response: FeedbackResponse, decisions: FeedbackDecision[], selected: string[]) {
  const eligible = response.document.entries.filter(entry => entry.verdict === "request-changes" && latestFeedbackDecision(decisions, response.id, entry.id)?.decision === "adopt").map(entry => entry.id);
  return { eligible, valid: selected.length > 0 && new Set(selected).size === selected.length && selected.every(id => eligible.includes(id)) };
}
