import React, { useCallback, useEffect, useRef, useState } from "react";
import { Bell, CheckCircle2, ChevronRight, LayoutGrid, RefreshCw, Search, X } from "lucide-react";
import { WindowsMissionControl, type WindowsMissionControlProps, type MissionVerificationSlot, type MissionPlaybooksSlot } from "./WindowsMissionControl";
import { WindowsContextPanel } from "./WindowsContextPanel";
import { WindowsVerification } from "./WindowsVerification";
import { WindowsPlaybooks } from "./WindowsPlaybooks";
import { WindowsProjectSetup } from "./WindowsProjectSetup";
import { WindowsBlueprints } from "./WindowsBlueprints";
import { WindowsRoutines } from "./WindowsRoutines";
import { WindowsWorkActions } from "./WindowsWorkActions";
import { WindowsWorkEvidence } from "./WindowsWorkEvidence";
import { WindowsWorkBatches } from "./WindowsWorkBatches";
import { WindowsDeliveries } from "./WindowsDeliveries";
import { WindowsMilestones } from "./WindowsMilestones";
import { WindowsEvidenceSearch } from "./WindowsEvidenceSearch";
import { WindowsProjectBudgets } from "./WindowsProjectBudgets";
import { WindowsContinuityPanel } from "./WindowsContinuityPanel";
import { WindowsConsistency } from "./WindowsConsistency";
import { WindowsMigration } from "./WindowsMigration";
import { WindowsStorage } from "./WindowsStorage";
import { WindowsFeedback } from "./WindowsFeedback";
import type { WorkReworkIntent } from "../shared/windows-run-comparisons";
import { WindowsAttentionCenter } from "./WindowsAttentionCenter";
import { WindowsPortfolio } from "./WindowsPortfolio";
import type { MissionLocationIntent } from "./windows-mission-model";
import type { WindowsWorkLocation } from "../shared/windows-workviews";
import { windowsImplementedProjectTools, windowsProjectToolLabels, type WindowsProjectTool } from "../shared/windows-navigation";
import type { WindowsWorkspaceNavigationRequest, WindowsWorkspaceExitGuard } from "./useWindowsShellNavigation";
import { CopyButton } from "./CopyButton";
import { Dialog } from "./Dialog";
import { t, useI18n, errorText, formatDate } from "./i18n";
import type { VerificationView } from "../shared/windows-verification";
import "./windows-mission-workspace.css";

