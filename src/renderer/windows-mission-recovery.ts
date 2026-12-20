import { z } from "zod";
import { windowsDecisionAddSchema, windowsGateApproveSchema, windowsPrepareRunSchema, windowsReviewSubmitSchema, windowsRunCommandSchema, type WindowsRunView, type WindowsWorkRun } from "../shared/windows-workbench";

const id = z.string().uuid(), fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
export const missionExecutionDraftSchema = z.object({
  version: z.literal(1), itemId: id, runId: id, scope: z.union([id, z.literal("")]),
  outcome: z.enum(["accept", "request-changes", "reject"]), note: z.string().max(8000),
  outcomes: z.record(id, z.enum(["accepted", "failed", "unverified"])).refine(value => Object.keys(value).length <= 30),
  evidence: z.array(z.object({ id, sha256: fingerprint }).strict()).max(20),
  fingerprint: z.union([fingerprint, z.literal("")]), decisionTitle: z.string().max(160), decisionDetail: z.string().max(12000),
  gate: z.object({ stepId: id, note: z.string().max(4000) }).strict().optional(),
}).strict();
export type MissionExecutionDraft = z.infer<typeof missionExecutionDraftSchema>;
export const missionPendingSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("windows.workbench.run.start"), payload: windowsRunCommandSchema }).strict(),
  z.object({ command: z.literal("windows.workbench.run.pause"), payload: windowsRunCommandSchema }).strict(),
  z.object({ command: z.literal("windows.workbench.run.retryAdmission"), payload: windowsRunCommandSchema }).strict(),
  z.object({ command: z.literal("windows.workbench.gate.approve"), payload: windowsGateApproveSchema }).strict(),
  z.object({ command: z.literal("windows.workbench.review.submit"), payload: windowsReviewSubmitSchema }).strict(),
  z.object({ command: z.literal("windows.workbench.decision.add"), payload: windowsDecisionAddSchema }).strict(),
  z.object({ command: z.literal("windows.workbench.run.prepare"), payload: windowsPrepareRunSchema }).strict(),
]);
export type MissionPending = z.infer<typeof missionPendingSchema>;
export type MissionRecoveryStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type MissionRecovered<T> = { value?: T; raw?: string; issue?: string };
export const missionExecutionDraftKey = (itemId: string, runId: string) => `relay.windows.execution-draft.v1:${itemId}:${runId}`;
export const missionPendingKey = (itemId: string, runId?: string) => `relay.windows.execution-request.v1:${itemId}:${runId || "prepare"}`;
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
export const missionSamePending = (a: MissionPending, b: MissionPending) => canonical(a) === canonical(b);
export function missionPendingBody(value: MissionPending): Record<string, unknown> {
  const { requestId: _requestId, expectedRevision: _revision, id: _id, ...rest } = value.payload;
  const body: Record<string, unknown> = { ...rest }; delete body.runId; return body;
}
function belongs(value: MissionPending, itemId: string, runId?: string) {
  return value.payload.id === itemId && (runId ? "runId" in value.payload && value.payload.runId === runId && value.command !== "windows.workbench.run.prepare" : value.command === "windows.workbench.run.prepare");
}
export function readMissionPending(storage: MissionRecoveryStorage | undefined, itemId: string, runId?: string): MissionRecovered<MissionPending> {
  let raw: string | undefined;
  try {
    raw = storage?.getItem(missionPendingKey(itemId, runId)) ?? undefined; if (!raw) return {};
    if (raw.length > 128000) throw Error("size");
    const value = missionPendingSchema.parse(JSON.parse(raw)); if (!belongs(value, itemId, runId)) throw Error("identity"); return { value, raw };
  } catch { return { raw, issue: "原执行请求无法恢复，请保留记录并核对当前状态。" }; }
}
export function persistMissionPending(storage: MissionRecoveryStorage, itemId: string, runId: string | undefined, input: MissionPending) {
  const value = missionPendingSchema.parse(input); if (!belongs(value, itemId, runId)) throw Error("执行请求与当前工作位置不匹配。");
  const existing = readMissionPending(storage, itemId, runId);
  if (existing.issue) throw Error(existing.issue);
  if (existing.value && !missionSamePending(existing.value, value)) throw Error("已有另一条执行请求待确认，请先处理原请求。");
  const key = missionPendingKey(itemId, runId), encoded = JSON.stringify(value);
  storage.setItem(key, encoded); if (storage.getItem(key) !== encoded) throw Error("原执行请求未能可靠保存，请保留输入后重试。"); return value;
}
export function clearMissionPending(storage: MissionRecoveryStorage, itemId: string, runId: string | undefined, requestId: string) {
  const key = missionPendingKey(itemId, runId), existing = readMissionPending(storage, itemId, runId);
  if (existing.issue || existing.value && existing.value.payload.requestId !== requestId) throw Error(existing.issue || "已有另一条执行请求待确认，请先处理原请求。");
  storage.removeItem(key); if (storage.getItem(key) !== null) throw Error("执行结果已返回，但本机请求标记尚未清除。请核对原请求。");
}
/** Called only after a successful authoritative read and explicit user choice. */
export function reconcileMissionPending(storage: MissionRecoveryStorage, itemId: string, runId?: string) {
  const key = missionPendingKey(itemId, runId), raw = storage.getItem(key);
  if (raw) { const retained = `${key}:retained:${crypto.randomUUID()}`; storage.setItem(retained, raw); if (storage.getItem(retained) !== raw) throw Error("原执行请求未能可靠保存，请保留输入后重试。"); }
  storage.removeItem(key); if (storage.getItem(key) !== null) throw Error("执行结果已返回，但本机请求标记尚未清除。请核对原请求。");
}
export function readMissionExecutionDraft(storage: MissionRecoveryStorage | undefined, itemId: string, runId: string): MissionRecovered<MissionExecutionDraft> {
  let raw: string | undefined;
  try { raw = storage?.getItem(missionExecutionDraftKey(itemId, runId)) ?? undefined; if (!raw) return {}; if (raw.length > 160000) throw Error("size"); const value = missionExecutionDraftSchema.parse(JSON.parse(raw)); if (value.itemId !== itemId || value.runId !== runId) throw Error("identity"); return { value, raw }; }
  catch { return { raw, issue: "审阅草稿无法恢复，原记录已保留，请复制后再重新建立草稿。" }; }
}
export function restoreMissionExecutionDraft(value: MissionExecutionDraft | undefined, itemId: string, run: WindowsWorkRun, view?: WindowsRunView): { draft: MissionExecutionDraft; stale: boolean } {
  const scope = value?.scope && run.frozen.item.steps.some(step => step.id === value.scope) ? value.scope : "";
  const currentFingerprint = scope ? view?.jobs.find(job => job.stepId === scope)?.evidenceFingerprint ?? "" : view?.evidenceFingerprint ?? "";
  const stale = !!value && (value.scope !== scope || value.fingerprint !== currentFingerprint || !currentFingerprint);
  const validCriteria = new Set((scope ? run.frozen.item.steps.find(step => step.id === scope)?.criteria ?? [] : run.frozen.item.criteria).map(criterion => criterion.id));
  return { draft: { version: 1, itemId, runId: run.id, scope, outcome: value?.outcome ?? "accept", note: value?.note ?? "", decisionTitle: value?.decisionTitle ?? "", decisionDetail: value?.decisionDetail ?? "", outcomes: stale ? {} : Object.fromEntries(Object.entries(value?.outcomes ?? {}).filter(([id]) => validCriteria.has(id))), evidence: stale ? [] : value?.evidence ?? [], fingerprint: currentFingerprint, ...(value?.gate && run.frozen.item.steps.some(step => step.id === value.gate?.stepId) ? { gate: value.gate } : {}) }, stale };
}
export function persistMissionExecutionDraft(storage: MissionRecoveryStorage, value: MissionExecutionDraft) {
  const draft = missionExecutionDraftSchema.parse(value), key = missionExecutionDraftKey(draft.itemId, draft.runId), existing = readMissionExecutionDraft(storage, draft.itemId, draft.runId);
  if (existing.issue) throw Error(existing.issue);
  const encoded = JSON.stringify(draft); storage.setItem(key, encoded); if (storage.getItem(key) !== encoded) throw Error("审阅草稿尚未可靠保存，请复制内容或重试后再切换位置。");
}
export function retainInvalidMissionDraft(storage: MissionRecoveryStorage, itemId: string, runId: string) {
  const key = missionExecutionDraftKey(itemId, runId), raw = storage.getItem(key);
  if (raw) { const retained = `${key}:retained:${crypto.randomUUID()}`; storage.setItem(retained, raw); if (storage.getItem(retained) !== raw) throw Error("审阅草稿尚未可靠保存，请复制内容或重试后再切换位置。"); }
  storage.removeItem(key); if (storage.getItem(key) !== null) throw Error("审阅草稿尚未可靠保存，请复制内容或重试后再切换位置。");
}
