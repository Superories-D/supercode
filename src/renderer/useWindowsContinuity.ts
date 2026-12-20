import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { handoffCreateSchema, handoffConfirmSchema, handoffArchiveSchema, decisionSaveSchema, decisionReviewInputSchema, decisionArchiveSchema, decisionPublishSchema, decisionPublicationReconcileSchema, type ContinuityView } from "../shared/windows-continuity";
import { errorText, t } from "./i18n";

type Call = (name: string, args?: unknown) => Promise<any>;
const requestSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("windows.continuity.handoff.create"), input: handoffCreateSchema }).strict(),
  z.object({ command: z.literal("windows.continuity.handoff.confirm"), input: handoffConfirmSchema }).strict(),
  z.object({ command: z.literal("windows.continuity.handoff.archive"), input: handoffArchiveSchema }).strict(),
  z.object({ command: z.literal("windows.continuity.decision.save"), input: decisionSaveSchema }).strict(),
  z.object({ command: z.literal("windows.continuity.decision.review"), input: decisionReviewInputSchema }).strict(),
  z.object({ command: z.literal("windows.continuity.decision.archive"), input: decisionArchiveSchema }).strict(),
  z.object({ command: z.literal("windows.continuity.decision.publish"), input: decisionPublishSchema }).strict(),
  z.object({ command: z.literal("windows.continuity.publication.reconcile"), input: decisionPublicationReconcileSchema }).strict(),
]);
export type PendingContinuityRequest = z.infer<typeof requestSchema>;
export function readContinuityRequest(raw: string | null): PendingContinuityRequest | undefined { try { if (!raw || raw.length > 600000) return; return requestSchema.parse(JSON.parse(raw)); } catch { return; } }
export function useWindowsContinuity(call: Call, projectId: string) {
  const key = `relay.windows.continuity.pending.v1.${projectId}`;
  const [view, setView] = useState<ContinuityView>(), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [initial] = useState(() => { try { const raw = localStorage.getItem(key), request = readContinuityRequest(raw); return { request, invalid: !!raw && !request, raw: raw || "" }; } catch { return { request: undefined, invalid: true, raw: "" }; } });
  const [pending, setPending] = useState<PendingContinuityRequest | undefined>(initial.request), [invalid, setInvalid] = useState(initial.invalid);
  const callRef = useRef(call), current = useRef(view), requestRef = useRef(pending), lock = useRef(false), alive = useRef(true), generation = useRef(0); callRef.current = call; current.current = view; requestRef.current = pending;
  const accept = (next: ContinuityView, force = false) => {
    if (!next || next.schemaVersion !== 1 || !Number.isSafeInteger(next.revision) || !Array.isArray(next.handoffs) || !Array.isArray(next.decisions) || !Array.isArray(next.publications)) throw Error(t("交接与决策返回的数据无法识别，请重新读取。"));
    if (force || !current.current || next.revision >= current.current.revision) { current.current = next; if (alive.current) setView(next); }
    return current.current!;
  };
  const forget = (id: string) => { if (requestRef.current?.input.requestId === id) { requestRef.current = undefined; if (alive.current) setPending(undefined); } try { if (readContinuityRequest(localStorage.getItem(key))?.input.requestId === id) localStorage.removeItem(key); } catch {} };
  const load = async (reconfirm = false) => {
    const ticket = ++generation.current;
    try {
      const next = await callRef.current(reconfirm ? "windows.continuity.reload" : "windows.continuity.read", { projectId });
      if (!alive.current || ticket !== generation.current) return undefined;
      accept(next, reconfirm); setError(""); if (reconfirm && requestRef.current) forget(requestRef.current.input.requestId); return next as ContinuityView;
    } catch (cause) { if (alive.current && ticket === generation.current) setError(errorText(cause)); return undefined; }
  };
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; generation.current++; }; }, [projectId]);
  const execute = async (request: PendingContinuityRequest) => {
    if (lock.current) return; lock.current = true; generation.current++; if (alive.current) { setBusy(true); setError(""); }
    try {
      const text = JSON.stringify(request); localStorage.setItem(key, text); if (localStorage.getItem(key) !== text) throw Error(t("本机请求记录未能保存，当前操作尚未发送。"));
      requestRef.current = request; if (alive.current) setPending(request);
      const next = await callRef.current(request.command, request.input) as ContinuityView; accept(next); forget(request.input.requestId); return next;
    } catch (cause) { if (alive.current) setError(errorText(cause)); return undefined; }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  };
  const mutate = async (command: PendingContinuityRequest["command"], body: Record<string, unknown>) => {
    if (invalid) { setError(t("原待确认请求无法验证，请先保留原记录并核对已保存结果。")); return; }
    if (!current.current) { setError(t("请先读取交接与决策记录，再保存修改。")); return; }
    if (requestRef.current) { setError(t("上一条交接或决策修改尚未确认，请先重试原请求或读取记录核对。")); return; }
    try { return await execute(requestSchema.parse({ command, input: { requestId: crypto.randomUUID(), expectedRevision: current.current.revision, ...body } })); }
    catch (cause) { setError(errorText(cause)); return undefined; }
  };
  const preserveInvalid = async () => {
    try { const raw = localStorage.getItem(key); if (raw) { const backupKey = `${key}.invalid.${Date.now()}`; localStorage.setItem(backupKey, raw); if (localStorage.getItem(backupKey) !== raw) throw Error(t("原请求副本未能保存，请复制后再处理。")); localStorage.removeItem(key); } const result = await load(true); if (result) { setInvalid(false); setError(""); } }
    catch (cause) { setError(errorText(cause)); }
  };
  return { view, error: error || (invalid ? t("原待确认请求无法验证，请先保留原记录并核对已保存结果。") : ""), busy, pending, invalidPending: invalid, invalidRaw: initial.raw, preserveInvalid, load, mutate, retry: () => requestRef.current ? execute(requestRef.current) : Promise.resolve(undefined) };
}