type Call = (name: string, args?: unknown) => Promise<any>;
export interface WindowsMissionWorkspaceProps extends WindowsMissionControlProps {
  navigationRequest?: WindowsWorkspaceNavigationRequest;
  onNavigationHandled?: (requestId: string, result: "opened" | "cancelled" | "failed") => void;
  registerNavigationGuard?: (guard?: WindowsWorkspaceExitGuard) => void;
  onOpenJob?: (id: string) => Promise<void>;
}
export function WindowsMissionWorkspace(props: WindowsMissionWorkspaceProps) {
  useI18n();
  const [reworkIntent, setReworkIntent] = useState<WorkReworkIntent>(), [restoreOpen, setRestoreOpen] = useState(false);
  const [screen, setScreen] = useState<"work" | "portfolio" | "attention" | "search">("work"), [intent, setIntent] = useState<MissionLocationIntent>(), [navigationNote, setNavigationNote] = useState("");
  const [screenRequest, setScreenRequest] = useState<WindowsWorkspaceNavigationRequest>();
  const navigation = useRef<{ id: string; resolve: () => void; reject: (error: Error) => void } | undefined>(undefined);
  const screenRef = useRef(screen), alive = useRef(true), incoming = useRef(""), onHandled = useRef(props.onNavigationHandled);
  const draftNavigation = useRef<((action: () => void) => Promise<void>) | undefined>(undefined); screenRef.current = screen; onHandled.current = props.onNavigationHandled;
  const guarded = useCallback(async (action: () => void): Promise<boolean> => {
    if (screenRef.current !== "work") { action(); return true; }
    if (!draftNavigation.current) throw Error(t("工作区尚未完成载入，请稍后再切换位置。"));
    let executed = false; await draftNavigation.current(() => { executed = true; action(); }); return executed;
  }, []);
  useEffect(() => { props.registerNavigationGuard?.(() => guarded(() => {})); return () => props.registerNavigationGuard?.(undefined); }, [props.registerNavigationGuard, guarded]);
  const openLocation = (value: Omit<MissionLocationIntent, "requestId">) => new Promise<void>((resolve, reject) => {
    navigation.current?.reject(Error(t("工作位置切换已被新的导航替代。")));
    const requestId = crypto.randomUUID(); navigation.current = { id: requestId, resolve, reject }; setIntent({ ...value, requestId }); setScreen("work");
  });
  useEffect(() => { alive.current = true; return () => { alive.current = false; navigation.current?.reject(Error(t("工作区已关闭，原位置记录仍保留。"))); }; }, []);
  useEffect(() => {
    const request = props.navigationRequest;
    if (!request || incoming.current === request.requestId) return; incoming.current = request.requestId;
    void (async () => {
      if (request.target.kind === "screen") {
        const target = request.target;
        if (!await guarded(() => { setIntent(undefined); setScreen(target.screen); setScreenRequest(request); })) onHandled.current?.(request.requestId, "cancelled");
        return;
      }
      const target = request.target;
      await openLocation(target.kind === "work" ? { projectId: target.projectId, itemId: target.itemId, runId: target.runId, tab: target.tab, record: target.reference }
        : target.kind === "projectTool" ? { projectId: target.projectId, projectTool: target.tab, tab: "brief", record: target.recordId ? { id: target.recordId, kind: target.recordKind } : undefined }
        : { projectId: target.projectId, itemId: target.itemId, runId: target.runId, tab: "review", evidence: target.tab });
      onHandled.current?.(request.requestId, "opened");
    })().catch(cause => { if (alive.current) { setNavigationNote(errorText(cause)); onHandled.current?.(request.requestId, "failed"); } });
  }, [props.navigationRequest?.requestId, guarded]);
  useEffect(() => {
    if (!screenRequest || screenRequest.target.kind !== "screen" || screenRequest.target.screen !== screen) return;
    const frame = requestAnimationFrame(() => { if (incoming.current === screenRequest.requestId) { onHandled.current?.(screenRequest.requestId, "opened"); setScreenRequest(undefined); } }); return () => cancelAnimationFrame(frame);
  }, [screenRequest, screen]);
  const openWork = (id: string, location: WindowsWorkLocation) => openLocation({ ...location, itemId: id });
  const openJob = async (id: string) => {
    if (props.onOpenJob) { await props.onOpenJob(id); return; }
    const job = props.snapshot.jobs.find(value => value.id === id); if (!job) throw Error(t("原执行会话已不存在，请重新选择会话。"));
    if (!await guarded(() => props.open(job))) throw Error(t("已保留当前工作位置。"));
  };
  const issue = navigationNote && <aside className="wm-navigation-note" role="alert"><span>{navigationNote}</span><button type="button" aria-label={t("关闭提示")} onClick={() => setNavigationNote("")}><X size={15}/></button></aside>;
  if (screen === "search") return <><WindowsEvidenceSearch call={props.call} onOpen={openLocation} back={() => setScreen("work")}/>{issue}</>;
  if (screen === "portfolio") return <><WindowsPortfolio platform={props.snapshot.platform} call={props.call} onOpenWork={openWork} onOpenProject={projectId => openLocation({ projectId, tab: "brief" })} onHistoryIssue={setNavigationNote} back={() => setScreen("work")}/>{issue}</>;
  if (screen === "attention") return <><WindowsAttentionCenter {...props} onOpenWork={openWork} back={() => setScreen("work")}/>{issue}</>;
  return <><WindowsMissionControl {...props} restoreProject={() => setRestoreOpen(true)} externalLocationIntent={intent}
    onExternalLocationHandled={(requestId, result) => { if (navigation.current?.id === requestId) { const pending = navigation.current; navigation.current = undefined; result === "opened" ? pending.resolve() : pending.reject(Error(t(result === "cancelled" ? "已保留当前工作位置。" : "目标位置已经变化，请检查工作区提示。"))); } }}
    workspaceActions={navigate => { draftNavigation.current = navigate; return <><button type="button" data-testid="mission-portfolio-open" title={t("项目组合")} aria-label={t("项目组合")} onClick={() => void navigate(() => setScreen("portfolio"))}><LayoutGrid size={16}/><span>{t("项目组合")}</span></button><button type="button" data-testid="mission-attention-open" title={t("需要我处理")} aria-label={t("需要我处理")} onClick={() => void navigate(() => setScreen("attention"))}><Bell size={16}/><span>{t("需要我处理")}</span></button><button type="button" data-testid="mission-search-open" title={t("证据检索")} aria-label={t("证据检索")} onClick={() => void navigate(() => setScreen("search"))}><Search size={16}/><span>{t("证据检索")}</span></button></>; }}
    renderContext={context => <WindowsContextPanel key={context.item.id} projectId={context.project.id} workId={context.item.id} call={props.call}
      jobs={props.snapshot.jobs.filter(job => context.item.runs.some(run => run.jobs.some(link => link.jobId === job.id)))} initialRecord={context.initialRecord} onRecordHandled={context.onRecordHandled}
      selectedPackIds={context.selectedPackIds} onSelection={context.onSelection}/>}
    renderVerification={context => <MissionVerification key={`${context.item.id}:${context.run?.id || "draft"}`} {...context} call={props.call}/>}
    renderWorkActions={context => <><WindowsWorkActions {...context} call={props.call} onOpenItem={id => openLocation({ projectId: context.project.id, itemId: id, tab: "brief" })} initialRework={reworkIntent?.workId === context.item.id ? reworkIntent : undefined} onInitialReworkHandled={() => setReworkIntent(undefined)} onOpenJob={id => void openJob(id).catch(cause => setNavigationNote(errorText(cause)))}/><WindowsWorkEvidence {...context} call={props.call} onRework={async intent => { await openLocation({ projectId: context.project.id, itemId: intent.workId, runId: intent.runId, tab: "review" }); setReworkIntent(intent); }} onNavigate={(runId, tab) => openLocation({ projectId: context.project.id, itemId: context.item.id, runId, tab })}/></>}
    renderPlaybooks={context => <MissionProjectTools {...context} call={props.call} settings={props.settings} jobs={props.snapshot.jobs} openLocation={openLocation} openWork={openWork} onOpenItem={id => openLocation({ projectId: context.project.id, itemId: id, tab: "brief" })} onReviewRework={async draft => { await openLocation({ projectId: context.project.id, itemId: draft.workId, runId: draft.runId, tab: "review" }); setReworkIntent(draft); }} onRework={async draft => { await openLocation({ projectId: draft.projectId, itemId: draft.workId, runId: draft.runId, tab: "review" }); const source = await props.call("windows.workbench.item.read", { id: draft.workId }); const run = source.item.runs.find((run: { id: string }) => run.id === draft.runId); if (run) setReworkIntent({ requestId: crypto.randomUUID(), workId: draft.workId, runId: draft.runId, stepIds: run.frozen.item.steps.map((step: { id: string }) => step.id), reason: draft.prompt, deliveryReview: { deliveryId: draft.deliveryId, manifestSha256: draft.manifestSha256 } }); }} onOpenJob={id => void openJob(id).catch(cause => setNavigationNote(errorText(cause)))}/>}
  />{restoreOpen && <Dialog title={t("从离线备份恢复")} onClose={() => setRestoreOpen(false)}><div className="wm-project-restore"><WindowsMigration call={props.call} initialTab="restore" onOpenProject={async id => { await openLocation({ projectId: id, tab: "brief" }); setRestoreOpen(false); }}/></div></Dialog>}{issue}</>;
}

