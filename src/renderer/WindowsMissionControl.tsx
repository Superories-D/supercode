import React, { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronLeft, ChevronRight, FolderOpen, LayoutList, LoaderCircle, Plus, RefreshCw, Search, Settings2, Wrench, Command, PanelsTopLeft } from "lucide-react";
import type { Approval, Job } from "../shared/types";
import type { WindowsProjectProfile, WindowsWorkbenchView, WindowsWorkItem, WindowsWorkRun, WindowsRunView } from "../shared/windows-workbench";
import type { WindowsWorkspaceProps } from "./WindowsWorkspace";
import { windowsNavigationTargetSchema, type WindowsProjectTool, type WindowsEvidenceTab, type WindowsRecordIntent, type WindowsRecordHandled } from "../shared/windows-navigation";
import { WindowsMissionCreateForm, WindowsMissionProjectForm } from "./WindowsMissionForms";
import { ProjectOverview } from "./ProjectOverview";
import { WindowsMissionDetail } from "./WindowsMissionDetail";
import { Dialog } from "./Dialog";
import { MISSION_LOCATION_KEY, missionPage, missionStatus, parseMissionLocation, resolveMissionIntent, resolveMissionLocation, type MissionLocation, type MissionLocationIntent, type MissionStatus } from "./windows-mission-model";
import { errorText, formatDate, t, useI18n } from "./i18n";
import "./windows-mission-control.css";

export interface MissionContextSlot {
  item: WindowsWorkItem; project: WindowsProjectProfile; selectedPackIds: string[];
  onSelection: (ids: string[]) => Promise<void>; onChanged: () => Promise<void>;
  initialRecord?: WindowsRecordIntent; onRecordHandled?: WindowsRecordHandled;
}
export interface MissionVerificationSlot {
  item: WindowsWorkItem; project: WindowsProjectProfile; run?: WindowsWorkRun; runView?: WindowsRunView;
  onChanged: () => Promise<void>;
  selectedEvidence?: { id: string; sha256: string }[];
  onEvidence?: (evidence: { id: string; sha256: string }[]) => void;
}
export interface MissionPlaybooksSlot { project: WindowsProjectProfile; item?: WindowsWorkItem; items: WindowsWorkItem[]; onCreateWork: () => void; onOpenItem: (id: string) => Promise<void>; onChanged: () => Promise<void>; initialTab?: WindowsProjectTool; initialRecord?: WindowsRecordIntent; navigationRequestId?: string; onRecordHandled?: WindowsRecordHandled; }
export interface MissionWorkActionsSlot { item: WindowsWorkItem; project: WindowsProjectProfile; jobs: Job[]; runViews: WindowsRunView[]; dirty: boolean; onChanged: () => Promise<void>; onOpenItem: (id: string) => Promise<void>; initialEvidenceTab?: WindowsEvidenceTab; navigationRequestId?: string; onRecordHandled?: WindowsRecordHandled; }
export interface WindowsMissionControlProps extends WindowsWorkspaceProps {
  restoreProject?: () => void;
  approval?: (request: Approval, respond: (value: unknown) => void) => React.ReactNode;
  renderContext?: (context: MissionContextSlot) => React.ReactNode;
  renderVerification?: (context: MissionVerificationSlot) => React.ReactNode;
  renderPlaybooks?: (context: MissionPlaybooksSlot) => React.ReactNode;
  renderWorkActions?: (context: MissionWorkActionsSlot) => React.ReactNode;
  workspaceActions?: React.ReactNode | ((navigate: (action: () => void) => Promise<void>) => React.ReactNode);
  externalLocationIntent?: MissionLocationIntent;
  onExternalLocationHandled?: (requestId: string, result: "opened" | "cancelled" | "failed") => void;
}
export const missionStatusLabels: Record<MissionStatus, string> = {
  draft: "工作草稿", revised: "有新修改待执行", ready: "准备就绪", active: "正在执行", attention: "需要处理", paused: "执行已暂停",
  "awaiting-review": "等待审阅", accepted: "成果已接受", cancelled: "执行已取消", archived: "已归档",
};
const filters: Array<[string, string]> = [["all", "所有进行中的工作"], ["draft", "草稿与待启动"], ["active", "正在执行"], ["attention", "需要我处理"], ["awaiting-review", "等待审阅"], ["accepted", "已接受成果"], ["archived", "归档工作"]];

