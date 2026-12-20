import { useEffect, useRef, useState } from "react";
import type { WindowsRecordIntent, WindowsRecordHandled } from "../shared/windows-navigation";
import type { ContinuityController } from "./WindowsContinuityPanel";
import { errorText, t } from "./i18n";
export function useContinuityRecordNavigation(props: { mode: "handoffs" | "decisions"; projectId: string; initialRecord?: WindowsRecordIntent; onRecordHandled?: WindowsRecordHandled; controller: ContinuityController; currentId?: string; selectedId: string; select: (id: string, archived: boolean) => void; error: (message: string) => void }) {
  const [pending, setPending] = useState<WindowsRecordIntent>(), handled = useRef(""), current = useRef(props); current.current = props;
  useEffect(() => {
    const intent = props.initialRecord; if (!intent || handled.current === intent.requestId) return;
    // The child effect runs before the controller's mount effect. Wait for its
    // initial read before issuing the exact-record refresh, so the mount read
    // cannot supersede and invalidate this navigation acknowledgement.
    if (!props.controller.view) return;
    let active = true;
    void (async () => {
      if (current.current.controller.busy) throw Error(t("交接或决策仍在保存，请等待原操作完成后再定位。"));
      const view = await current.current.controller.load(); if (!active) return;
      if (!view) throw Error(t("原记录尚未读取成功，请重试定位。"));
      if (current.current.controller.busy) throw Error(t("交接或决策仍在保存，请等待原操作完成后再定位。"));
      const record = props.mode === "handoffs" ? view.handoffs.find(record => record.id === intent.id && record.projectId === props.projectId) : view.decisions.find(record => record.id === intent.id && record.content.projectId === props.projectId);
      if (!record) { handled.current = intent.requestId; current.current.error(t("原交接或决策记录已不存在或不属于这个项目。")); current.current.onRecordHandled?.(intent.requestId, "missing"); return; }
      current.current.select(record.id, record.archivedAt !== undefined); setPending(intent);
    })().catch(cause => { if (active) { handled.current = intent.requestId; current.current.error(errorText(cause)); current.current.onRecordHandled?.(intent.requestId, "failed"); } });
    return () => { active = false; };
  }, [props.initialRecord?.requestId, props.projectId, props.mode, !!props.controller.view]);
  useEffect(() => {
    if (!pending || props.currentId !== pending.id || props.selectedId !== pending.id) return;
    const intent = pending, frame = requestAnimationFrame(() => { if (handled.current !== intent.requestId) { handled.current = intent.requestId; current.current.onRecordHandled?.(intent.requestId, "opened"); setPending(undefined); } });
    return () => cancelAnimationFrame(frame);
  }, [pending?.requestId, props.currentId, props.selectedId]);
}