const toolGroups: { label: string; tools: WindowsProjectTool[] }[] = [
  { label: "规划与复用", tools: ["readiness", "blueprints", "playbooks", "routines"] },
  { label: "推进与交付", tools: ["execution", "deliveries", "milestones", "reviews"] },
  { label: "知识与协作", tools: ["knowledge", "handoffs", "decisions"] },
  { label: "保管与恢复", tools: ["migration", "retention", "health"] },
];
export function MissionProjectTools(props: MissionPlaybooksSlot & { call: Call; settings: (section: string) => void; jobs: WindowsMissionControlProps["snapshot"]["jobs"]; onOpenJob: (id: string) => void; openLocation: (location: Omit<MissionLocationIntent, "requestId">) => Promise<void>; openWork: (id: string, location: WindowsWorkLocation) => Promise<void>; onRework: (draft: import("../shared/windows-deliveries").WindowsDeliveryRework) => Promise<void>; onReviewRework: (intent: WorkReworkIntent) => Promise<void> }) {
  useI18n(); const [tab, setTab] = useState<WindowsProjectTool>(props.initialTab && windowsImplementedProjectTools.includes(props.initialTab) ? props.initialTab : "readiness"), [error, setError] = useState("");
  const delivered = useRef(""), initialized = useRef(""), callback = useRef(props.onRecordHandled); callback.current = props.onRecordHandled;
  useEffect(() => {
    if (!props.navigationRequestId || initialized.current === props.navigationRequestId) return; initialized.current = props.navigationRequestId;
    if (!props.initialTab || !windowsImplementedProjectTools.includes(props.initialTab)) { setError(t("当前版本尚未连接这个项目工具，请选择可用入口。")); delivered.current = props.navigationRequestId; callback.current?.(props.navigationRequestId, "failed"); return; }
    setTab(props.initialTab); setError("");
  }, [props.navigationRequestId, props.initialTab]);
  useEffect(() => {
    const requestId = props.navigationRequestId;
    if (!requestId || delivered.current === requestId || props.initialRecord || tab !== props.initialTab || !windowsImplementedProjectTools.includes(tab)) return;
    const frame = requestAnimationFrame(() => { delivered.current = requestId; callback.current?.(requestId, "opened"); }); return () => cancelAnimationFrame(frame);
  }, [props.navigationRequestId, props.initialTab, props.initialRecord, tab]);
  const recordHandled: NonNullable<MissionPlaybooksSlot["onRecordHandled"]> = (id, result) => { delivered.current = id; callback.current?.(id, result); };
  const chooseTab = (next: WindowsProjectTool) => { if (props.navigationRequestId && delivered.current !== props.navigationRequestId) { delivered.current = props.navigationRequestId; callback.current?.(props.navigationRequestId, "failed"); } setTab(next); setError(""); };
  const record = tab === props.initialTab ? props.initialRecord : undefined;
  return <section className="wm-project-tools" data-testid="mission-project-tools"><aside className="wm-project-tool-menu"><header><p>{props.project.name}</p><h2>{t("项目工具")}</h2></header><nav aria-label={t("项目工具视图")}>{toolGroups.map(group => <div key={group.label}><h3>{t(group.label)}</h3>{group.tools.filter(tool => windowsImplementedProjectTools.includes(tool)).map(tool => <button key={tool} type="button" aria-pressed={tab === tool} data-project-tool-nav={tool} onClick={() => chooseTab(tool)}><span>{t(windowsProjectToolLabels[tool])}</span><ChevronRight size={14}/></button>)}</div>)}</nav><footer><WindowsWorkActions project={props.project} items={props.items} jobs={props.jobs} call={props.call} onChanged={props.onChanged} onOpenItem={props.onOpenItem} onOpenJob={props.onOpenJob}/></footer></aside>
    <div className="wm-project-tool-content" data-testid="mission-project-tool-content" data-project-tool={tab}>{error && <p className="wmc-alert" role="alert">{error}</p>}
    {tab === "handoffs" || tab === "decisions" ? <WindowsContinuityPanel {...props} mode={tab} initialRecord={record} onRecordHandled={recordHandled} onOpenWork={props.openWork}/>
      : tab === "knowledge" ? <WindowsContextPanel projectId={props.project.id} call={props.call} jobs={props.jobs.filter(job => job.cwd === props.project.cwd)} initialRecord={record} onRecordHandled={recordHandled}/>
      : tab === "health" ? <WindowsConsistency project={props.project} call={props.call} onOpen={props.openLocation}/>
      : tab === "migration" ? <WindowsMigration project={props.project} call={props.call} onChanged={props.onChanged} onOpenProject={id => props.openLocation({ projectId: id, tab: "brief" })}/>
      : tab === "retention" ? <WindowsStorage call={props.call} onChanged={props.onChanged}/>
      : tab === "reviews" ? <WindowsFeedback project={props.project} call={props.call} onChanged={props.onChanged} onOpenItem={(id, runId) => props.openLocation({ projectId: props.project.id, itemId: id, runId, tab: "review" })} onRework={props.onReviewRework}/>
      : tab === "execution" ? <section className="wm-execution-tools"><h3>{t("按明确边界安排项目执行")}</h3><p>{t("查看跨目标容量与记录的用量，或预览一批目标的固定准备和启动。")}</p><WindowsProjectBudgets {...props}/><WindowsWorkBatches {...props}/></section>
      : tab === "playbooks" ? <WindowsPlaybooks {...props}/>
      : tab === "routines" ? <WindowsRoutines key={props.project.id} {...props}/>
      : tab === "deliveries" ? <WindowsDeliveries {...props}/>
      : tab === "milestones" ? <WindowsMilestones {...props}/>
      : <><div className="wm-project-blueprints"><WindowsBlueprints project={props.project} call={props.call} onChanged={props.onChanged} onOpenItem={props.onOpenItem}/></div><WindowsProjectSetup key={props.project.id} project={props.project} items={props.items} call={props.call} settings={props.settings} createWork={props.onCreateWork} openWork={id => { void props.onOpenItem(id).catch(cause => setError(errorText(cause))); }}/></>}</div></section>;
}