export function WindowsMissionControl(props: WindowsMissionControlProps) {
  useI18n();
  const { snapshot, call, commands, tasks } = props;
  const [view, setView] = useState<WindowsWorkbenchView>(), [error, setError] = useState("");
  const [reading, setReading] = useState(false), [contextError, setContextError] = useState(false);
  const [location, setLocation] = useState<MissionLocation>(() => { try { return parseMissionLocation(localStorage.getItem(MISSION_LOCATION_KEY)); } catch { return { tab: "brief" }; } });
  const [query, setQuery] = useState(""), [filter, setFilter] = useState("all"), [page, setPage] = useState(0);
  const [projectSearch, setProjectSearch] = useState(""), [projectEditor, setProjectEditor] = useState<WindowsProjectProfile | "new">(), [creating, setCreating] = useState(false);
  const [playbooks, setPlaybooks] = useState(false);
  const [navigationTarget, setNavigationTarget] = useState<MissionLocationIntent>();
  const [navigationError, setNavigationError] = useState(""), [navigating, setNavigating] = useState(false);
  const alive = useRef(true), readSequence = useRef(0), pendingReads = useRef(0), callRef = useRef(call), viewRef = useRef(view);
  const confirmNavigation = useRef<(() => Promise<boolean>) | undefined>(undefined);
  const handledIntent = useRef(""), intentGeneration = useRef(0), intentRef = useRef(props.externalLocationIntent);
  const waitingIntent = useRef<MissionLocationIntent | undefined>(undefined);
  const restoredLocation = useRef(false), lastSelection = useRef<{ project?: WindowsProjectProfile; item?: WindowsWorkItem }>({});
  intentRef.current = props.externalLocationIntent;
  callRef.current = call; viewRef.current = view;
  const refresh = useCallback(async () => {
    const sequence = ++readSequence.current; pendingReads.current++; if (alive.current) setReading(true);
    try {
      const next = await callRef.current("windows.workbench.read") as WindowsWorkbenchView;
      if (!next || next.schemaVersion !== 1 || !Array.isArray(next.projects) || !Array.isArray(next.items) || !Array.isArray(next.runViews) || !Number.isSafeInteger(next.revision)) throw Error(t("工作区返回了无法识别的数据，请刷新后重试。"));
      if (alive.current && sequence === readSequence.current && (!viewRef.current || next.revision >= viewRef.current.revision)) { setView(next); viewRef.current = next; setError(""); }
      return next;
    } catch (cause) { if (alive.current && sequence === readSequence.current) setError(errorText(cause)); throw cause; }
    finally { pendingReads.current--; if (alive.current && sequence === readSequence.current) setReading(false); }
  }, []);
  useEffect(() => {
    if (snapshot.platform !== "win32") return;
    alive.current = true; void refresh().catch(() => {});
    const timer = setInterval(() => { if (!pendingReads.current && document.visibilityState !== "hidden") void refresh().catch(() => {}); }, 2500);
    const focus = () => { if (!pendingReads.current) void refresh().catch(() => {}); };
    window.addEventListener("focus", focus);
    return () => { alive.current = false; readSequence.current++; clearInterval(timer); window.removeEventListener("focus", focus); };
  }, [snapshot.platform, refresh]);
  useEffect(() => {
    if (!view || restoredLocation.current) return;
    restoredLocation.current = true;
    setLocation(previous => { const resolved = resolveMissionLocation(view, previous); return JSON.stringify(resolved) === JSON.stringify(previous) ? previous : resolved; });
  }, [view]);
  useEffect(() => {
    if (!view || !location.projectId) return;
    try { localStorage.setItem(MISSION_LOCATION_KEY, JSON.stringify({ version: 1, ...location })); setContextError(false); }
    catch { setContextError(true); }
  }, [location, !!view]);
  useEffect(() => { setPage(0); }, [query, filter, location.projectId]);
  const cancelPendingNavigation = () => {
    if (waitingIntent.current) { const pending = waitingIntent.current; waitingIntent.current = undefined; setNavigating(false); props.onExternalLocationHandled?.(pending.requestId, "cancelled"); }
    setNavigationTarget(undefined);
  };
  const navigate = async (next: MissionLocation) => {
    if ((next.itemId !== location.itemId || next.projectId !== location.projectId) && confirmNavigation.current && !await confirmNavigation.current()) return;
    cancelPendingNavigation(); setLocation(next);
  };
  const afterDraftCheck = async (action: () => void) => {
    if (confirmNavigation.current && !await confirmNavigation.current()) return;
    cancelPendingNavigation();
    action();
  };
  const recordHandled: WindowsRecordHandled = (requestId, result) => {
    if (waitingIntent.current?.requestId !== requestId) return;
    waitingIntent.current = undefined; setNavigating(false);
    if (result !== "opened") { setNavigationTarget(undefined); setNavigationError(t(result === "missing" ? "原记录已不可用，工作位置没有替换为其他记录。" : "工作入口未能确认打开，请检查提示后重试。")); }
    props.onExternalLocationHandled?.(requestId, result === "opened" ? "opened" : "failed");
  };
  const openExternal = async (intent: MissionLocationIntent) => {
    const generation = ++intentGeneration.current; handledIntent.current = intent.requestId;
    setNavigating(true); setNavigationError("");
    try {
      const next = await refresh();
      if (!alive.current || generation !== intentGeneration.current || intentRef.current?.requestId !== intent.requestId) return;
      const destination = resolveMissionIntent(next, intent);
      if (intent.projectTool || intent.evidence || intent.record) {
        const target = windowsNavigationTargetSchema.parse(intent.projectTool ? { kind: "projectTool", projectId: destination.projectId, tab: intent.projectTool, ...(intent.record ? { recordId: intent.record.id, recordKind: intent.record.kind } : {}) } : intent.evidence ? { kind: "evidence", projectId: destination.projectId, itemId: destination.itemId, tab: intent.evidence, runId: destination.runId } : { kind: "work", ...destination, reference: intent.record });
        await callRef.current("windows.navigation.resolve", { target });
        if (intent.projectTool && !props.renderPlaybooks || intent.evidence && !props.renderWorkActions || intent.record && !intent.projectTool && !props.renderContext) throw Error(t("当前工作区尚未连接这个入口，请刷新后重试。"));
      }
      if (confirmNavigation.current && !await confirmNavigation.current()) { props.onExternalLocationHandled?.(intent.requestId, "cancelled"); return; }
      if (!alive.current || generation !== intentGeneration.current || intentRef.current?.requestId !== intent.requestId) return;
      setQuery(""); setFilter(next.items.find(value => value.id === destination.itemId)?.archivedAt !== undefined ? "archived" : "all");
      waitingIntent.current = intent; setNavigationTarget(intent); setLocation(destination); setPlaybooks(!!intent.projectTool);
    } catch (cause) {
      if (alive.current && generation === intentGeneration.current) { waitingIntent.current = undefined; setNavigationError(errorText(cause)); props.onExternalLocationHandled?.(intent.requestId, "failed"); }
    } finally { if (alive.current && generation === intentGeneration.current && waitingIntent.current?.requestId !== intent.requestId) setNavigating(false); }
  };
  useEffect(() => {
    const intent = waitingIntent.current;
    if (!intent || intent.requestId !== navigationTarget?.requestId) return;
    if (!intent.projectTool && !intent.evidence && !intent.record && (!intent.projectId || location.projectId === intent.projectId) && (!intent.itemId || location.itemId === intent.itemId) && (!intent.runId || location.runId === intent.runId)) {
      const frame = requestAnimationFrame(() => { if (waitingIntent.current?.requestId === intent.requestId) { document.querySelector<HTMLElement>('[data-testid="mission-work-detail"]')?.focus({ preventScroll: true }); recordHandled(intent.requestId, "opened"); } });
      return () => cancelAnimationFrame(frame);
    }
    const timer = setTimeout(() => { if (waitingIntent.current?.requestId === intent.requestId) recordHandled(intent.requestId, "failed"); }, 20000);
    return () => clearTimeout(timer);
  }, [navigationTarget?.requestId, location.projectId, location.itemId, location.runId, location.tab]);
  useEffect(() => {
    if (snapshot.platform === "win32" && view && props.externalLocationIntent && handledIntent.current !== props.externalLocationIntent.requestId) void openExternal(props.externalLocationIntent);
  }, [props.externalLocationIntent?.requestId, !!view, snapshot.platform]);
  const actualProject = view?.projects.find(value => value.id === location.projectId);
  const project = actualProject ?? (lastSelection.current.project?.id === location.projectId ? lastSelection.current.project : undefined);
  const actualItem = view?.items.find(value => value.id === location.itemId && value.projectId === project?.id);
  // Keep the mounted editor when a background read loses its source. The user
  // can preserve the draft and explicitly choose another location.
  const item = actualItem ?? (lastSelection.current.item?.id === location.itemId && lastSelection.current.item?.projectId === project?.id ? lastSelection.current.item : undefined);
  lastSelection.current = { project, item };
  const projectItems = view?.items.filter(value => value.projectId === project?.id) ?? [];
  const available = projectItems.filter(value => {
    const status = missionStatus(value, view?.runViews ?? []);
    if (filter === "archived" ? status !== "archived" : status === "archived") return false;
    if (filter === "draft" && !["draft", "revised", "ready", "paused", "cancelled"].includes(status)) return false;
    if (filter !== "all" && filter !== "draft" && filter !== "archived" && status !== filter) return false;
    return `${value.title} ${value.brief}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  }).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  const pagination = missionPage(available, page);
  const projects = view?.projects.filter(value => !value.archivedAt && (value.id === project?.id || `${value.name} ${value.cwd}`.toLocaleLowerCase().includes(projectSearch.toLocaleLowerCase()))) ?? [];
  const reload = useCallback(async () => { await refresh(); }, [refresh]);
  if (snapshot.platform !== "win32") return null;
  const openItem = (value: WindowsWorkItem) => void navigate({
    projectId: value.projectId, itemId: value.id, runId: value.runs.at(-1)?.id, tab: "brief",
  });
  const overview = <ProjectOverview
    snapshot={snapshot} project={project}
    latest={projectItems.filter(entry => !entry.archivedAt).sort((a, b) => b.updatedAt - a.updatedAt)[0]}
    resume={openItem} restore={props.restoreProject}
    open={props.open} all={() => tasks("all", project?.cwd)}
    chat={() => props.newChat(project?.cwd)}
    create={() => project ? setCreating(true) : setProjectEditor("new")}
  />;
  return <main className="windows-mission-control" data-testid="windows-mission-control" aria-label={t("项目工作区")} tabIndex={-1}>
    <header className="wmc-workspace-header">
      <h1 className="wmc-workspace-title">{t("项目工作区")}</h1>
      <div className="wmc-header-actions">{typeof props.workspaceActions === "function" ? props.workspaceActions(afterDraftCheck) : props.workspaceActions}{commands && <button type="button" title={t("命令面板")} onClick={commands}><Command size={16}/><span>{t("命令面板")}</span></button>}<button type="button" title={t("刷新工作区")} aria-label={t("刷新工作区")} disabled={reading} onClick={() => void refresh().catch(() => {})}><RefreshCw size={16} className={reading ? "spin" : ""}/></button><button className="wmc-add-project" type="button" title={t("添加项目")} aria-label={t("添加项目")} disabled={!view} onClick={() => void afterDraftCheck(() => setProjectEditor("new"))}><Plus size={16}/><span>{t("项目")}</span></button></div>
    </header>
    {(error || view?.issue || contextError) && <div className="wmc-workspace-notice" role="alert">{error || view?.issue || t("工作位置暂时无法保存；当前编辑内容仍保留。")}{error && <button type="button" disabled={reading} onClick={() => void refresh().catch(() => {})}>{t("重试读取")}</button>}</div>}
    {navigating && <p className="wmc-workspace-notice" role="status">{t("正在核对并定位工作位置…")}</p>}
    {view && (item && !actualItem || project && (!actualProject || actualProject.archivedAt !== undefined)) && <p className="wmc-workspace-notice" role="alert">{t("当前工作来源已移除或归档。编辑草稿仍保留；请复制内容或明确选择其他位置。")}</p>}
    {navigationError && <div className="wmc-workspace-notice" role="alert"><span>{navigationError}</span>{props.externalLocationIntent && <button type="button" disabled={navigating} onClick={() => void openExternal(props.externalLocationIntent!)}>{t("重新定位")}</button>}</div>}
    {!view ? <div className="wmc-loading" role="status"><LoaderCircle size={25} className="spin"/><h2>{t("正在读取项目与工作目标")}</h2><p>{t("等待本机记录返回后再显示执行状态。")}</p></div>
      : !project && !view.projects.some(value => !value.archivedAt) ? overview
      : <>
        <div className="wmc-layout">
          <aside className="wmc-work-list" aria-label={t("项目工作目标")}>
            <div className="wmc-project-bar">
              <FolderOpen size={18}/><div className="wmc-project-choice"><label htmlFor="wmc-project-picker">{t("当前项目")}</label><select id="wmc-project-picker" data-testid="mission-project-picker" value={project?.id ?? ""} onChange={event => void navigate({ projectId: event.target.value, tab: "brief" })}>{projects.map(value => <option key={value.id} value={value.id}>{value.name}</option>)}</select></div>
              {view.projects.length > 12 && <label className="wmc-project-search"><Search size={14}/><input aria-label={t("筛选项目名称或目录")} value={projectSearch} onChange={event => setProjectSearch(event.target.value)} placeholder={t("查找项目")}/></label>}
              <button type="button" className="wmc-project-settings" disabled={!project} title={t("项目工作约定")} aria-label={t("项目工作约定")} onClick={() => project && setProjectEditor(project)}><Settings2 size={16}/></button>
            </div>

            <button type="button" className="wmc-overview-link" aria-current={!item ? "page" : undefined}
              onClick={() => void navigate({ projectId: project?.id, tab: "brief" })}>
              <PanelsTopLeft size={16}/>{t("项目概览")}
            </button>
            <div className="wmc-list-heading"><h2>{t("工作目标")}<span>{projectItems.filter(value => !value.archivedAt).length}</span></h2><button type="button" className="wmc-primary wmc-icon-button" title={t("建立工作目标")} aria-label={t("建立工作目标")} data-testid="mission-new-work" disabled={!project} onClick={() => void afterDraftCheck(() => setCreating(true))}><Plus size={17}/></button></div>
            <label className="wmc-search"><Search size={15}/><input aria-label={t("搜索工作目标")} value={query} maxLength={200} onChange={event => setQuery(event.target.value)} placeholder={t("查找目标与背景")}/></label>
            <select className="wmc-status-filter" aria-label={t("筛选工作状态")} value={filter} onChange={event => setFilter(event.target.value)}>{filters.map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}</select>
            <div className="wmc-items" data-testid="mission-work-list">{pagination.items.map(value => { const status = missionStatus(value, view.runViews); return <button type="button" key={value.id} aria-current={item?.id === value.id ? "page" : undefined} data-work-id={value.id} onClick={() => openItem(value)} title={value.title}><span className={`wmc-item-state ${status}`}>{t(missionStatusLabels[status])}</span><strong>{value.title}</strong><small>{value.priority === "high" && `${t("优先处理")} · `}{formatDate(value.updatedAt)}</small></button>; })}
              {!pagination.total && <p className="wmc-list-empty">{t(projectItems.length ? "当前条件下没有工作目标" : "还没有工作目标。先写下你希望交付的结果。")}</p>}
            </div>
            {pagination.pages > 1 && <nav className="wmc-list-pager" aria-label={t("工作目标分页")}><button type="button" disabled={pagination.page === 0} aria-label={t("上一页工作目标")} onClick={() => setPage(pagination.page - 1)}><ChevronLeft size={15}/></button><span>{pagination.page + 1}/{pagination.pages}</span><button type="button" disabled={pagination.page >= pagination.pages - 1} aria-label={t("下一页工作目标")} onClick={() => setPage(pagination.page + 1)}><ChevronRight size={15}/></button></nav>}
            <footer>{props.renderPlaybooks && <button type="button" onClick={() => void afterDraftCheck(() => { setNavigationTarget(undefined); setPlaybooks(true); })}><Wrench size={15}/>{t("项目工具")}<ArrowRight size={14}/></button>}<button type="button" onClick={() => tasks("all", project?.cwd)}><LayoutList size={15}/>{t("查看项目全部会话")}<ArrowRight size={14}/></button></footer>
          </aside>
          {item && project ? <WindowsMissionDetail key={item.id} item={item} project={project} runViews={view.runViews.filter(value => value.itemId === item.id)} snapshot={snapshot} call={call} open={props.open} tasks={tasks} settings={props.settings} approval={props.approval} location={location} changeLocation={next => { cancelPendingNavigation(); setLocation(next); }} changed={reload} guardNavigation={guard => { confirmNavigation.current = guard; }} renderContext={props.renderContext} renderVerification={props.renderVerification} renderWorkActions={props.renderWorkActions} initialRecord={navigationTarget?.record && !navigationTarget.projectTool ? { ...navigationTarget.record, requestId: navigationTarget.requestId } : undefined} initialEvidenceTab={navigationTarget?.evidence} navigationRequestId={navigationTarget?.requestId} onRecordHandled={recordHandled} openItem={async id => { const next = await refresh(); const target = next.items.find(value => value.id === id); if (!target) throw Error(t("工作目标已不可用，请刷新列表。")); await navigate({ projectId: target.projectId, itemId: target.id, tab: "brief" }); }}/>
            : overview}
        </div>
      </>}
    {view && projectEditor && <WindowsMissionProjectForm key={projectEditor === "new" ? "new" : projectEditor.id} project={projectEditor === "new" ? undefined : projectEditor} view={view} call={call} saved={async id => { await refresh(); if (projectEditor === "new") setLocation({ projectId: id, tab: "brief" }); }} close={() => setProjectEditor(undefined)}/>}
    {view && project && creating && <WindowsMissionCreateForm key={project.id} project={project} view={view} call={call} saved={async value => { await refresh(); setFilter("all"); setQuery(""); setLocation({ projectId: value.projectId, itemId: value.id, tab: "brief" }); }} close={() => setCreating(false)}/>}
    {project && playbooks && props.renderPlaybooks && <Dialog title={t("项目工具")} onClose={() => { if (waitingIntent.current?.projectTool) { const pending = waitingIntent.current; waitingIntent.current = undefined; setNavigating(false); props.onExternalLocationHandled?.(pending.requestId, "cancelled"); } setNavigationTarget(undefined); setPlaybooks(false); }}><div className="wmc-modal wmc-playbooks-slot">{props.renderPlaybooks({ project, item, items: projectItems, initialTab: navigationTarget?.projectTool, initialRecord: navigationTarget?.projectTool && navigationTarget.record ? { ...navigationTarget.record, requestId: navigationTarget.requestId } : undefined, navigationRequestId: navigationTarget?.projectTool ? navigationTarget.requestId : undefined, onRecordHandled: recordHandled, onChanged: reload, onCreateWork: () => { setPlaybooks(false); setCreating(true); }, onOpenItem: async id => { const next = await refresh(); const target = next.items.find(value => value.id === id); if (target) { setLocation({ projectId: target.projectId, itemId: target.id, tab: "brief" }); setPlaybooks(false); } } })}</div></Dialog>}
  </main>;
}
