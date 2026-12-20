import React, { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ArrowUpRight, Bell, ChevronLeft, ChevronRight, CircleHelp, ClipboardCheck, FolderOpen, LoaderCircle, RefreshCw, Search, ShieldAlert } from "lucide-react";
import type { Approval, Job, Snapshot } from "../shared/types";
import type { WindowsWorkbenchView } from "../shared/windows-workbench";
import type { RecoveryPlan } from "../shared/recovery";
import type { WindowsAttentionFilter, WindowsWorkLocation } from "../shared/windows-workviews";
import { windowsAttentionItems, filterAttentionItems, attentionKindLabels, type AttentionOperations, type WindowsAttentionItem } from "./windows-attention-model";
import { useWindowsWorkviews } from "./useWindowsWorkviews";
import { missionEqual, missionPage } from "./windows-mission-model";
import { RecoveryPanel } from "./RecoveryPanel";
import { DeliveryDialog } from "./DeliveryDialog";
import { Dialog } from "./Dialog";
import { errorText, formatDate, t, useI18n } from "./i18n";
import "./windows-workflow-overviews.css";

type Call = (name: string, args?: unknown) => Promise<any>;
export interface WindowsAttentionCenterProps { snapshot: Snapshot; call: Call; open: (job: Job) => void; onOpenWork: (id: string, location: WindowsWorkLocation) => Promise<void>; settings: (section: string) => void; tasks?: (filter?: string, project?: string) => void; approval?: (request: Approval, respond: (value: unknown) => void) => React.ReactNode; back: () => void; }
const sources = { workbench: "项目目标与运行", operations: "实际调度与请求", recovery: "恢复归属计划" };
const sourceLabels = { approval: "当前请求", workbench: "工作目标运行", operations: "调度现场", recovery: "恢复计划", snapshot: "实时任务记录" };

