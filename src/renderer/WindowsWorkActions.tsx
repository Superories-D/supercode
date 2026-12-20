import React, { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, CheckCircle2, FileInput, FolderCheck, GitBranch, History, LoaderCircle, RefreshCw, RotateCcw } from "lucide-react";
import type { Job } from "../shared/types";
import type { WindowsProjectProfile, WindowsRunView, WindowsWorkItem, WindowsWorkItemVersion } from "../shared/windows-workbench";
import { externalReviewReferenceSchema, comparisonReviewReferenceSchema, deliveryReviewReferenceSchema, type ProjectClosePreview, type ProjectHandoff, type WorkActionPreview, type WorkActionsView, type ExternalReviewReference, type ComparisonReviewReference, type DeliveryReviewReference } from "../shared/windows-work-actions";
import type { VerificationView } from "../shared/windows-verification";
import { projectKey } from "../shared/dispatch";
import { Dialog } from "./Dialog";
import { CopyButton } from "./CopyButton";
import { errorText, formatDate, t, useI18n } from "./i18n";
import "./windows-work-actions.css";

export interface WindowsWorkActionsProps {
  item?: WindowsWorkItem; project: WindowsProjectProfile; items?: WindowsWorkItem[]; jobs: Job[]; runViews?: WindowsRunView[]; dirty?: boolean;
  call: (name: string, args?: unknown) => Promise<any>;
  onChanged: () => Promise<void>;
  onOpenItem: (id: string) => Promise<void>;
  onOpenJob?: (id: string) => void | Promise<void>;
  initialRework?: { requestId: string; workId: string; runId: string; stepIds: string[]; reason: string; externalReview?: ExternalReviewReference; comparisonReview?: ComparisonReviewReference; deliveryReview?: DeliveryReviewReference };
  onInitialReworkHandled?: (requestId: string) => void;
}
type Mode = "adopt" | "rework" | "restore" | "handoff" | "history";
const labels: Record<Mode, string> = { adopt: "承接已有会话", rework: "准备返工计划", restore: "恢复历史计划", handoff: "项目交接与结项", history: "承接与交接记录" };
const states: Record<string, string> = { completed: "本轮完成", paused: "已暂停", queued: "排队中", waiting: "等待中", needs_attention: "需要处理", cancelled: "已取消", running: "正在执行", preparing: "正在准备", pausing: "正在停止", rotating: "正在切换账户", watching: "正在监控" };
type Pending = { command: string; args: any; requestId?: string };
type ReworkReview = Pick<NonNullable<WindowsWorkActionsProps["initialRework"]>, "externalReview" | "comparisonReview" | "deliveryReview">;

