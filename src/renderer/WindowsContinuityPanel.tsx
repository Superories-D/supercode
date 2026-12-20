import React, { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import type { WindowsProjectProfile, WindowsWorkbenchView, WindowsWorkItem } from "../shared/windows-workbench";
import type { WindowsWorkLocation } from "../shared/windows-workviews";
import type { WindowsRecordIntent, WindowsRecordHandled } from "../shared/windows-navigation";
import { useWindowsContinuity } from "./useWindowsContinuity";
import { WindowsHandoffs } from "./WindowsHandoffs";
import { WindowsDecisionRegistry } from "./WindowsDecisionRegistry";
import { CopyButton } from "./CopyButton";
import { errorText, t, useI18n } from "./i18n";
import "./windows-continuity.css";
export type ContinuityCall = (name: string, args?: unknown) => Promise<any>;
export interface WindowsContinuityPanelProps { project: WindowsProjectProfile; item?: WindowsWorkItem; call: ContinuityCall; onOpenWork: (id: string, location: WindowsWorkLocation) => Promise<void>; mode?: "handoffs" | "decisions"; initialId?: string; initialRecord?: WindowsRecordIntent; onRecordHandled?: WindowsRecordHandled; }
export type ContinuityController = ReturnType<typeof useWindowsContinuity>;
export interface ContinuityChildProps extends WindowsContinuityPanelProps { controller: ContinuityController; workbench?: WindowsWorkbenchView; refresh: () => Promise<void>; }
export function WindowsContinuityPanel(props: WindowsContinuityPanelProps) {
  useI18n(); const controller = useWindowsContinuity(props.call, props.project.id);
  const [workbench, setWorkbench] = useState<WindowsWorkbenchView>(), [error, setError] = useState(""), [reading, setReading] = useState(false);
  const alive = useRef(true), ticket = useRef(0), callRef = useRef(props.call); callRef.current = props.call;
  const loadWorkbench = async () => {
    const version = ++ticket.current; if (alive.current) setReading(true);
    try { const next = await callRef.current("windows.workbench.read") as WindowsWorkbenchView; if (!next || !Array.isArray(next.items) || !Array.isArray(next.projects)) throw Error(t("项目目标资料无法识别")); if (alive.current && version === ticket.current) { setWorkbench(next); setError(next.issue || ""); } }
    catch (cause) { if (alive.current && version === ticket.current) setError(errorText(cause)); }
    finally { if (alive.current && version === ticket.current) setReading(false); }
  };
  useEffect(() => { alive.current = true; void loadWorkbench(); return () => { alive.current = false; ticket.current++; }; }, [props.project.id]);
  const refresh = async () => { await Promise.allSettled([loadWorkbench(), controller.load()]); };
  return <section className="windows-continuity" data-testid={`windows-${props.mode === "decisions" ? "decisions" : "handoffs"}`}>
    <header className="wct-heading"><div><h2>{t(props.mode === "decisions" ? "关键决策" : "工作交接")}</h2><p>{t(props.mode === "decisions" ? "记录待定问题与选择理由，跟踪影响，再明确决定是否纳入工作资料。" : "把当前现场与下一步留成可核对的交接，回来后比较变化再继续。")}</p></div><button type="button" disabled={reading || controller.busy} onClick={() => void refresh()}><RefreshCw size={15} className={reading ? "spin" : ""}/>{t("刷新记录")}</button></header>
    {error && <p className="wct-alert" role="alert">{error}</p>}
    <ContinuityPersistence controller={controller}/>
    {props.mode === "decisions" ? <WindowsDecisionRegistry key={props.project.id} {...props} controller={controller} workbench={workbench} refresh={refresh}/> : <WindowsHandoffs key={props.project.id} {...props} controller={controller} workbench={workbench} refresh={refresh}/>}
  </section>;
}
export function ContinuityPersistence({ controller }: { controller: ContinuityController }) {
  return controller.error || controller.pending || controller.view?.issue ? <div className="wct-alert" role={controller.error ? "alert" : "status"}><p>{controller.error || (controller.pending ? t("有一条交接或决策修改的结果尚未确认。") : controller.view?.issue)}</p><div className="wct-actions">{controller.pending && <button type="button" disabled={controller.busy} onClick={() => void controller.retry()}>{t("重试原请求")}</button>}{controller.invalidPending ? <><CopyButton text={controller.invalidRaw} label={t("复制原请求记录")}/><button type="button" disabled={controller.busy} onClick={() => void controller.preserveInvalid()}>{t("保留异常副本并核对已保存记录")}</button></> : <button type="button" disabled={controller.busy} onClick={() => void controller.load(true)}>{t("读取已保存记录并重新确认")}</button>}</div></div> : null;
}
