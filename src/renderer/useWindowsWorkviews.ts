import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { windowsWorkviewSaveSchema, windowsWorkviewRemoveSchema, windowsWorkviewSessionSaveSchema, windowsWorkviewAttentionSaveSchema, windowsWorkviewVisitSchema, windowsWorkviewHistoryMoveSchema, windowsWorkviewHistoryRemoveSchema, type WindowsWorkviewsView } from "../shared/windows-workviews";
import { windowsNavigatorVisitSchema, windowsNavigatorPinSchema, windowsNavigatorPreferencesInputSchema } from "../shared/windows-navigation";
import { errorText, t } from "./i18n";
import { clearCapturedWorkviewRequest, windowsWorkviewQueue } from "./windows-workview-queue";

type Call = (name: string, args?: unknown) => Promise<any>;
const key = "relay.windows.workviews.pending.v1";
const pendingSchema = z.discriminatedUnion("command", [
  z.object({ command: z.literal("windows.workviews.view.save"), payload: windowsWorkviewSaveSchema }).strict(),
  z.object({ command: z.literal("windows.workviews.view.remove"), payload: windowsWorkviewRemoveSchema }).strict(),
  z.object({ command: z.literal("windows.workviews.session.save"), payload: windowsWorkviewSessionSaveSchema }).strict(),
  z.object({ command: z.literal("windows.workviews.attention.save"), payload: windowsWorkviewAttentionSaveSchema }).strict(),
  z.object({ command: z.literal("windows.workviews.visit"), payload: windowsWorkviewVisitSchema }).strict(),
  z.object({ command: z.literal("windows.workviews.history.move"), payload: windowsWorkviewHistoryMoveSchema }).strict(),
  z.object({ command: z.literal("windows.workviews.history.remove"), payload: windowsWorkviewHistoryRemoveSchema }).strict(),
  z.object({ command: z.literal("windows.workviews.navigator.visit"), payload: windowsNavigatorVisitSchema }).strict(),
  z.object({ command: z.literal("windows.workviews.navigator.pin"), payload: windowsNavigatorPinSchema }).strict(),
  z.object({ command: z.literal("windows.workviews.navigator.preferences"), payload: windowsNavigatorPreferencesInputSchema }).strict(),
]);
export type PendingWorkviewRequest = z.infer<typeof pendingSchema>;
export function parsePendingWorkviewRequest(raw: string | null): PendingWorkviewRequest | undefined {
  try { if (!raw || raw.length > 150000) return; return pendingSchema.parse(JSON.parse(raw)); } catch { return; }
}
function clearStoredRequest(requestId: string) {
  try { if (parsePendingWorkviewRequest(sessionStorage.getItem(key))?.payload.requestId === requestId) sessionStorage.removeItem(key); } catch {}
}
export function useWindowsWorkviews(call: Call, enabled = true) {
  const [view, setView] = useState<WindowsWorkviewsView>(), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingWorkviewRequest | undefined>(() => { try { return parsePendingWorkviewRequest(sessionStorage.getItem(key)); } catch { return undefined; } });
  const [loaded, setLoaded] = useState(false);
  const callRef = useRef(call), viewRef = useRef(view), pendingRef = useRef(pending), alive = useRef(true), generation = useRef(0), lock = useRef(false);
  const queued = useRef(false);
  callRef.current = call; viewRef.current = view; pendingRef.current = pending;
  const accept = (next: WindowsWorkviewsView, allowOlder = false) => {
    if (!next || next.schemaVersion !== 1 || !Number.isSafeInteger(next.revision) || !Array.isArray(next.views) || !Array.isArray(next.history) || !next.session || !next.attention) throw Error(t("个人视图返回的数据无法识别，请重新读取。"));
    if (!allowOlder && viewRef.current && next.revision < viewRef.current.revision) return viewRef.current;
    viewRef.current = next; if (alive.current) { setView(next); setLoaded(true); }
    return next;
  };
  const load = useCallback((reconfirm = false): Promise<WindowsWorkviewsView | undefined> => {
    let captured: { raw: string | null; requestId?: string } | undefined;
    if (reconfirm) {
      try { const raw = sessionStorage.getItem(key); captured = { raw, requestId: parsePendingWorkviewRequest(raw)?.payload.requestId ?? pendingRef.current?.payload.requestId }; }
      catch (cause) { if (alive.current) setError(errorText(cause)); return Promise.resolve(undefined); }
    }
    const read = async () => {
    const ticket = ++generation.current;
    try {
      const next = await callRef.current(reconfirm ? "windows.workviews.reload" : "windows.workviews.read");
      if (!alive.current) return undefined;
      // Overlapping reads are still valid snapshots. A background read or a
      // different surface's successful write must not turn this caller's
      // acknowledged read into a false persistence failure.
      const current = accept(next, reconfirm && ticket === generation.current);
      // A component can capture the shared pending envelope during render and
      // mount its listener just after another surface acknowledges that write.
      if (pendingRef.current && windowsWorkviewQueue.wasAcknowledged(pendingRef.current.payload.requestId)) { pendingRef.current = undefined; setPending(undefined); }
      if (ticket !== generation.current) return current;
      setError("");
      const raw = sessionStorage.getItem(key), stored = parsePendingWorkviewRequest(raw);
      if (reconfirm && captured) {
        const result = clearCapturedWorkviewRequest(sessionStorage, key, captured.raw, captured.raw && !parsePendingWorkviewRequest(captured.raw) ? `${key}:retained:${crypto.randomUUID()}` : undefined);
        if (result === "changed") throw Error(t("另一个工作视图有修改待确认，请先核对原请求。"));
        if (pendingRef.current?.payload.requestId === captured.requestId) { pendingRef.current = undefined; setPending(undefined); }
      } else if (raw && !stored) setError(t("另一个工作视图有修改待确认，请先核对原请求。"));
      return current;
    } catch (cause) { if (alive.current && ticket === generation.current) { setError(errorText(cause)); setLoaded(true); } return undefined; }
    };
    return reconfirm ? windowsWorkviewQueue.run(read) : read();
  }, []);
  useEffect(() => {
    if (!enabled) return; alive.current = true; void load();
    const updated = (event: Event) => {
      const detail = (event as CustomEvent<number | { revision: number; requestId: string }>).detail, revision = typeof detail === "number" ? detail : detail.revision;
      if (typeof detail !== "number" && pendingRef.current?.payload.requestId === detail.requestId) { pendingRef.current = undefined; setPending(undefined); setError(""); }
      if (!lock.current && !pendingRef.current && Number.isSafeInteger(revision) && revision > (viewRef.current?.revision ?? -1)) void load();
    };
    window.addEventListener("relay:windows-workviews-changed", updated);
    return () => { alive.current = false; generation.current++; window.removeEventListener("relay:windows-workviews-changed", updated); };
  }, [load, enabled]);
  const execute = async (request: PendingWorkviewRequest): Promise<WindowsWorkviewsView | undefined> => {
    if (lock.current) return;
    lock.current = true; generation.current++; if (alive.current) { setBusy(true); setError(""); }
    try {
      // Several work surfaces can be mounted together. Never replace another
      // surface's unconfirmed mutation in the shared recovery slot.
      const stored = sessionStorage.getItem(key), existing = parsePendingWorkviewRequest(stored);
      if (stored && (!existing || existing.payload.requestId !== request.payload.requestId || JSON.stringify(existing) !== JSON.stringify(request))) throw Error(t("另一个工作视图有修改待确认，请先核对原请求。"));
      const encoded = JSON.stringify(request); sessionStorage.setItem(key, encoded);
      if (sessionStorage.getItem(key) !== encoded) throw Error(t("个人视图的原请求未能可靠保存，请稍后重试。"));
      pendingRef.current = request; if (alive.current) setPending(request);
      const result = await callRef.current(request.command, request.payload) as WindowsWorkviewsView;
      accept(result); windowsWorkviewQueue.acknowledge(request.payload.requestId); clearStoredRequest(request.payload.requestId);
      if (pendingRef.current?.payload.requestId === request.payload.requestId) { pendingRef.current = undefined; if (alive.current) setPending(undefined); }
      if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") window.dispatchEvent(new CustomEvent("relay:windows-workviews-changed", { detail: { revision: result.revision, requestId: request.payload.requestId } }));
      return result;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (message.includes("个人视图已经更新，请读取最新版本后重新确认修改。")) {
        clearStoredRequest(request.payload.requestId); pendingRef.current = undefined; if (alive.current) setPending(undefined);
        await load();
      }
      if (alive.current) setError(errorText(cause)); return undefined;
    } finally { lock.current = false; if (alive.current) setBusy(false); }
  };
  const mutate = async (command: PendingWorkviewRequest["command"], body: Record<string, unknown>): Promise<WindowsWorkviewsView | undefined> => {
    if (queued.current || lock.current) return;
    queued.current = true; if (alive.current) setBusy(true);
    try { return await windowsWorkviewQueue.run(async () => {
      if (!viewRef.current) { if (alive.current) setError(t("请先读取个人视图记录，再保存修改。")); return; }
      if (pendingRef.current) { if (alive.current) setError(t("上一条个人视图修改尚未确认，请重试原请求或读取记录后重新确认。")); return; }
      // A new intent uses the latest revision after all earlier surfaces have
      // finished. This is not a rebase or automatic retry of a saved intent.
      const latest = accept(await callRef.current("windows.workviews.read"));
      return execute(pendingSchema.parse({ command, payload: { requestId: crypto.randomUUID(), expectedRevision: latest.revision, ...body } }));
    }); }
    catch (cause) { setError(errorText(cause)); return undefined; }
    finally { queued.current = false; if (alive.current) setBusy(false); }
  };
  const retry = async () => {
    if (queued.current || lock.current) return; queued.current = true; if (alive.current) setBusy(true);
    try { return await windowsWorkviewQueue.run(() => pendingRef.current ? execute(pendingRef.current) : Promise.resolve(undefined)); }
    finally { queued.current = false; if (alive.current) setBusy(false); }
  };
  return { view, error, busy, loaded, pending, load, mutate, waitForIdle: windowsWorkviewQueue.idle, retry, clearError: () => setError("") };
}