export function WindowsAttentionCenter(props: WindowsAttentionCenterProps) {
  useI18n(); const { snapshot, call } = props, windows = snapshot.platform === "win32";
  const prefs = useWindowsWorkviews(call, windows);
  const [workbench, setWorkbench] = useState<WindowsWorkbenchView>(), [operations, setOperations] = useState<AttentionOperations>(), [recovery, setRecovery] = useState<RecoveryPlan>();
  const [sourceErrors, setSourceErrors] = useState<Partial<Record<keyof typeof sources, string>>>({}), [loaded, setLoaded] = useState(false), [reading, setReading] = useState(false);
  const [filter, setFilter] = useState<WindowsAttentionFilter>({ query: "", kind: "all" }), [hydrated, setHydrated] = useState(false), [confirmFilter, setConfirmFilter] = useState(false);
  const [page, setPage] = useState(0), [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [request, setRequest] = useState<Approval>(), [showRecovery, setShowRecovery] = useState(false), [delivery, setDelivery] = useState<string>();
  const [lastTitle, setLastTitle] = useState("");
  const alive = useRef(true), generation = useRef(0), readLock = useRef(false), actionLock = useRef(false), callRef = useRef(call); callRef.current = call;
  const load = async () => {
    if (!windows) return;
    const ticket = ++generation.current; readLock.current = true; if (alive.current) setReading(true);
    const responses = await Promise.allSettled([Promise.resolve().then(() => callRef.current("windows.workbench.read")), Promise.resolve().then(() => callRef.current("operations.read")), Promise.resolve().then(() => callRef.current("recovery.plan"))]);
    if (!alive.current || ticket !== generation.current) return;
    const failures: Partial<Record<keyof typeof sources, string>> = {};
    responses.forEach((response, index) => {
      const key = (["workbench", "operations", "recovery"] as const)[index];
      if (response.status === "rejected") { failures[key] = errorText(response.reason); return; }
      try {
        if (key === "workbench") { if (!Array.isArray(response.value?.items) || !Array.isArray(response.value?.runViews) || !Array.isArray(response.value?.projects)) throw Error(t("项目目标资料无法识别")); setWorkbench(response.value); }
        if (key === "operations") { if (!Array.isArray(response.value?.cards)) throw Error(t("调度资料无法识别")); setOperations(response.value); }
        if (key === "recovery") { if (!Array.isArray(response.value?.entries)) throw Error(t("恢复资料无法识别")); setRecovery(response.value); }
      } catch (cause) { failures[key] = errorText(cause); }
    });
    setSourceErrors(failures); setLoaded(true); setReading(false); readLock.current = false;
  };
  useEffect(() => {
    if (!windows) return; alive.current = true; void load();
    const timer = setInterval(() => { if (!readLock.current && document.visibilityState !== "hidden") void load(); }, 2500);
    return () => { alive.current = false; generation.current++; clearInterval(timer); };
  }, [windows]);
  useEffect(() => { if (!hydrated && prefs.loaded) { if (prefs.view) setFilter(structuredClone(prefs.view.attention)); setHydrated(true); } }, [prefs.loaded, prefs.view, hydrated]);
  useEffect(() => { if (prefs.error) setConfirmFilter(true); }, [prefs.error]);
  useEffect(() => {
    if (!hydrated || !prefs.view || prefs.busy || prefs.pending || prefs.error || confirmFilter || missionEqual(filter, prefs.view.attention)) return;
    const timer = setTimeout(() => { void prefs.mutate("windows.workviews.attention.save", { attention: filter }); }, 700); return () => clearTimeout(timer);
  }, [hydrated, filter, prefs.view?.revision, prefs.busy, prefs.pending, prefs.error, confirmFilter]);
  useEffect(() => { setPage(0); }, [filter.query, filter.kind, filter.projectId]);
  const allItems = windowsAttentionItems(snapshot, workbench, operations, recovery), items = filterAttentionItems(allItems, filter), pagination = missionPage(items, page, 25);
  const selected = allItems.find(item => item.id === filter.focusedId), selectedJob = snapshot.jobs.find(job => job.id === selected?.jobId);
  const liveRequest = request && snapshot.approvals.find(value => value.id === request.id && value.jobId === request.jobId && value.reviewId === request.reviewId && value.historyId === request.historyId);
  const choose = (item: WindowsAttentionItem) => { setFilter(previous => ({ ...previous, focusedId: item.id })); setLastTitle(item.title); setError(""); setNotice(""); };
  const execute = async (action: () => Promise<void>) => {
    if (actionLock.current) return; actionLock.current = true; setBusy(true); setError(""); setNotice("");
    try { await action(); } catch (cause) { if (alive.current) setError(errorText(cause)); } finally { actionLock.current = false; if (alive.current) setBusy(false); }
  };
  const openRequest = async (approval: Approval) => execute(async () => {
    if (!approval.reviewId) throw Error(t("当前请求尚无可验证身份，请打开原会话处理。"));
    const current = await callRef.current("operations.request", { jobId: approval.jobId, id: approval.id, reviewId: approval.reviewId }) as Approval;
    if (current.jobId !== approval.jobId || current.id !== approval.id || current.reviewId !== approval.reviewId) throw Error(t("请求身份已经变化，请刷新事项后重新审阅。"));
    if (alive.current) setRequest(current);
  });
  const respond = (value: unknown) => execute(async () => {
    if (!request || !liveRequest || liveRequest.responsePending) throw Error(t("这个请求已结束或更新，请重新读取当前请求。"));
    await callRef.current("approval.respond", { id: request.id, jobId: request.jobId, reviewId: request.reviewId, historyId: request.historyId, value });
    if (alive.current) { setRequest(undefined); setNotice(t("回复已提交；事项是否结束以接下来的真实状态为准。")); }
    await load();
  });
  const openWork = (item: WindowsAttentionItem, tab?: WindowsWorkLocation["tab"]) => execute(async () => {
    if (!item.location?.itemId) throw Error(t("关联目标已不可用，请打开原会话核对。"));
    const position = { ...item.location, ...(tab ? { tab } : {}) };
    // Failure to save personal organization is visible, but never changes the
    // goal or authorizes a task. Navigation still requires an explicit click.
    await props.onOpenWork(position.itemId!, position);
  });
  const saveFilter = async () => { const result = await prefs.mutate("windows.workviews.attention.save", { attention: filter }); if (result) setConfirmFilter(false); };
  const applySettings = (result?: Awaited<ReturnType<typeof prefs.retry>>) => { if (result) { setFilter(structuredClone(result.attention)); setConfirmFilter(false); } };
  if (!windows) return null;
  const partial = Object.keys(sourceErrors).length > 0;
  return <main className="windows-attention windows-workflow-overview" data-testid="windows-attention" aria-label={t("需要我处理")}>
    <header className="wov-header"><div><p className="wov-eyebrow">{t("当前工作事项")}</p><h1><Bell size={24}/>{t("需要我处理")}</h1><p>{t("集中处理真实审批、回答、阶段确认、恢复与成果审阅。")}</p></div><div className="wov-actions"><button type="button" disabled={reading} onClick={() => void load()}><RefreshCw size={15} className={reading ? "spin" : ""}/>{t("刷新事项")}</button><button type="button" disabled={busy} onClick={props.back}><ArrowLeft size={15}/>{t("返回项目工作区")}</button></div></header>
    {partial && <section className="wov-notice" role="alert"><strong>{t("部分来源尚未核实，当前清单可能不完整。")}</strong>{Object.entries(sourceErrors).map(([key, issue]) => <p key={key}>{t(sources[key as keyof typeof sources])} · {issue}</p>)}<button type="button" disabled={reading} onClick={() => void load()}>{t("重新读取全部来源")}</button></section>}
    {(prefs.error || prefs.pending || confirmFilter || prefs.view?.issue) && <div className="wov-notice" role={prefs.error ? "alert" : "status"}><span>{prefs.error || (prefs.pending ? t("有一条个人视图修改的结果尚未确认。") : prefs.view?.issue || t("事项筛选与焦点尚未保存。"))}</span>{prefs.pending && <button type="button" disabled={prefs.busy} onClick={() => void prefs.retry().then(applySettings)}>{t("重试原请求")}</button>}<button type="button" disabled={prefs.busy} onClick={() => void prefs.load(true)}>{t("读取保存记录并重新确认")}</button>{!prefs.pending && <button type="button" disabled={prefs.busy || !prefs.view} onClick={() => void saveFilter()}>{t("保存事项筛选与焦点")}</button>}</div>}
    {error && !request && <p className="wov-notice" role="alert">{error}</p>}{notice && <p className="wov-feedback" role="status">{notice}</p>}
    <div className="wov-attention-categories" aria-label={t("事项类型")}>{Object.entries(attentionKindLabels).map(([kind, label]) => <button type="button" key={kind} disabled={!hydrated || !!prefs.pending} aria-pressed={filter.kind === kind} onClick={() => setFilter(previous => ({ ...previous, kind: kind as WindowsAttentionFilter["kind"] }))}><span>{t(label)}</span><strong>{!loaded ? "—" : kind === "all" ? allItems.length : allItems.filter(item => item.kind === kind).length}</strong></button>)}</div>
    <div className="wov-query-bar"><label className="wov-search"><Search size={16}/><input data-testid="attention-query" aria-label={t("搜索事项与项目")} placeholder={t("搜索事项、原因或工作目录")} maxLength={500} disabled={!hydrated || !!prefs.pending} value={filter.query} onChange={event => setFilter(previous => ({ ...previous, query: event.target.value }))}/></label><label><span>{t("项目范围")}</span><select disabled={!hydrated || !!prefs.pending} value={filter.projectId ?? ""} onChange={event => setFilter(previous => ({ ...previous, projectId: event.target.value || undefined }))}><option value="">{t("所有项目")}</option>{workbench?.projects.map(project => <option value={project.id} key={project.id}>{project.name}</option>)}</select></label></div>
    <div className="wov-scope-summary"><span>{loaded ? t("显示 {count} 条当前事项", { count: items.length }) : t("正在核实事项数量")}</span>{operations?.at && <span>{t("调度观察于 {date}", { date: formatDate(operations.at) })}</span>}{partial && <strong>{t("来源不完整")}</strong>}{prefs.busy && <span><LoaderCircle size={13} className="spin"/>{t("正在保存个人视图…")}</span>}</div>
    <div className="wov-attention-layout"><section className="wov-attention-list" aria-label={t("当前事项列表")} data-testid="attention-list">
      {!loaded ? <div className="wov-empty"><LoaderCircle className="spin" size={24}/><h2>{t("正在读取实际工作事项")}</h2></div> : !items.length ? <div className="wov-empty"><ClipboardCheck size={28}/><h2>{t(partial ? "已读取来源中暂未发现匹配事项" : allItems.length ? "当前筛选下没有事项" : "当前没有需要处理的事项")}</h2><p>{t(partial ? "恢复全部来源后，才能确认完整的事项清单。" : "这表示当前没有观察到这些待处理事项，不代表所有目标已经完成。")}</p></div> : pagination.items.map(item => <button className="wov-attention-row" type="button" key={item.id} data-attention-id={item.id} aria-pressed={selected?.id === item.id} onClick={() => choose(item)}><span className={`wov-attention-kind ${item.kind}`}>{t(attentionKindLabels[item.kind])}</span><strong>{item.title}</strong><p>{t(item.detail)}</p><small>{item.projectName || t("未关联项目")} · {t(sourceLabels[item.source])}{item.at ? ` · ${formatDate(item.at)}` : ""}</small><ArrowRight size={15}/></button>)}
      <nav className="wov-pager" aria-label={t("事项分页")}><button type="button" disabled={pagination.page === 0} onClick={() => setPage(pagination.page - 1)}><ChevronLeft size={15}/>{t("上一页")}</button><span>{pagination.page + 1} / {pagination.pages}</span><button type="button" disabled={pagination.page >= pagination.pages - 1} onClick={() => setPage(pagination.page + 1)}>{t("下一页")}<ChevronRight size={15}/></button></nav>
    </section><aside className="wov-inspector wov-attention-detail" aria-label={t("事项详情")} data-testid="attention-detail">
      {!filter.focusedId ? <div className="wov-empty"><CircleHelp size={28}/><h2>{t("选择事项，再核对实际操作")}</h2><p>{t("审批会重新读取当前请求；恢复和审阅会打开原来的真实处理入口。")}</p></div> : !selected ? <div className="wov-empty"><h2>{lastTitle || t("上次选择的事项当前无法定位")}</h2><p>{t("事项可能已经更新，或相关来源暂不可用。刷新后重新选择，不会沿用旧的审批身份。")}</p><button type="button" onClick={() => { setFilter(previous => ({ ...previous, focusedId: undefined })); setLastTitle(""); }}>{t("清除事项焦点")}</button></div> : <><p className="wov-eyebrow">{t(attentionKindLabels[selected.kind])}</p><h2>{selected.title}</h2>{!items.some(item => item.id === selected.id) && <p className="wov-caption">{t("所选事项不在当前筛选结果中。")}</p>}<p className="wov-prewrap">{t(selected.detail)}</p><dl><dt>{t("事实来源")}</dt><dd>{t(sourceLabels[selected.source])}</dd><dt>{t("关联项目")}</dt><dd>{selected.projectName || t("未关联项目")}</dd></dl>{selected.cwd && <p className="wov-path"><FolderOpen size={14}/>{selected.cwd}</p>}{selected.request?.responsePending && <p className="wov-notice">{t("当前回复仍在确认中，请等待原请求状态更新。")}</p>}
        <div className="wov-inspector-actions">
          {selected.request && <button type="button" className="wov-primary" disabled={busy || selected.request.responsePending || !selected.request.reviewId} onClick={() => void openRequest(selected.request!)}><ShieldAlert size={15}/>{t(selected.request.kind === "input" || selected.request.kind === "elicitation" ? "读取并回答当前问题" : "读取并审阅当前请求")}</button>}
          {selected.kind === "recovery" && <button type="button" className="wov-primary" onClick={() => setShowRecovery(true)}><ShieldAlert size={15}/>{t("打开真实恢复计划")}</button>}
          {selected.location?.itemId && <button type="button" className={selected.request ? "" : "wov-primary"} disabled={busy} onClick={() => void openWork(selected, selected.kind === "review" ? "review" : "runs")}>{t(selected.kind === "review" ? "回到目标审阅成果" : selected.kind === "gate" ? "回到阶段核对并放行" : "回到关联目标处理")}<ArrowRight size={15}/></button>}
          {selected.kind === "review" && !selected.location && selectedJob?.delivery && <button type="button" className="wov-primary" onClick={() => setDelivery(selectedJob.id)}>{t("打开真实交付检查")}</button>}
          {selected.gate === "accounts" && <button type="button" onClick={() => props.settings("accounts")}>{t("检查账户与额度")}</button>}{selected.gate === "cli" && <button type="button" onClick={() => props.settings("developer")}>{t("检查 CLI 环境")}</button>}
          {props.tasks && (selected.gate === "globalDispatch" || selected.gate === "projectDispatch") && <button type="button" onClick={() => props.tasks?.("all", selected.cwd)}>{t("在任务中心核对调度设置")}</button>}
          {selectedJob && <button type="button" onClick={() => props.open(selectedJob)}>{t("打开原执行会话")}<ArrowUpRight size={14}/></button>}
        </div><p className="wov-caption">{t("只有原系统确认后的状态变化，才会更新或移除这条事项。")}</p>
      </>}
    </aside></div>
    {request && <Dialog title={t("审阅当前请求")} busy={busy} onClose={() => setRequest(undefined)}><div className="wov-modal"><h2>{t("核对当前请求后回复")}</h2><p>{snapshot.jobs.find(job => job.id === request.jobId)?.title}</p>{error && <p className="wov-notice" role="alert">{error}</p>}{!liveRequest && <p className="wov-notice">{t("这个请求已结束或更新，请重新读取当前请求。")}</p>}<fieldset disabled={busy || !liveRequest || liveRequest.responsePending}>{props.approval ? props.approval({ ...request, responsePending: liveRequest?.responsePending }, value => void respond(value)) : <button type="button" onClick={() => { const job = snapshot.jobs.find(job => job.id === request.jobId); if (job) props.open(job); }}>{t("打开原执行会话")}</button>}</fieldset><footer><button type="button" disabled={busy} onClick={() => setRequest(undefined)}>{t("关闭")}</button>{liveRequest && <button type="button" disabled={busy} onClick={() => void openRequest(liveRequest)}>{t("重新读取请求身份")}</button>}</footer></div></Dialog>}
    {showRecovery && <Dialog title={t("Windows 恢复计划")} onClose={() => { setShowRecovery(false); void load(); }}><div className="wov-modal"><RecoveryPanel snapshot={snapshot} call={call} open={job => { setShowRecovery(false); props.open(job); }}/></div></Dialog>}
    {delivery && snapshot.jobs.find(job => job.id === delivery) && <DeliveryDialog job={snapshot.jobs.find(job => job.id === delivery)!} call={call} close={() => { setDelivery(undefined); void load(); }}/>}
  </main>;
}
