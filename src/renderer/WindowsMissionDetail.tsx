import React, { useEffect, useRef, useState } from "react";
import { Archive, ArrowRight, BookOpen, Check, ClipboardCheck, FileText, GitBranch, History, LoaderCircle, Play, Save, Undo2 } from "lucide-react";
import type { Approval, Job, Snapshot } from "../shared/types";
import type { WindowsProjectProfile, WindowsRunView, WindowsWorkItem, WindowsWorkItemContent, WindowsWorkItemVersion, WindowsWorkItemView } from "../shared/windows-workbench";
import { WindowsMissionCriteria } from "./WindowsMissionCriteria";
import { WindowsMissionPlan } from "./WindowsMissionPlan";
import { WindowsMissionExecution, WindowsMissionFrozenRun } from "./WindowsMissionExecution";
import type { MissionContextSlot, MissionVerificationSlot, MissionWorkActionsSlot } from "./WindowsMissionControl";
import { Dialog } from "./Dialog";
import { CopyButton } from "./CopyButton";
import { formatDate, t, useI18n } from "./i18n";
import { missionErrorText } from "./windows-mission-errors";
import { missionRevisionConflict } from "./windows-mission-forms-model";
import { clearMissionPending, missionPendingSchema, persistMissionPending, readMissionPending, reconcileMissionPending } from "./windows-mission-recovery";
import { MISSION_DRAFT_PREFIX, mergeMissionContent, missionContent, missionDateInput, missionDateValue, missionEqual, missionFieldNames, normalizeMissionContent, parseMissionDraft, type MissionLocation, type MissionTab } from "./windows-mission-model";

import type { WindowsRecordIntent, WindowsRecordHandled, WindowsEvidenceTab } from "../shared/windows-navigation";

type Call = (name: string, args?: unknown) => Promise<any>;
interface Props {
  item: WindowsWorkItem; project: WindowsProjectProfile; runViews: WindowsRunView[]; snapshot: Snapshot;
  call: Call; open: (job: Job) => void; tasks: (filter?: string, project?: string) => void; settings: (section: string) => void;
  approval?: (request: Approval, respond: (value: unknown) => void) => React.ReactNode;
  location: MissionLocation; changeLocation: (location: MissionLocation) => void; changed: () => Promise<void>;
  guardNavigation: (guard: (() => Promise<boolean>) | undefined) => void;
  renderContext?: (context: MissionContextSlot) => React.ReactNode;
  renderVerification?: (context: MissionVerificationSlot) => React.ReactNode;
  renderWorkActions?: (context: MissionWorkActionsSlot) => React.ReactNode;
  openItem?: (id: string) => Promise<void>;
  initialRecord?: WindowsRecordIntent; initialEvidenceTab?: WindowsEvidenceTab; navigationRequestId?: string; onRecordHandled?: WindowsRecordHandled;
}
const tabLabels: Array<[MissionTab, string, typeof FileText]> = [["brief", "目标与标准", FileText], ["plan", "执行计划", GitBranch], ["context", "来源资料", BookOpen], ["runs", "执行现场", Play], ["review", "审阅成果", ClipboardCheck]];

function fieldText(value: unknown): string { return typeof value === "string" ? value : value === undefined ? "—" : JSON.stringify(value, null, 2); }