/** A small entry in the goal heading opens the complete, reviewable workflow. */
export function WindowsWorkActions(props: WindowsWorkActionsProps) {
  useI18n();
  const [open, setOpen] = useState(false), [mode, setMode] = useState<Mode>(props.item ? "restore" : "adopt");
  const [view, setView] = useState<WorkActionsView>(), [versions, setVersions] = useState<WindowsWorkItemVersion[]>([]), [verification, setVerification] = useState<VerificationView>();
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [search, setSearch] = useState(""), [allProjects, setAllProjects] = useState(false), [selectedJobs, setSelectedJobs] = useState<string[]>([]), [jobLimit, setJobLimit] = useState(60);
  const [title, setTitle] = useState(""), [purpose, setPurpose] = useState(""), [includeOriginal, setIncludeOriginal] = useState(true);
  const [runId, setRunId] = useState(props.item?.runs.at(-1)?.id ?? ""), [steps, setSteps] = useState<string[]>([]), [reason, setReason] = useState(""), [verificationId, setVerificationId] = useState("");
  const [reviewSource, setReviewSource] = useState<ReworkReview>({});
  const [versionId, setVersionId] = useState(""), [preview, setPreview] = useState<WorkActionPreview>(), [diffLimit, setDiffLimit] = useState(60);
  const [closing, setClosing] = useState<ProjectClosePreview>(), [handoff, setHandoff] = useState<ProjectHandoff>(), [handoffNote, setHandoffNote] = useState(""), [conditions, setConditions] = useState<Record<string, string>>({}), [blockerLimit, setBlockerLimit] = useState(40);
  const [pending, setPending] = useState<Pending>();
  const [bridgeIssue, setBridgeIssue] = useState("");
  const handledRework = useRef(new Set<string>());
  const lock = useRef(false), generation = useRef(0), live = useRef(props), pendingRef = useRef<Pending | undefined>(undefined);
  live.current = props;
  const remember = (value?: Pending) => { pendingRef.current = value; setPending(value); };
  const closed = view?.projectStates.find(state => state.projectId === props.project.id)?.state === "closed";
  const disabled = busy || !!props.dirty || !!pending || !!bridgeIssue;
  const run = props.item?.runs.find(run => run.id === runId);
  const failedVerification = verification?.runs.filter(record => record.association?.runId === runId && ["failed", "timedOut"].includes(record.status) && record.integrity === "valid" && record.evidenceSha256) ?? [];
  const jobs = useMemo(() => {
    const query = search.trim().toLowerCase(), cwd = projectKey(props.project.cwd, "win32");
    return props.jobs.filter(job => (allProjects || projectKey(job.projectCwd || job.cwd, "win32") === cwd) && (!query || `${job.title}\n${job.cwd}`.toLowerCase().includes(query))).sort((a, b) => b.updatedAt - a.updatedAt);
  }, [props.jobs, props.project.cwd, allProjects, search]);
  const perform = async (action: () => Promise<void>) => {
    if (lock.current) return; lock.current = true; setBusy(true); setError("");
    try { await action(); } catch (cause) { setError(t(errorText(cause))); }
    finally { lock.current = false; setBusy(false); }
  };
  const load = async () => {
    const request = ++generation.current;
    const results = await Promise.allSettled([
      live.current.call("windows.workActions.read"),
      live.current.item ? live.current.call("windows.workbench.item.history", { id: live.current.item.id }) : Promise.resolve([]),
      live.current.item ? live.current.call("windows.verification.read", { workId: live.current.item.id }) : Promise.resolve(undefined),
    ]);
    if (request !== generation.current) return;
    if (results[0].status === "rejected") throw results[0].reason;
    setView(results[0].value as WorkActionsView);
    if (results[1].status === "fulfilled") { const rows = results[1].value as WindowsWorkItemVersion[]; setVersions(rows); setVersionId(current => rows.some(row => row.id === current) ? current : rows.at(-2)?.id ?? rows.at(-1)?.id ?? ""); }
    else setError(t(errorText(results[1].reason)));
    if (results[2].status === "fulfilled") setVerification(results[2].value as VerificationView | undefined);
    else setError(t(errorText(results[2].reason)));
  };
  useEffect(() => {
    if (!open) return; void perform(load);
    return () => { generation.current++; };
  }, [open, props.project.id, props.item?.id]);
  useEffect(() => {
    const initial = props.initialRework;
    if (!initial || handledRework.current.has(initial.requestId)) return;
    setOpen(true);
    if (pendingRef.current) { setBridgeIssue(t("请先核对当前未确认的工作动作，再打开返工入口。")); return; }
    if (busy || lock.current) return;
    try {
      const source = validateInitialRework(props.item, initial);
      setMode("rework"); setPreview(undefined); setClosing(undefined); setRunId(source.runId); setSteps([...source.stepIds]); setReason(source.reason); setVerificationId(""); setReviewSource({ externalReview: source.externalReview, comparisonReview: source.comparisonReview, deliveryReview: source.deliveryReview }); setBridgeIssue("");
      handledRework.current.add(initial.requestId);
      props.onInitialReworkHandled?.(initial.requestId);
    } catch (cause) { setBridgeIssue(t(errorText(cause))); }
    // A review can propose scope, but never preview, save or start work.
  }, [props.initialRework?.requestId, props.item?.id, props.item?.revision, busy, pending?.requestId]);
  const changeMode = (next: Mode) => { if (pendingRef.current) return; if (mode !== next) setReviewSource({}); setMode(next); setPreview(undefined); setClosing(undefined); setHandoff(undefined); setError(""); setNotice(""); };
  const inspectCurrent = async () => {
    const current = await props.call("windows.workActions.read") as WorkActionsView; setView(current);
    const request = pendingRef.current?.requestId;
    if (!request) { remember(); await props.onChanged(); return; }
    const intent = current.intents.find(intent => intent.id === request), record = current.handoffs.find(handoff => handoff.requestId === request);
    if (record || intent?.state === "applied") { remember(); setPreview(undefined); setClosing(undefined); setMode("history"); setNotice(t("已核对保存结果，使用原记录继续。")); }
    else if (intent?.state === "pending") {
      // The durable intent owns the original request from this point. Moving
      // to its recovery controls must not leave the dialog locked by a second
      // in-memory pending flag (which otherwise prevented explicit discard).
      remember(); setPreview(undefined); setClosing(undefined); setMode("history");
      setNotice(t("这项操作已保存但结果尚未确认，请重试同一请求或在记录中核实取消。"));
    }
    else { remember(); setNotice(t("当前没有已接受的提交，可以重新预览后确认。")); }
    await props.onChanged();
  };
  const submitPreview = async () => {
    if (!preview || props.dirty) return;
    const request = pendingRef.current ?? { command: "windows.workActions.apply", args: { previewId: preview.id, requestId: crypto.randomUUID(), expectedRevision: preview.actionRevision } };
    request.requestId = request.args.requestId; remember(request);
    const result = await props.call(request.command, request.args) as { view: WorkActionsView; item: WindowsWorkItem };
    remember(); setView(result.view); setPreview(undefined); setMode("history"); setNotice(t("计划已保存。请在目标执行页核对并准备新一轮工作。"));
    await props.onChanged(); await props.onOpenItem(result.item.id);
  };
  const closeProject = async () => {
    if (!closing || props.dirty) return;
    const request = pendingRef.current ?? { command: "windows.workActions.project.close", args: { previewId: closing.id, requestId: crypto.randomUUID(), expectedRevision: closing.actionRevision, note: handoffNote, conditions: closing.blockers.filter(blocker => blocker.severity === "conditional").map(blocker => ({ blockerId: blocker.id, note: conditions[blocker.id] ?? "" })) } };
    request.requestId = request.args.requestId; remember(request);
    const result = await props.call(request.command, request.args) as { view: WorkActionsView; handoff: ProjectHandoff };
    remember(); setView(result.view); setHandoff(result.handoff); setClosing(undefined); setNotice(t("交接记录已保存，项目已结项。")); await props.onChanged();
  };
  const reopen = async () => {
    if (!view || props.dirty) return;
    const request = pendingRef.current ?? { command: "windows.workActions.project.reopen", args: { projectId: props.project.id, requestId: crypto.randomUUID(), expectedRevision: view.revision, note: handoffNote } };
    request.requestId = request.args.requestId; remember(request);
    const result = await props.call(request.command, request.args) as { view: WorkActionsView; handoff: ProjectHandoff };
    remember(); setView(result.view); setHandoff(result.handoff); setNotice(t("项目已重新打开，可以准备新的工作目标。")); await props.onChanged();
  };
  const toggle = (values: string[], value: string) => values.includes(value) ? values.filter(item => item !== value) : [...values, value];
  return <>
    <button type="button" className="wwa-entry" data-testid="work-actions-open" title={t("工作承接与项目交接")} aria-label={t("工作承接与项目交接")} onClick={() => setOpen(true)}><History size={16}/><span>{t(props.item ? "返工与历史" : "承接与结项")}</span></button>
    {open && <Dialog title={t("工作承接与项目交接")} busy={busy} onClose={() => setOpen(false)}><div className="wwa-dialog" data-testid="work-actions-dialog">
      <header className="wwa-heading"><div><p className="wwa-eyebrow">{props.project.name}</p><h2>{t("把已有工作带到下一步")}</h2><p>{t("核对来源、计划变化和交接责任，让每一次继续都有可追溯的结果。")}</p></div><span className={`wwa-status ${closed ? "closed" : "open"}`}>{t(closed ? "项目已结项" : "项目开放中")}</span></header>
      <nav className="wwa-tabs" aria-label={t("工作动作类别")}>{(["adopt", ...(props.item ? ["rework", "restore"] : []), "handoff", "history"] as Mode[]).map(value => <button key={value} type="button" disabled={busy || !!pending} aria-current={mode === value ? "page" : undefined} onClick={() => changeMode(value)}>{t(labels[value])}</button>)}</nav>
      {props.dirty && <p className="wwa-alert">{t("请先保存当前目标草稿，再执行承接、返工、恢复或结项操作。")}</p>}
      {view?.issue && <p className="wwa-alert">{t(view.issue)}</p>}
      {bridgeIssue && <aside className="wwa-alert error" role="alert"><p>{bridgeIssue}</p><button type="button" disabled={busy} onClick={() => void perform(props.onChanged)}>{t("刷新目标并核对返工来源")}</button></aside>}
      {error && <p className="wwa-alert error" role="alert">{error}</p>}{notice && <p className="wwa-notice" role="status"><CheckCircle2 size={16}/>{notice}</p>}
      {pending && <aside className="wwa-pending"><strong>{t("正在等待这一次提交的确认")}</strong><p>{t("保留原请求重试，或读取实际保存结果后再决定下一步。")}</p><button type="button" disabled={busy} onClick={() => void perform(inspectCurrent)}><RefreshCw size={14}/>{t("核对当前保存结果")}</button></aside>}
      {!view && <div className="wwa-empty"><LoaderCircle size={22}/><p>{t("正在读取工作动作记录")}</p>{!busy && <button type="button" onClick={() => void perform(load)}>{t("重新读取")}</button>}</div>}
      {view && !preview && mode === "adopt" && <form onSubmit={event => { event.preventDefault(); void perform(async () => { setDiffLimit(60); setPreview(await props.call("windows.workActions.adopt.preview", { projectId: props.project.id, jobIds: selectedJobs, title, purpose, includeOriginal })); }); }}>
        <div className="wwa-section-title"><FileInput size={19}/><div><h3>{t("选择要承接的历史会话")}</h3><p>{t("历史完成状态会保留为来源信息。新目标从待准备的计划开始，由你重新核对成果。")}</p></div></div>
        <fieldset disabled={disabled || closed}>
          <label>{t("新工作目标名称")}<input required maxLength={160} value={title} onChange={event => setTitle(event.target.value)}/></label>
          <label>{t("这次具体要继续什么")}<textarea required maxLength={12000} rows={4} value={purpose} onChange={event => setPurpose(event.target.value)} placeholder={t("说明已有结果、仍需完成的变化，以及本次交付目标。")}/></label>
          <div className="wwa-filter"><input aria-label={t("搜索来源任务")} placeholder={t("按任务名称或目录搜索")} value={search} onChange={event => { setSearch(event.target.value); setJobLimit(60); }}/><label className="wwa-check"><input type="checkbox" checked={allProjects} onChange={event => setAllProjects(event.target.checked)}/>{t("包含其他目录的来源")}</label></div>
          <div className="wwa-source-list" aria-label={t("来源会话列表")}>{jobs.slice(0, jobLimit).map(job => <label className="wwa-source" key={job.id}><input type="checkbox" checked={selectedJobs.includes(job.id)} disabled={!selectedJobs.includes(job.id) && selectedJobs.length >= 12} onChange={() => setSelectedJobs(toggle(selectedJobs, job.id))}/><span><strong>{job.title}</strong><small>{job.cwd}</small></span><span className="wwa-tag">{t(states[job.state] || job.state)}</span></label>)}{!jobs.length && <p className="wwa-muted">{t("没有匹配的来源会话。可以调整搜索或包含其他目录。")}</p>}</div>
          {jobs.length > jobLimit && <button type="button" onClick={() => setJobLimit(value => value + 60)}>{t("继续显示来源会话")} · {jobs.length - jobLimit}</button>}
          <p className="wwa-muted">{t("已选择 {count} 个来源，最多 12 个。", { count: selectedJobs.length })}</p>
          <label className="wwa-check"><input type="checkbox" checked={includeOriginal} onChange={event => setIncludeOriginal(event.target.checked)}/>{t("在预览中包含原始任务说明")}</label>
        </fieldset><footer><button type="submit" className="wwa-primary" data-testid="work-adopt-preview" disabled={disabled || closed || !selectedJobs.length || !title.trim() || !purpose.trim()}>{t("预览新的承接目标")}<ArrowRight size={15}/></button></footer>
      </form>}
      {view && !preview && mode === "rework" && props.item && <form onSubmit={event => { event.preventDefault(); void perform(async () => { const evidence = failedVerification.find(record => record.id === verificationId); setDiffLimit(60); setPreview(await props.call("windows.workActions.rework.preview", { workId: props.item!.id, runId, stepIds: steps, reason, ...reviewSource, ...(evidence?.evidenceSha256 ? { verification: { id: evidence.id, sha256: evidence.evidenceSha256 } } : {}) })); }); }}>
        <div className="wwa-section-title"><GitBranch size={19}/><div><h3>{t("基于已观察的问题准备下一轮")}</h3><p>{t("选择直接受影响的阶段。预览会纳入它们的全部下游，并列出保留的历史结果。")}</p></div></div>
        {!props.item.runs.length ? <p className="wwa-empty">{t("先准备并执行一次目标，再根据失败或审阅结果创建返工计划。")}</p> : <fieldset disabled={disabled || closed}>
          <label>{t("返工来源运行")}<select value={runId} onChange={event => { setRunId(event.target.value); setSteps([]); setVerificationId(""); setReviewSource({}); }}><option value="">{t("选择一次运行")}</option>{props.item.runs.map((run, index) => <option key={run.id} value={run.id}>{t("运行 {number}", { number: index + 1 })} · {formatDate(run.createdAt)}</option>)}</select></label>
          {(reviewSource.externalReview || reviewSource.comparisonReview || reviewSource.deliveryReview) && <aside className="wwa-notice" data-testid="work-rework-review-source"><div><strong>{t(reviewSource.externalReview ? "已绑定外部反馈裁决" : reviewSource.comparisonReview ? "已绑定运行比较结论" : "已绑定封存交付来源")}</strong><p>{t("预览与保存时会重新核对原记录。更换来源运行或验证记录会解除这项关联。")}</p><code>{reviewSource.externalReview?.responseId ?? reviewSource.comparisonReview?.conclusionId ?? reviewSource.deliveryReview?.deliveryId}</code></div></aside>}
          <div className="wwa-source-list">{run?.frozen.item.steps.map(step => <label key={step.id} className="wwa-source"><input type="checkbox" checked={steps.includes(step.id)} onChange={() => setSteps(toggle(steps, step.id))}/><span><strong>{step.title}</strong><small>{t("前置阶段")}: {step.dependsOn.map(id => run.frozen.item.steps.find(parent => parent.id === id)?.title).join(" · ") || t("无")}</small></span></label>)}</div>
          <label>{t("需要修正的问题和期望结果")}<textarea required rows={4} maxLength={12000} value={reason} onChange={event => setReason(event.target.value)}/></label>
          <label>{t("关联真实验证的修复提示")}<select value={verificationId} onChange={event => { setVerificationId(event.target.value); setReviewSource({}); }}><option value="">{t("使用失败阶段或已有审阅决定")}</option>{failedVerification.map(record => <option key={record.id} value={record.id}>{record.recipe.name} · {formatDate(record.createdAt)}</option>)}</select></label>
          {!failedVerification.length && <p className="wwa-muted">{t("本次运行没有可关联的完整失败验证记录。")}</p>}
        </fieldset>}<footer><button className="wwa-primary" type="submit" data-testid="work-rework-preview" disabled={disabled || closed || !run || !steps.length || !reason.trim()}>{t("预览保留与返工范围")}<ArrowRight size={15}/></button></footer>
      </form>}
      {view && !preview && mode === "restore" && props.item && <form onSubmit={event => { event.preventDefault(); void perform(async () => { setDiffLimit(60); setPreview(await props.call("windows.workActions.restore.preview", { workId: props.item!.id, versionId })); }); }}>
        <div className="wwa-section-title"><RotateCcw size={19}/><div><h3>{t("恢复一份经过选择的历史计划")}</h3><p>{t("先逐项查看字段、依赖和验收条件的差异，再把所选方案保存为新的目标修订。")}</p></div></div>
        <fieldset disabled={disabled || closed}><label>{t("选择历史修订")}<select value={versionId} onChange={event => setVersionId(event.target.value)}><option value="">{t("请选择")}</option>{versions.slice().reverse().map(version => <option key={version.id} value={version.id}>{t("修订 {revision}", { revision: version.revision })} · {formatDate(version.at)} · {version.content.title}</option>)}</select></label>
          {versions.find(version => version.id === versionId) && <section className="wwa-summary"><h4>{versions.find(version => version.id === versionId)!.content.title}</h4><p>{versions.find(version => version.id === versionId)!.content.brief}</p><span>{t("{count} 个阶段", { count: versions.find(version => version.id === versionId)!.content.steps.length })}</span></section>}
        </fieldset><footer><button type="submit" className="wwa-primary" data-testid="work-restore-preview" disabled={disabled || closed || !versionId}>{t("查看精确恢复差异")}<ArrowRight size={15}/></button></footer>
      </form>}
      {preview && <section className="wwa-preview" data-testid="work-action-preview"><div className="wwa-section-title"><History size={19}/><div><h3>{preview.proposed.title}</h3><p>{t("确认前请核对全部来源、计划变化和权限。")}</p></div></div>
        <dl className="wwa-facts"><dt>{t("目标项目")}</dt><dd>{props.project.name}</dd><dt>{t("来源说明")}</dt><dd>{preview.source.purpose}</dd><dt>{t("保存结果")}</dt><dd>{t(preview.kind === "adopt" ? "创建独立的工作目标草稿" : "为当前目标增加一个新修订")}</dd></dl>
        {!!preview.source.jobs.length && <div className="wwa-source-list">{preview.source.jobs.map(source => <div className="wwa-source" key={source.id}><span><strong>{source.title}</strong><small>{source.cwd}</small><code>{source.id}</code></span><span className="wwa-tag">{t(states[source.state] || source.state)}</span></div>)}</div>}
        {preview.kind === "rework" && <div className="wwa-split"><section><h4>{t("本轮重新执行的阶段")}</h4>{preview.proposed.steps.map(step => <p key={step.id}>{step.title}</p>)}</section><section><h4>{t("保留为历史来源的阶段")}</h4>{preview.source.retainedSteps.length ? preview.source.retainedSteps.map(id => <p key={id}>{run?.frozen.item.steps.find(step => step.id === id)?.title ?? id}</p>) : <p>{t("无")}</p>}<small>{t("保留结果仍需在本轮验收中重新确认适用性。")}</small></section></div>}
        <h4>{t("精确变化，共 {count} 项", { count: preview.changes.length })}</h4><div className="wwa-diffs">{preview.changes.slice(0, diffLimit).map((change, index) => <details key={`${change.path}-${index}`}><summary><code>{change.path}</code><span className="wwa-tag">{t(change.kind === "added" ? "新增" : change.kind === "removed" ? "移除" : "修改")}</span></summary><div className="wwa-split"><section><strong>{t("当前内容")}</strong><pre>{change.before || t("未设置")}</pre></section><section><strong>{t("确认后内容")}</strong><pre>{change.after || t("未设置")}</pre></section></div></details>)}</div>
        {preview.changes.length > diffLimit && <button type="button" onClick={() => setDiffLimit(value => value + 60)}>{t("继续显示差异")} · {preview.changes.length - diffLimit}</button>}
        <details className="wwa-full-plan"><summary>{t("展开全部新阶段与实际说明")}</summary>{preview.proposed.steps.map((step, index) => <section key={step.id}><h4>{index + 1}. {step.title} <span className="wwa-tag">{t(step.access === "readOnly" ? "只读工作区" : "可修改工作区")}</span></h4><pre>{step.prompt}</pre><p>{t("前置阶段")}: {step.dependsOn.map(id => preview.proposed.steps.find(step => step.id === id)?.title ?? id).join(" · ") || t("无")}</p>{step.criteria.map(criterion => <p key={criterion.id}>{criterion.text}</p>)}</section>)}<h4>{t("目标验收条件")}</h4>{preview.proposed.criteria.map(criterion => <p key={criterion.id}>{criterion.text}</p>)}</details>
        {!!preview.blockers.length && <p className="wwa-alert">{t("来源任务仍在活动或恢复，请先处理后重新预览。")}</p>}
        <footer><button type="button" disabled={busy || !!pending} onClick={() => setPreview(undefined)}>{t("返回修改选择")}</button><button className="wwa-primary" type="button" data-testid="work-action-apply" disabled={busy || props.dirty || closed || !!preview.blockers.length || !preview.changes.length} onClick={() => void perform(submitPreview)}>{busy && <LoaderCircle size={14}/>}<span>{t(pending ? "重试同一次计划保存" : "确认保存这份计划")}</span></button></footer>
      </section>}
      {view && mode === "handoff" && <section><div className="wwa-section-title"><FolderCheck size={20}/><div><h3>{t(closed ? "重新打开已交接的项目" : "先核对项目的真实完成状态")}</h3><p>{t("结项管理工作目标。项目目录仍可从原会话访问，未决工作与例外会记录在交接单中。")}</p></div></div>
        {closed ? <form onSubmit={event => { event.preventDefault(); void perform(reopen); }}><label>{t("重新打开的原因")}<textarea required maxLength={12000} rows={3} value={handoffNote} disabled={disabled} onChange={event => setHandoffNote(event.target.value)}/></label><button type="submit" className="wwa-primary" data-testid="work-project-reopen" disabled={busy || props.dirty || !handoffNote.trim()}>{t(pending ? "重试原重新打开请求" : "重新打开项目")}</button></form> : <>
          {!closing && <button type="button" className="wwa-primary" data-testid="work-project-close-preview" disabled={disabled} onClick={() => void perform(async () => { const value = await props.call("windows.workActions.project.close.preview", { projectId: props.project.id }) as ProjectClosePreview; setClosing(value); setConditions({}); setHandoffNote(""); setBlockerLimit(40); })}>{t("检查全部结项条件")}</button>}
          {closing && <form onSubmit={event => { event.preventDefault(); void perform(closeProject); }}><div className="wwa-close-stats"><span><strong>{closing.work.length}</strong>{t("工作目标")}</span><span><strong>{closing.blockers.filter(blocker => blocker.severity === "hard").length}</strong>{t("需要先解决的阻塞")}</span><span><strong>{closing.blockers.filter(blocker => blocker.severity === "conditional").length}</strong>{t("需要明确交接的例外")}</span></div>
            {closing.blockers.slice(0, blockerLimit).map(blocker => <article className={`wwa-blocker ${blocker.severity}`} key={blocker.id}><div><span className="wwa-tag">{t(blocker.severity === "hard" ? "结项前必须解决" : "说明后可条件交接")}</span><strong>{blocker.title}</strong></div><p>{t(blocker.detail)}</p>{blocker.workId && <button type="button" disabled={busy || props.dirty || !!pending} onClick={() => void props.onOpenItem(blocker.workId!).then(() => setOpen(false)).catch(cause => setError(t(errorText(cause))))}>{t("查看工作目标")}<ArrowUpRight size={13}/></button>}{blocker.jobId && props.onOpenJob && <button type="button" disabled={busy || props.dirty || !!pending} onClick={() => void Promise.resolve(props.onOpenJob!(blocker.jobId!)).then(() => setOpen(false)).catch(cause => setError(t(errorText(cause))))}>{t("查看来源会话")}<ArrowUpRight size={13}/></button>}{blocker.severity === "conditional" && <label>{t("交接责任与后续安排")}<textarea required maxLength={2000} rows={2} disabled={disabled} value={conditions[blocker.id] ?? ""} onChange={event => setConditions(value => ({ ...value, [blocker.id]: event.target.value }))}/></label>}</article>)}
            {closing.blockers.length > blockerLimit && <button type="button" onClick={() => setBlockerLimit(value => value + 40)}>{t("继续显示结项条件")} · {closing.blockers.length - blockerLimit}</button>}
            {!closing.blockers.length && <p className="wwa-notice"><CheckCircle2 size={16}/>{t("当前项目没有未解决的结项条件。")}</p>}
            <label>{t("交接说明")}<textarea required maxLength={12000} rows={3} value={handoffNote} disabled={disabled} onChange={event => setHandoffNote(event.target.value)}/></label>
            <footer><button type="button" disabled={busy || !!pending} onClick={() => setClosing(undefined)}>{t("重新检查状态")}</button><button type="submit" className="wwa-primary" data-testid="work-project-close" disabled={busy || props.dirty || !handoffNote.trim() || closing.blockers.some(blocker => blocker.severity === "hard" || !conditions[blocker.id]?.trim())}>{t(pending ? "重试原交接请求" : "保存交接并结项")}</button></footer>
          </form>}
        </>}{handoff && <HandoffRecord handoff={handoff}/>} </section>}
      {view && mode === "history" && <section className="wwa-history"><div className="wwa-section-title"><History size={19}/><div><h3>{t("每一次承接都有来源与结果")}</h3><p>{t("未确认的操作保留原请求身份。核实结果后再继续，避免重复创建目标。")}</p></div><button type="button" disabled={busy} onClick={() => void perform(load)} aria-label={t("刷新工作动作记录")}><RefreshCw size={15}/></button></div>
        {view.intents.filter(intent => intent.source.projectId === props.project.id).slice().reverse().map(intent => <article className="wwa-record" key={intent.id}><div><strong>{intent.proposal.title}</strong><span className="wwa-tag">{t(intent.state === "applied" ? "已保存" : intent.state === "dismissed" ? "已核实取消" : "等待结果确认")}</span></div><small>{t(labels[intent.kind])} · {formatDate(intent.createdAt)}</small><p>{intent.source.purpose}</p><details><summary>{t("查看持久来源记录")}</summary><pre>{JSON.stringify(intent.source, null, 2)}</pre></details>{intent.issue && <p className="wwa-alert">{t(intent.issue)}</p>}<div className="wwa-buttons">{intent.state === "pending" && <><button type="button" disabled={disabled} onClick={() => void perform(async () => { const result = await props.call("windows.workActions.retry", { id: intent.id }); setView(result.view); await props.onChanged(); setNotice(t("已核对保存结果，使用原记录继续。")); })}>{t("重试原操作")}</button><button type="button" disabled={disabled} onClick={() => void perform(async () => { setView(await props.call("windows.workActions.discard", { id: intent.id, expectedRevision: view.revision })); await props.onChanged(); })}>{t("核实并取消未提交操作")}</button></>}{intent.itemId && <button type="button" disabled={busy || props.dirty} onClick={() => void props.onOpenItem(intent.itemId!).then(() => setOpen(false)).catch(cause => setError(t(errorText(cause))))}>{t("打开已关联的目标")}<ArrowUpRight size={13}/></button>}</div></article>)}
        {view.handoffs.filter(record => record.projectId === props.project.id).slice().reverse().map(record => <HandoffRecord key={record.id} handoff={record}/>)}
        {!view.intents.some(intent => intent.source.projectId === props.project.id) && !view.handoffs.some(record => record.projectId === props.project.id) && <p className="wwa-empty">{t("这里会保留承接、返工、恢复和项目交接的完整记录。")}</p>}
      </section>}
    </div></Dialog>}
  </>;
}