function MissionVerification(props: MissionVerificationSlot & { call: Call }) {
  useI18n(); const { item, project, run, call, onChanged, onEvidence, selectedEvidence = [] } = props;
  const [view, setView] = useState<VerificationView>(), [error, setError] = useState(""), [busy, setBusy] = useState(false), [repair, setRepair] = useState("");
  const mounted = useRef(true), ticket = useRef(0), callRef = useRef(call); callRef.current = call;
  const load = async () => { const generation = ++ticket.current; const result = await callRef.current("windows.verification.read", { workId: item.id, ...(run ? { runId: run.id } : {}) }); if (mounted.current && generation === ticket.current) setView(result); };
  useEffect(() => { mounted.current = true; void load().catch(error => { if (mounted.current) setError(errorText(error)); }); return () => { mounted.current = false; ticket.current++; }; }, [item.id, run?.id]);
  const select = async (id: string, sha256: string) => {
    if (!onEvidence || busy) return;
    if (selectedEvidence.some(e => e.id === id)) { onEvidence(selectedEvidence.filter(e => e.id !== id)); return; }
    setBusy(true); setError("");
    try {
      const comparison = await callRef.current("windows.verification.compare", { id });
      if (comparison.status !== "current" || comparison.associationCurrent !== true) throw Error(t("验收来源已经变化或尚未跟踪，请重新运行后再选择。"));
      onEvidence([...selectedEvidence, { id, sha256 }]);
    } catch (error) { setError(errorText(error)); } finally { if (mounted.current) setBusy(false); }
  };
  const candidates = view?.runs.filter(record => record.status === "passed" && record.outputComplete && record.integrity === "valid" && record.source.files.length && record.sourceAfter?.status === "current" && record.evidenceSha256) || [];
  return <div className="wm-verification-bridge">
    <WindowsVerification call={call} cwd={run?.frozen.project.cwd ?? project.cwd} workId={item.id} runId={run?.id} sourceFingerprint={run?.fingerprint}
      onRepair={setRepair} onChanged={async () => { await load(); await onChanged(); }}/>
    {run && onEvidence && <section className="wm-verification-binding"><header><div><h3><CheckCircle2 size={17}/>{t("本次接受使用的程序证据")}</h3><p>{t("选择后会再次读取源文件，并在保存审阅决定时重新核对证据。")}</p></div><button type="button" disabled={busy} onClick={() => void load().catch(error => setError(errorText(error)))}><RefreshCw size={15}/>{t("刷新证据")}</button></header>{error && <p className="wmc-alert" role="alert">{error}</p>}{!candidates.length && <p className="wmc-caption">{t("尚无可绑定的通过记录。请选择源文件完成一次实际程序验收。")}</p>}{candidates.map(record => <label key={record.id}><input type="checkbox" disabled={busy} checked={selectedEvidence.some(entry => entry.id === record.id)} onChange={() => void select(record.id, record.evidenceSha256!)}/><span><strong>{record.recipe.name}</strong><small>{formatDate(record.finishedAt || record.createdAt)} · {record.source.files.length} {t("个源文件")}</small><code>{record.evidenceSha256}</code></span></label>)}{selectedEvidence.some(selected => !candidates.some(record => record.id === selected.id)) && <p className="wmc-alert">{t("部分已选记录当前不再满足绑定条件，接受前需要重新检查。")}</p>}</section>}
    {repair && <Dialog title={t("根据实际证据准备返工")} onClose={() => setRepair("")}><div className="wmc-modal"><h2>{t("根据实际证据准备返工")}</h2><p>{t("下面包含失败程序、实际退出码与日志。将它加入下一版工作计划，再准备新的执行。")}</p><textarea rows={14} readOnly value={repair} aria-label={t("真实验收修复提示")}/><footer><CopyButton text={repair} label={t("复制修复要求")}/><button type="button" onClick={() => setRepair("")}>{t("返回目标审阅")}</button></footer></div></Dialog>}
  </div>;
}