export function WindowsMissionDetail(props: Props) {
  useI18n();
  const { item, project, call, changed, location } = props;
  const key = `${MISSION_DRAFT_PREFIX}${item.id}`;
  const [initial] = useState(() => { try { return parseMissionDraft(sessionStorage.getItem(key), item.id, item.projectId); } catch { return undefined; } });
  const [base, setBase] = useState(() => initial?.base ?? missionContent(item));
  const [baseRevision, setBaseRevision] = useState(initial?.baseRevision ?? item.revision);
  const [draft, setDraft] = useState(() => initial?.draft ?? missionContent(item));
  const [busy, setBusy] = useState(""), [error, setError] = useState(""), [notice, setNotice] = useState(initial ? t("已恢复这个工作目标尚未保存的草稿。") : "");
  const [storageError, setStorageError] = useState(false), [remote, setRemote] = useState<WindowsWorkItem>();
  const [mergeOpen, setMergeOpen] = useState(false), [mergeChoices, setMergeChoices] = useState<Record<string, "local" | "remote">>({});
  const [prepareRecovery] = useState(() => readMissionPending(typeof localStorage === "undefined" ? undefined : localStorage, item.id));
  const [pendingSave, setPendingSave] = useState<unknown>(), [pendingPrepare, setPendingPrepare] = useState<unknown>(prepareRecovery.value?.payload);
  const [prepareIssue, setPrepareIssue] = useState(prepareRecovery.issue || "");
  const [frozen, setFrozen] = useState<WindowsWorkItemView>(), [versions, setVersions] = useState<WindowsWorkItemVersion[]>();
  const [versionLimit, setVersionLimit] = useState(20);
  const [leave, setLeave] = useState(false), [archiveConfirm, setArchiveConfirm] = useState(false);
  const [discardConfirm, setDiscardConfirm] = useState(false);
  const leaveResolve = useRef<((value: boolean) => void) | undefined>(undefined), lock = useRef(false), mounted = useRef(true);
  const guardRef = useRef(props.guardNavigation); guardRef.current = props.guardNavigation;
  const executionGuard = useRef<(() => Promise<boolean>) | undefined>(undefined);
  const dirty = !missionEqual(draft, base);
  const effectiveItem = item.revision >= (remote?.revision ?? -1) ? item : remote!;
  const changeTab = (tab: MissionTab) => { void (async () => { if (executionGuard.current && !await executionGuard.current()) return; props.changeLocation({ ...location, tab }); })(); };
  const update = (patch: Partial<WindowsWorkItemContent>) => { setDraft(previous => ({ ...previous, ...patch })); setNotice(""); };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; leaveResolve.current?.(false); guardRef.current(undefined); };
  }, []);
  useEffect(() => {
    if (item.revision <= baseRevision) return;
    const content = missionContent(item);
    if (missionEqual(content, base)) { setBaseRevision(item.revision); setRemote(undefined); return; }
    if (missionEqual(content, draft)) { setBase(content); setBaseRevision(item.revision); setRemote(undefined); setPendingSave(undefined); return; }
    if (!dirty && !pendingSave) { setBase(content); setDraft(content); setBaseRevision(item.revision); setRemote(undefined); }
    else setRemote(item);
  }, [item, baseRevision, base, draft, dirty, pendingSave]);
  useEffect(() => {
    try {
      if (dirty) sessionStorage.setItem(key, JSON.stringify({ version: 1, itemId: item.id, baseRevision, base, draft, updatedAt: Date.now() }));
      else sessionStorage.removeItem(key);
      setStorageError(false);
    } catch { setStorageError(true); }
  }, [key, item.id, baseRevision, base, draft, dirty]);
  const confirmLeave = async () => {
    if (lock.current || busy) { setError(t("当前请求尚未返回，请等待后再切换工作位置。")); return false; }
    if (executionGuard.current && !await executionGuard.current()) return false;
    try { if (pendingPrepare) persistMissionPending(localStorage, item.id, undefined, missionPendingSchema.parse({ command: "windows.workbench.run.prepare", payload: pendingPrepare })); }
    catch (cause) { setError(missionErrorText(cause)); return false; }
    if (!dirty && !pendingSave) return true;
    return new Promise<boolean>(resolve => { leaveResolve.current?.(false); leaveResolve.current = resolve; setLeave(true); });
  };
  useEffect(() => { guardRef.current(confirmLeave); }, [dirty, pendingSave, pendingPrepare, storageError, busy]);
  const finishLeave = (value: boolean) => { setLeave(false); leaveResolve.current?.(value); leaveResolve.current = undefined; };

  const acceptSaved = (saved: WindowsWorkItem) => {
    const content = missionContent(saved); setBase(content); setDraft(content); setBaseRevision(saved.revision); setPendingSave(undefined); setRemote(undefined); setError(""); setNotice(t("工作目标已保存。"));
    void changed().catch(() => {});
  };
  const save = async (): Promise<boolean> => {
    if (lock.current || item.archivedAt) return false;
    lock.current = true; setBusy("save"); setError(""); setNotice("");
    let submitted: WindowsWorkItemContent | undefined;
    try {
      submitted = normalizeMissionContent(draft);
      const { projectId: _projectId, ...patch } = submitted;
      const payload = pendingSave ?? { requestId: crypto.randomUUID(), expectedRevision: baseRevision, id: item.id, patch: { ...patch, dueAt: submitted.dueAt ?? null } };
      setPendingSave(payload);
      const saved = await call("windows.workbench.item.patch", payload) as WindowsWorkItem;
      if (mounted.current) acceptSaved(saved);
      return true;
    } catch (cause) {
      if (mounted.current) setError(missionErrorText(cause));
      // A lost IPC reply can still be confirmed by the actual durable content.
      // Different newer content is presented for three-way merging.
      try {
        const latest = await call("windows.workbench.item.read", { id: item.id }) as WindowsWorkItemView;
        if (mounted.current && submitted && missionEqual(missionContent(latest.item), submitted)) { acceptSaved(latest.item); return true; }
        if (mounted.current && latest.item.revision > baseRevision) { setRemote(latest.item); setPendingSave(undefined); }
      } catch { /* Retain the original input, request and actionable save error. */ }
      return false;
    } finally { lock.current = false; if (mounted.current) setBusy(""); }
  };
  const refreshLatest = async () => {
    if (lock.current) return;
    lock.current = true; setBusy("refresh"); setError("");
    try { const value = await call("windows.workbench.item.read", { id: item.id }) as WindowsWorkItemView; setRemote(value.item); setMergeChoices({}); setMergeOpen(true); }
    catch (cause) { setError(missionErrorText(cause)); }
    finally { lock.current = false; setBusy(""); }
  };
  const applyMerge = () => {
    if (!remote) return;
    const remoteContent = missionContent(remote), result = mergeMissionContent(base, draft, remoteContent);
    for (const field of result.conflicts) if (mergeChoices[field] === "remote") {
      if (remoteContent[field] === undefined) delete (result.merged as any)[field]; else (result.merged as any)[field] = structuredClone(remoteContent[field]);
    }
    setBase(remoteContent); setBaseRevision(remote.revision); setDraft(result.merged); setRemote(undefined); setPendingSave(undefined); setMergeOpen(false); setError(""); setNotice(t("已合并到最新版本，请检查内容后保存。"));
  };
  const prepare = async () => {
    if (lock.current || dirty || item.archivedAt) return;
    lock.current = true; setBusy("prepare"); setError(""); setNotice("");
    try {
      if (prepareIssue) throw Error(t(prepareIssue));
      const payload = pendingPrepare ?? { requestId: crypto.randomUUID(), expectedRevision: item.revision, id: item.id };
      setPendingPrepare(payload);
      const request = missionPendingSchema.parse({ command: "windows.workbench.run.prepare", payload });
      persistMissionPending(localStorage, item.id, undefined, request);
      const value = await call("windows.workbench.run.prepare", payload) as WindowsWorkItemView;
      if (!mounted.current) return;
      clearMissionPending(localStorage, item.id, undefined, request.payload.requestId);
      setPendingPrepare(undefined); setFrozen(value);
      props.changeLocation({ ...location, runId: value.item.runs.at(-1)?.id, tab: "runs" });
      await changed();
    } catch (cause) { if (mounted.current) setError(missionErrorText(cause)); }
    finally { lock.current = false; if (mounted.current) setBusy(""); }
  };
  const archive = async () => {
    if (lock.current || dirty) return;
    lock.current = true; setBusy("archive"); setError("");
    try { await call("windows.workbench.item.archive", { requestId: crypto.randomUUID(), expectedRevision: item.revision, id: item.id, archived: !item.archivedAt }); await changed(); setArchiveConfirm(false); }
    catch (cause) { setError(missionErrorText(cause)); }
    finally { lock.current = false; setBusy(""); }
  };
  // The shell owns exits and invokes this detail's registered guard exactly once.
  const openJob = (job: Job) => props.open(job);
  const navigateAway = (action: () => void) => action();
  const merge = remote ? mergeMissionContent(base, draft, missionContent(remote)) : undefined;
  const disabled = !!busy || !!pendingSave || !!pendingPrepare || !!prepareIssue || !!item.archivedAt;
  return <section className="wmc-work-detail" data-testid="mission-work-detail" aria-label={item.title} tabIndex={-1}>
    <header className="wmc-work-heading"><div><p className="wmc-eyebrow">{project.name} / {t("工作目标")}</p><h2>{draft.title || item.title}</h2><p className="wmc-work-meta"><span>{t("已保存版本 {revision}", { revision: baseRevision })}</span><span>{t("{count} 个阶段", { count: draft.steps.length })}</span><span>{t("{count} 次执行", { count: item.runs.length })}</span>{dirty && <strong>{t("有未保存修改")}</strong>}</p></div><div className="wmc-inline-actions">{props.renderWorkActions ? props.renderWorkActions({ item: effectiveItem, project, jobs: props.snapshot.jobs, runViews: props.runViews, dirty: dirty || !!pendingSave || !!pendingPrepare || !!busy, initialEvidenceTab: props.initialEvidenceTab, navigationRequestId: props.navigationRequestId, onRecordHandled: props.onRecordHandled, onChanged: changed, onOpenItem: async id => { await props.openItem?.(id); } }) : <button type="button" title={t("查看目标版本记录")} aria-label={t("查看目标版本记录")} disabled={!!busy} onClick={() => { setVersionLimit(20); setBusy("history"); void call("windows.workbench.item.history", { id: item.id }).then(setVersions).catch(cause => setError(missionErrorText(cause))).finally(() => setBusy("")); }}><History size={16}/></button>}<button type="button" aria-label={t(item.archivedAt ? "恢复这个工作目标" : "归档这个工作目标")} title={t(item.archivedAt ? "恢复这个工作目标" : "归档这个工作目标")} disabled={!!busy || dirty} onClick={() => setArchiveConfirm(true)}>{item.archivedAt ? <Undo2 size={16}/> : <Archive size={16}/>}</button></div></header>
    <nav className="wmc-tabs" role="tablist" aria-label={t("工作目标视图")}>{tabLabels.map(([tab, label, Icon]) => <button type="button" role="tab" id={`wmc-tab-${tab}`} aria-controls={`wmc-panel-${tab}`} aria-selected={location.tab === tab} tabIndex={location.tab === tab ? 0 : -1} key={tab} onKeyDown={event => { if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return; const index = tabLabels.findIndex(value => value[0] === tab); const target = event.key === "ArrowRight" ? (index + 1) % tabLabels.length : event.key === "ArrowLeft" ? (index + tabLabels.length - 1) % tabLabels.length : event.key === "Home" ? 0 : event.key === "End" ? tabLabels.length - 1 : -1; if (target < 0) return; event.preventDefault(); changeTab(tabLabels[target][0]); document.getElementById(`wmc-tab-${tabLabels[target][0]}`)?.focus(); }} onClick={() => changeTab(tab)}><Icon size={15}/>{t(label)}{tab === "runs" && item.runs.length > 0 && <span>{item.runs.length}</span>}{tab === "context" && draft.contextPackIds.length > 0 && <span>{draft.contextPackIds.length}</span>}</button>)}</nav>
    {error && <div className="wmc-alert wmc-detail-notice" role="alert"><span>{error}</span>{!!pendingSave && <button type="button" disabled={!!busy} onClick={() => void save()}>{t("重试同一保存")}</button>}{!!pendingPrepare && <button type="button" disabled={!!busy} onClick={() => void prepare()}>{t("重试同一准备")}</button>}</div>}
    {(!!pendingPrepare || !!prepareIssue) && <aside className="wmc-alert wmc-detail-notice" role="status" data-testid="mission-prepare-recovery"><p>{t("执行准备有一条原请求待核实；读取记录或重试原请求后再准备下一版。")}</p>{!!pendingPrepare && <button type="button" disabled={!!busy} onClick={() => void prepare()}>{t("重试同一准备")}</button>}<button type="button" disabled={!!busy} onClick={() => { if (lock.current) return; lock.current = true; setBusy("reconcile"); void call("windows.workbench.item.read", { id: item.id }).then(async () => { await changed(); if (!mounted.current) return; reconcileMissionPending(localStorage, item.id); setPendingPrepare(undefined); setPrepareIssue(""); setError(""); }).catch(cause => { if (mounted.current) setError(missionErrorText(cause)); }).finally(() => { lock.current = false; if (mounted.current) setBusy(""); }); }}>{t("核对当前状态并重新确认")}</button><CopyButton text={pendingPrepare ? JSON.stringify(pendingPrepare, null, 2) : prepareRecovery.raw || prepareIssue} label={t("复制原执行请求")}/></aside>}
    {notice && <p className="wmc-success-note wmc-detail-notice" role="status"><Check size={15}/>{notice}</p>}
    {storageError && <div className="wmc-alert wmc-detail-notice" role="alert"><span>{t("草稿恢复存储暂不可用，请保留输入后重试。")}</span><CopyButton text={JSON.stringify(draft, null, 2)} label={t("复制工作草稿")}/></div>}
    {remote && remote.revision > baseRevision && <div className="wmc-alert wmc-detail-notice" role="status"><span>{t("这个工作已有新版本，本地修改已保留。合并后再保存。")}</span><button type="button" disabled={!!busy} onClick={() => { setMergeChoices({}); setMergeOpen(true); }}>{t("比较并合并")}</button></div>}
    {!!item.archivedAt && <p className="wmc-detail-notice wmc-caption">{t("此工作已归档。恢复后可以继续编辑目标与计划。")}</p>}
    <div className="wmc-detail-scroll" role="tabpanel" id={`wmc-panel-${location.tab}`} aria-labelledby={`wmc-tab-${location.tab}`}>
      {location.tab === "brief" && <div className="wmc-brief-editor"><header className="wmc-section-heading"><div><h2>{t("定义结果与边界")}</h2><p>{t("把希望交付的结果写清楚，再决定如何执行和验收。")}</p></div></header><fieldset disabled={disabled}>
        <label><span>{t("工作名称")}</span><input value={draft.title} maxLength={160} onChange={event => update({ title: event.target.value })}/></label>
        <label><span>{t("目标与背景")}</span><textarea rows={7} value={draft.brief} maxLength={24000} onChange={event => update({ brief: event.target.value })}/></label>
        <div className="wmc-field-grid"><label><span>{t("工作范围")}</span><textarea rows={4} value={draft.scope.join("\n")} placeholder={t("每行一项，例如：登录流程、错误状态、验收文档")}
          onChange={event => update({ scope: event.target.value.split("\n") })}/><small>{t("本次工作应该覆盖哪些内容")}</small></label><label><span>{t("范围之外")}</span><textarea rows={4} value={draft.exclusions.join("\n")} placeholder={t("每行一项，例如：生产部署、支付设置")}
          onChange={event => update({ exclusions: event.target.value.split("\n") })}/><small>{t("哪些内容需要保持独立或暂不处理")}</small></label></div>
        <div className="wmc-field-grid"><label><span>{t("工作优先级")}</span><select value={draft.priority} onChange={event => update({ priority: event.target.value as WindowsWorkItemContent["priority"] })}><option value="normal">{t("普通")}</option><option value="high">{t("优先处理")}</option><option value="low">{t("空闲时处理")}</option></select></label><label><span>{t("目标日期")}</span><input type="date" value={missionDateValue(draft.dueAt)} onChange={event => update({ dueAt: missionDateInput(event.target.value) })}/><small>{t("用于组织工作，不会自动启动任务。")}</small></label></div>
        <section className="wmc-subsection"><h3><ClipboardCheck size={17}/>{t("完成标准")}</h3><WindowsMissionCriteria value={draft.criteria} change={criteria => update({ criteria })} disabled={disabled}/></section>
      </fieldset></div>}
      {location.tab === "plan" && <WindowsMissionPlan steps={draft.steps} change={steps => update({ steps })} disabled={disabled}/>}
      {location.tab === "context" && <section className="wmc-context-section"><header className="wmc-section-heading"><div><h2>{t("为这项工作准备来源")}</h2><p>{t("选择实际要使用的资料，保存工作目标后再冻结执行输入。")}</p></div></header>{props.renderContext ? props.renderContext({ item: effectiveItem, project, selectedPackIds: draft.contextPackIds, initialRecord: props.initialRecord, onRecordHandled: props.onRecordHandled, onSelection: async ids => { if (disabled) throw Error(t("请等待当前保存完成后再修改来源")); update({ contextPackIds: ids }); }, onChanged: changed }) : <div className="wmc-inline-empty"><BookOpen size={24}/><h3>{t("项目说明会随准备结果一同保存")}</h3><p>{t("当前项目已保存的说明将在准备执行时展示；更多资料可以在原会话中补充。")}</p>{project.instructions && <pre>{project.instructions}</pre>}</div>}</section>}
      {(location.tab === "runs" || location.tab === "review") && <WindowsMissionExecution key={`${item.id}:${location.runId ?? "latest"}`} item={effectiveItem} project={project} runViews={props.runViews} snapshot={props.snapshot} call={call} open={job => void openJob(job)} tasks={(filter, project) => void navigateAway(() => props.tasks(filter, project))} settings={section => void navigateAway(() => props.settings(section))} approval={props.approval} selectedRunId={location.runId} chooseRun={runId => props.changeLocation({ ...location, runId })} mode={location.tab} changed={changed} guardNavigation={guard => { executionGuard.current = guard; }} renderVerification={props.renderVerification} showPlan={() => changeTab("plan")}/>}
    </div>
    <footer className="wmc-work-actions"><div><span className={dirty ? "wmc-unsaved" : "wmc-saved"}>{dirty ? t("草稿尚未保存") : t("目标与计划已保存")}</span><small>{dirty ? t("执行准备只使用已保存版本。") : t("先查看冻结的输入，再明确开始执行。")}</small></div><div className="wmc-inline-actions">{dirty && <button type="button" disabled={!!busy || !!pendingSave} onClick={() => setDiscardConfirm(true)}>{t("撤销本地修改")}</button>}<button type="button" disabled={!!busy || !dirty || !!item.archivedAt || (!!remote && remote.revision > baseRevision)} onClick={() => void save()}>{busy === "save" ? <LoaderCircle size={15} className="spin"/> : <Save size={15}/>} {t("保存修改")}</button><button type="button" className="wmc-primary" disabled={!!busy || dirty || !!pendingSave || !!pendingPrepare || !!prepareIssue || !!item.archivedAt} data-testid="mission-prepare" onClick={() => void prepare()}>{busy === "prepare" ? <LoaderCircle size={15} className="spin"/> : <ArrowRight size={15}/>} {t("准备执行")}</button></div></footer>
    {frozen && <WindowsMissionFrozenRun value={frozen} call={call} changed={changed} close={() => setFrozen(undefined)} started={runId => { setFrozen(undefined); props.changeLocation({ ...location, runId, tab: "runs" }); }}/>}
    {mergeOpen && remote && merge && <Dialog title={t("比较并合并工作草稿")} onClose={() => setMergeOpen(false)}><div className="wmc-modal wmc-merge"><header><h2>{t("比较并合并工作草稿")}</h2><p>{t("独立修改会自动合并；同一字段的不同修改需要你选择。应用合并后仍需保存。")}</p></header>{merge.conflicts.length ? merge.conflicts.map(field => <fieldset key={field}><legend>{t(missionFieldNames[field])}</legend><div className="wmc-field-grid"><label className="wmc-merge-choice"><span><input type="radio" name={`merge-${field}`} checked={mergeChoices[field] === "local"} onChange={() => setMergeChoices({ ...mergeChoices, [field]: "local" })}/>{t("保留本地修改")}</span><pre>{fieldText(draft[field])}</pre></label><label className="wmc-merge-choice"><span><input type="radio" name={`merge-${field}`} checked={mergeChoices[field] === "remote"} onChange={() => setMergeChoices({ ...mergeChoices, [field]: "remote" })}/>{t("采用已保存版本")}</span><pre>{fieldText(remote[field])}</pre></label></div></fieldset>) : <p>{t("没有字段冲突，可以将本地修改合并到最新版本。")}</p>}<footer><button type="button" onClick={() => setMergeOpen(false)}>{t("继续检查")}</button><button type="button" className="wmc-primary" disabled={merge.conflicts.some(field => !mergeChoices[field])} onClick={applyMerge}>{t("应用合并到草稿")}</button></footer></div></Dialog>}
    {versions && <Dialog title={t("工作目标的版本记录")} onClose={() => setVersions(undefined)}><div className="wmc-modal"><header><h2>{t("工作目标的版本记录")}</h2><p>{t("旧版本可以恢复为当前草稿；已有运行和审阅记录会保留。")}</p></header><div className="wmc-version-list">{[...versions].reverse().slice(0, versionLimit).map(version => <details key={version.id}><summary><strong>{t("版本 {revision}", { revision: version.revision })}</strong><span>{formatDate(version.at)}</span></summary><h3>{version.content.title}</h3><p className="wmc-prewrap">{version.content.brief}</p><p>{t("{count} 个阶段", { count: version.content.steps.length })} · {t("{count} 项完成标准", { count: version.content.criteria.length })}</p><button type="button" disabled={!!item.archivedAt || !!pendingSave} onClick={() => { setDraft(missionContent(version.content)); setVersions(undefined); setNotice(t("旧版本已放入当前草稿，请检查后保存。")); }}>{t("作为草稿恢复")}</button></details>)}{versions.length > versionLimit && <button type="button" onClick={() => setVersionLimit(value => value + 20)}>{t("查看更多版本")}</button>}</div></div></Dialog>}
    {leave && <Dialog title={t("保留当前工作草稿")} onClose={() => finishLeave(false)}><div className="wmc-modal"><h2>{t("这个目标还有未保存的修改")}</h2><p>{t("你可以保存后切换，或保留本窗口的恢复草稿稍后继续。")}</p>{storageError && <p className="wmc-alert">{t("草稿恢复存储暂不可用，请先保存或复制内容。")}</p>}<footer><button type="button" onClick={() => finishLeave(false)}>{t("继续编辑")}</button><button type="button" disabled={storageError || !!busy} onClick={() => finishLeave(true)}>{t("保留草稿并切换")}</button><button type="button" className="wmc-primary" disabled={!!busy || !!remote || !!item.archivedAt} onClick={() => void save().then(ok => { if (ok) finishLeave(true); })}>{t("保存并切换")}</button></footer></div></Dialog>}
    {discardConfirm && <Dialog title={t("撤销本地修改")} onClose={() => setDiscardConfirm(false)}><div className="wmc-modal"><h2>{t("恢复到最近读取的已保存内容？")}</h2><p>{t("这会丢弃当前目标尚未保存的本地修改。")}</p><footer><button type="button" onClick={() => setDiscardConfirm(false)}>{t("保留修改")}</button><button type="button" onClick={() => { const content = missionContent(remote ?? item); setBase(content); setDraft(content); setBaseRevision((remote ?? item).revision); setRemote(undefined); setError(""); setPendingSave(undefined); setDiscardConfirm(false); }}>{t("确认撤销本地修改")}</button></footer></div></Dialog>}
    {archiveConfirm && <Dialog title={t(item.archivedAt ? "恢复工作目标" : "归档工作目标")} busy={!!busy} onClose={() => setArchiveConfirm(false)}><div className="wmc-modal"><h2>{t(item.archivedAt ? "恢复工作目标" : "归档工作目标")}</h2><p>{t(item.archivedAt ? "恢复后可以继续编辑和准备新的执行。" : "工作记录、执行与审阅结果会保留；仍在运行的工作需要先处理。")}</p>{error && <p role="alert" className="wmc-alert">{error}</p>}<footer><button type="button" disabled={!!busy} onClick={() => setArchiveConfirm(false)}>{t("取消")}</button><button type="button" disabled={!!busy} onClick={() => void archive()}>{t(item.archivedAt ? "确认恢复" : "确认归档")}</button></footer></div></Dialog>}
  </section>;
}