export function validateInitialRework(item: WindowsWorkItem | undefined, initial: NonNullable<WindowsWorkActionsProps["initialRework"]>) {
  if (!item || item.id !== initial.workId) throw Error("返工入口与当前工作目标不一致，请打开来源目标后重试。");
  const run = item.runs.find(run => run.id === initial.runId);
  if (!run) throw Error("返工来源运行尚未载入，请刷新当前目标后重试。");
  if (!initial.stepIds.length || initial.stepIds.length > 12 || new Set(initial.stepIds).size !== initial.stepIds.length || initial.stepIds.some(id => !run.frozen.item.steps.some(step => step.id === id))) throw Error("返工入口包含无法关联的阶段，请核对来源运行。");
  if (!initial.reason.trim() || initial.reason.length > 12000) throw Error("返工来源说明为空或超过限制，请核对比较结论后重试。");
  const sources: ReworkReview = {};
  if ([initial.externalReview, initial.comparisonReview, initial.deliveryReview].filter(Boolean).length > 1) throw Error("一次返工只能选择一种审阅来源");
  for (const [key, schema] of [["externalReview", externalReviewReferenceSchema], ["comparisonReview", comparisonReviewReferenceSchema], ["deliveryReview", deliveryReviewReferenceSchema]] as const) {
    if (initial[key] === undefined) continue;
    const parsed = schema.safeParse(initial[key]); if (!parsed.success) throw Error("返工入口的审阅来源无法校验，请返回原记录重新准备。");
    Object.assign(sources, { [key]: parsed.data });
  }
  return { ...initial, ...sources };
}

function HandoffRecord({ handoff }: { handoff: ProjectHandoff }) {
  return <article className="wwa-record"><div><strong>{t(handoff.kind === "reopen" ? "项目重新打开" : handoff.status === "conditional" ? "附带明确条件的项目交接" : "项目完整结项")}</strong><span>{formatDate(handoff.at)}</span></div><p>{handoff.note}</p>{handoff.conditions.map(condition => <p key={condition.blockerId}><code>{condition.blockerId}</code> · {condition.note}</p>)}<CopyButton text={JSON.stringify(handoff, null, 2)} label={t("复制交接记录")}/><details><summary>{t("查看交接时的完整事实")}</summary><pre>{JSON.stringify(handoff, null, 2)}</pre></details></article>;
}
