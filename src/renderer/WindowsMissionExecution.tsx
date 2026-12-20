import React, { useEffect, useId, useRef, useState } from "react";
import { AlertCircle, ArrowUpRight, CheckCircle2, ClipboardCheck, FileCheck2, GitBranch, HelpCircle, LoaderCircle, Pause, Play, RefreshCw, ShieldCheck } from "lucide-react";
import type { Approval, Job, Snapshot } from "../shared/types";
import type { WindowsProjectProfile, WindowsRunView, WindowsWorkItem, WindowsWorkItemView, WindowsWorkRun } from "../shared/windows-workbench";
import type { MissionVerificationSlot } from "./WindowsMissionControl";
import { missionCriterionLabels, missionCriterionKind } from "./WindowsMissionCriteria";
import { Dialog } from "./Dialog";
import { CopyButton } from "./CopyButton";
import { errorText, formatDate, t, useI18n } from "./i18n";
import { missionErrorText } from "./windows-mission-errors";
import { clearMissionPending, missionPendingBody, missionPendingSchema, missionSamePending, persistMissionExecutionDraft, persistMissionPending, readMissionExecutionDraft, readMissionPending, reconcileMissionPending, restoreMissionExecutionDraft, retainInvalidMissionDraft, type MissionExecutionDraft, type MissionPending, type MissionRecovered } from "./windows-mission-recovery";

type Call = (name: string, args?: unknown) => Promise<any>;
const runLabels: Record<WindowsWorkRun["state"], string> = { admitting: "正在核对准备结果", ready: "准备就绪", active: "正在执行", paused: "执行已暂停", attention: "需要处理", "awaiting-review": "等待审阅", accepted: "成果已接受", cancelled: "执行已取消" };
const jobLabels: Record<string, string> = { queued: "排队中", preparing: "连接中", running: "正在工作", pausing: "正在停止", rotating: "自动切换账户", waiting: "等待可用额度", paused: "已暂停", needs_attention: "需要处理", completed: "本轮完成", cancelled: "已取消", watching: "监控中", missing: "任务记录不可用" };
const approvalLabels: Record<Approval["kind"], string> = { command: "命令审批", file: "文件修改审批", input: "等待回答", permissions: "权限申请", elicitation: "工具请求输入", unsupported: "不支持的请求" };
const reviewLabels = { accept: "接受成果", "request-changes": "要求继续修正", reject: "拒绝这版成果" };
type Evidence = { id: string; sha256: string };

export function WindowsMissionFrozenRun({ value, runId, call, changed, close, started }: { value: WindowsWorkItemView; runId?: string; call: Call; changed: () => Promise<void>; close: () => void; started: (runId: string) => void }) {
  useI18n();
  const tabPrefix = useId();
  const initialRun = value.item.runs.find(item => item.id === runId) ?? value.item.runs.at(-1);
  const [restored] = useState<MissionRecovered<MissionPending>>(() => initialRun ? readMissionPending(typeof localStorage === "undefined" ? undefined : localStorage, value.item.id, initialRun.id) : {});
  const [current, setCurrent] = useState(value), [busy, setBusy] = useState(false), [error, setError] = useState(restored.issue || "");
  const [shownInput, setShownInput] = useState(0), [payload, setPayload] = useState<MissionPending | undefined>(restored.value), [fault, setFault] = useState(restored.issue || "");
  const lock = useRef(false), live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const run = current.item.runs.find(item => item.id === runId) ?? current.item.runs.at(-1);
  const view = current.runs.find(item => item.runId === run?.id);
  if (!run) return null;
  const start = async () => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try {
      if (fault) throw Error(t(fault));
      if (payload && payload.command !== "windows.workbench.run.start") throw Error(t("已有另一条执行请求待确认，请先处理原请求。"));
      const request = payload ?? missionPendingSchema.parse({ command: "windows.workbench.run.start", payload: { requestId: crypto.randomUUID(), expectedRevision: current.item.revision, id: current.item.id, runId: run.id } });
      setPayload(request); persistMissionPending(localStorage, current.item.id, run.id, request);
      const result = await call(request.command, request.payload) as WindowsWorkItemView;
      if (!live.current) return; setCurrent(result); await changed(); if (!live.current) return;
      clearMissionPending(localStorage, current.item.id, run.id, request.payload.requestId); setPayload(undefined); started(run.id);
    } catch (cause) { if (live.current) setError(missionErrorText(cause)); }
    finally { lock.current = false; if (live.current) setBusy(false); }
  };
  const reconcile = async () => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try { const next = await call("windows.workbench.item.read", { id: current.item.id }) as WindowsWorkItemView; if (!live.current) return; setCurrent(next); await changed(); if (!live.current) return; reconcileMissionPending(localStorage, current.item.id, run.id); setPayload(undefined); setFault(""); }
    catch (cause) { if (live.current) setError(missionErrorText(cause)); }
    finally { lock.current = false; if (live.current) setBusy(false); }
  };
  const closeSafely = () => { if (lock.current) return; try { if (payload) persistMissionPending(localStorage, current.item.id, run.id, payload); close(); } catch (cause) { setError(missionErrorText(cause)); } };
  const frozen = run.frozen, input = frozen.inputs[shownInput];
  return <Dialog title={t("核对本次执行输入")} busy={busy} onClose={closeSafely}>
    <div className="wmc-modal wmc-frozen" data-testid="mission-run-preview"><header><p className="wmc-eyebrow">{t("准备结果")}</p><h2>{frozen.item.title}</h2><p>{t("这份输入已经固定保存。确认内容后，才会允许关联任务开始执行。")}</p></header>
      <dl className="wmc-facts"><dt>{t("工作目录")}</dt><dd className="wmc-mono">{frozen.project.cwd}</dd><dt>{t("目标版本")}</dt><dd>{run.workItemRevision}</dd><dt>{t("准备时间")}</dt><dd>{formatDate(run.createdAt)}</dd><dt>{t("当前状态")}</dt><dd>{t(runLabels[view?.state ?? run.state])}</dd></dl>
      <section><h3>{t("本次目标")}</h3><p className="wmc-prewrap">{frozen.item.brief}</p>{frozen.item.scope.length > 0 && <p><strong>{t("工作范围")}</strong> · {frozen.item.scope.join(" · ")}</p>}{frozen.item.exclusions.length > 0 && <p><strong>{t("范围之外")}</strong> · {frozen.item.exclusions.join(" · ")}</p>}</section>
      <div className="wmc-frozen-stage-tabs" role="tablist" aria-label={t("冻结的阶段输入")}>{frozen.item.steps.map((step, index) => <button type="button" key={step.id} role="tab" id={`${tabPrefix}-stage-${index}`} aria-controls={`${tabPrefix}-input`} aria-selected={shownInput === index} tabIndex={shownInput === index ? 0 : -1} onKeyDown={event => { if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return; const count = frozen.item.steps.length, target = event.key === "ArrowRight" ? (index + 1) % count : event.key === "ArrowLeft" ? (index + count - 1) % count : event.key === "Home" ? 0 : event.key === "End" ? count - 1 : -1; if (target < 0) return; event.preventDefault(); setShownInput(target); document.getElementById(`${tabPrefix}-stage-${target}`)?.focus(); }} onClick={() => setShownInput(index)}>{index + 1}. {step.title}</button>)}</div>
      {input && <section className="wmc-frozen-input" role="tabpanel" id={`${tabPrefix}-input`} aria-labelledby={`${tabPrefix}-stage-${shownInput}`}><div className="wmc-section-heading"><h3>{frozen.item.steps[shownInput]?.title}</h3><CopyButton text={input.prompt} label={t("复制实际执行指令")}/></div><dl className="wmc-facts"><dt>{t("模型")}</dt><dd>{input.model || t("当前默认模型")}{input.effort && ` · ${input.effort}`}</dd><dt>{t("权限")}</dt><dd>{t(input.sandbox === "readOnly" ? "只读检查" : "允许修改工作区")}</dd><dt>{t("开始条件")}</dt><dd>{t(frozen.item.steps[shownInput]?.gate === "approval-before-start" ? "由我确认后开始" : "依赖满足后自动开始")}</dd></dl><pre tabIndex={0}>{input.prompt}</pre></section>}
      {view?.blockers.length ? <div className="wmc-alert"><strong>{t("当前需要核对")}</strong>{view.blockers.map((blocker, index) => <p key={`${blocker.code}-${index}`}>{t(blocker.message)}</p>)}</div> : null}
      {(payload || fault) && <aside className="wmc-alert" data-testid="mission-pending-start"><p>{t("这次执行有一条原请求待核实。再次打开后仍使用原请求身份，不会自动提交。")}</p><CopyButton text={payload ? JSON.stringify(payload, null, 2) : restored.raw || fault} label={t("复制原执行请求")}/></aside>}
      {error && <p className="wmc-alert" role="alert">{error}</p>}
      <footer><button type="button" disabled={busy} onClick={closeSafely}>{t("关闭并保留准备结果")}</button><button type="button" disabled={busy} onClick={() => void reconcile()}><RefreshCw size={15}/>{t(payload ? "核对当前状态并重新确认" : "核对当前状态")}</button><button type="button" className="wmc-primary" data-testid="mission-start" disabled={busy || !!fault || !!payload && payload.command !== "windows.workbench.run.start" || (!view?.allowed.start && !payload)} onClick={() => void start()}>{busy && <LoaderCircle size={15} className="spin"/>}{t(payload?.command === "windows.workbench.run.start" ? "重试同一启动请求" : "按这份计划开始")}</button></footer>
    </div>
  </Dialog>;
}

interface ExecutionProps {
  item: WindowsWorkItem; project: WindowsProjectProfile; runViews: WindowsRunView[]; snapshot: Snapshot; call: Call;
  open: (job: Job) => void; tasks: (filter?: string, project?: string) => void; settings: (section: string) => void;
  approval?: (request: Approval, respond: (value: unknown) => void) => React.ReactNode;
  selectedRunId?: string; chooseRun: (id: string) => void; mode: "runs" | "review"; changed: () => Promise<void>;
  renderVerification?: (context: MissionVerificationSlot) => React.ReactNode; showPlan: () => void; guardNavigation?: (guard: (() => Promise<boolean>) | undefined) => void;
}

export function WindowsMissionExecution(props: ExecutionProps) {
  const run = props.item.runs.find(value => value.id === props.selectedRunId) ?? props.item.runs.at(-1);
  return <MissionExecutionSurface key={`${props.item.id}:${run?.id || "none"}`} {...props}/>;
}
function MissionExecutionSurface(props: ExecutionProps) {
  useI18n();
  const { item, project, snapshot, call, changed } = props;
  const run = item.runs.find(value => value.id === props.selectedRunId) ?? item.runs.at(-1);
  const runView = props.runViews.find(value => value.runId === run?.id);
  const [recovered] = useState<{ stored?: MissionRecovered<MissionExecutionDraft>; request?: MissionRecovered<MissionPending>; draft?: MissionExecutionDraft; stale?: boolean }>(() => {
    if (!run) return {};
    const storage = typeof localStorage === "undefined" ? undefined : localStorage;
    const draft = readMissionExecutionDraft(storage, item.id, run.id), request = readMissionPending(storage, item.id, run.id);
    return { stored: draft, request, ...restoreMissionExecutionDraft(draft.value, item.id, run, runView) };
  });
  const [busy, setBusy] = useState(""), [error, setError] = useState(recovered.request?.issue || recovered.stored?.issue || ""), [notice, setNotice] = useState(recovered.stale ? t("运行证据已变化，请按最新结果重新核对标准。审阅说明已保留。") : recovered.stored?.value ? t("已恢复这次执行的审阅与决策草稿。") : "");
  const [frozen, setFrozen] = useState(false), [gate, setGate] = useState(""), [gateOwner, setGateOwner] = useState(recovered.draft?.gate?.stepId || ""), [gateNote, setGateNote] = useState(recovered.draft?.gate?.note || "");
  const [request, setRequest] = useState<Approval>(), [scope, setScope] = useState(recovered.draft?.scope || "");
  const [outcome, setOutcome] = useState<"accept" | "request-changes" | "reject">(recovered.draft?.outcome || "accept"), [note, setNote] = useState(recovered.draft?.note || "");
  const [outcomes, setOutcomes] = useState<Record<string, "accepted" | "failed" | "unverified">>(recovered.draft?.outcomes || {}), [evidence, setEvidence] = useState<Evidence[]>(recovered.draft?.evidence || []);
  const [reviewLimit, setReviewLimit] = useState(10), [decisionTitle, setDecisionTitle] = useState(recovered.draft?.decisionTitle || ""), [decisionDetail, setDecisionDetail] = useState(recovered.draft?.decisionDetail || "");
  const [reviewFingerprint, setReviewFingerprint] = useState(recovered.draft?.fingerprint || ""), [storageError, setStorageError] = useState(!!recovered.stored?.issue), [invalidDraft, setInvalidDraft] = useState(!!recovered.stored?.issue), [pendingFault, setPendingFault] = useState(recovered.request?.issue || "");
  const [, refreshPending] = useState(0);
  const lock = useRef(false), live = useRef(true), pending = useRef<MissionPending | undefined>(recovered.request?.value), draftRef = useRef<MissionExecutionDraft | undefined>(undefined), busyRef = useRef(busy), guardRef = useRef(props.guardNavigation); busyRef.current = busy; guardRef.current = props.guardNavigation;
  const scopeView = runView?.jobs.find(value => value.stepId === scope);
  const fingerprint = scope ? scopeView?.evidenceFingerprint ?? "" : runView?.evidenceFingerprint ?? "";
  const evidenceChanged = reviewFingerprint !== fingerprint;
  draftRef.current = run ? { version: 1, itemId: item.id, runId: run.id, scope, outcome, note, outcomes: evidenceChanged ? {} : outcomes, evidence: evidenceChanged ? [] : evidence, fingerprint, decisionTitle, decisionDetail, ...(gateOwner ? { gate: { stepId: gateOwner, note: gateNote } } : {}) } : undefined;
  const persistDraft = () => {
    if (!draftRef.current) return true;
    try { if (invalidDraft) throw Error(t("审阅草稿无法恢复，原记录已保留，请复制后再重新建立草稿。")); persistMissionExecutionDraft(localStorage, draftRef.current); setStorageError(false); return true; }
    catch (cause) { if (live.current) { setStorageError(true); setError(missionErrorText(cause)); } return false; }
  };
  const safeNavigation = useRef<() => Promise<boolean>>(async () => true);
  safeNavigation.current = async () => {
    if (lock.current || busyRef.current) { setError(t("当前请求尚未返回，请等待后再切换工作位置。")); return false; }
    if (!persistDraft()) return false;
    try { if (pending.current && run) persistMissionPending(localStorage, item.id, run.id, pending.current); return true; }
    catch (cause) { setError(missionErrorText(cause)); return false; }
  };
  useEffect(() => { live.current = true; guardRef.current?.(() => safeNavigation.current()); return () => { live.current = false; guardRef.current?.(undefined); }; }, []);
  useEffect(() => { if (run) persistDraft(); }, [scope, outcome, note, outcomes, evidence, fingerprint, decisionTitle, decisionDetail, gateOwner, gateNote, invalidDraft]);
  useEffect(() => {
    if (evidenceChanged) { if (Object.keys(outcomes).length || evidence.length) setNotice(t("运行证据已变化，请按最新结果重新核对标准。审阅说明已保留。")); setOutcomes({}); setEvidence([]); setReviewFingerprint(fingerprint); }
  }, [fingerprint, evidenceChanged]);
  const rereadPending = () => { if (!run) return; const value = readMissionPending(localStorage, item.id, run.id); pending.current = value.value; setPendingFault(value.issue || ""); if (value.issue) setError(t(value.issue)); refreshPending(value => value + 1); };
  const mutate = async (command: string, body: Record<string, unknown> = {}) => {
    if (!run || lock.current) return;
    lock.current = true; setBusy(command); setError(""); setNotice("");
    try {
      const stored = readMissionPending(localStorage, item.id, run.id);
      if (stored.issue) { setPendingFault(stored.issue); throw Error(t(stored.issue)); }
      if (stored.value && (!pending.current || !missionSamePending(stored.value, pending.current))) { pending.current = stored.value; refreshPending(value => value + 1); }
      if (pendingFault) throw Error(t(pendingFault));
      const prior = pending.current;
      const candidate = missionPendingSchema.parse({ command, payload: prior ? { ...prior.payload, ...body } : { requestId: crypto.randomUUID(), expectedRevision: item.revision, id: item.id, runId: run.id, ...body } });
      if (prior && !missionSamePending(prior, candidate)) throw Error(t("请先核对上一请求的结果，再提交新的修改。"));
      pending.current = candidate; refreshPending(value => value + 1);
      persistMissionPending(localStorage, item.id, run.id, candidate);
      const result = await call(candidate.command, candidate.payload);
      if (!live.current) return;
      await changed(); if (!live.current) return;
      clearMissionPending(localStorage, item.id, run.id, candidate.payload.requestId); pending.current = undefined; refreshPending(value => value + 1); return result;
    } catch (cause) { if (live.current) setError(missionErrorText(cause)); return undefined; }
    finally { lock.current = false; if (live.current) setBusy(""); }
  };
  const refresh = async () => { if (!run || lock.current) return; lock.current = true; setBusy("refresh"); setError(""); try { await call("windows.workbench.item.read", { id: item.id }); await changed(); if (!live.current) return; reconcileMissionPending(localStorage, item.id, run.id); pending.current = undefined; setPendingFault(""); refreshPending(value => value + 1); setNotice(t("已读取当前记录，请重新确认要执行的操作。")); } catch (cause) { if (live.current) setError(missionErrorText(cause)); } finally { lock.current = false; if (live.current) setBusy(""); } };
  const retryPending = async () => { const prior = pending.current; if (!prior) return; const result = await mutate(prior.command, missionPendingBody(prior)); if (!result || !live.current) return; if (prior.command === "windows.workbench.review.submit") { setOutcomes({}); setEvidence([]); setNote(""); } if (prior.command === "windows.workbench.decision.add") { setDecisionTitle(""); setDecisionDetail(""); } if (prior.command === "windows.workbench.gate.approve") { setGate(""); setGateNote(""); setGateOwner(""); } setNotice(t("原请求的结果已确认。")); };
  const respond = async (value: unknown) => {
    if (!request || lock.current) return;
    lock.current = true; setBusy("approval"); setError("");
    try { await call("approval.respond", { id: request.id, jobId: request.jobId, reviewId: request.reviewId, historyId: request.historyId, value }); setRequest(undefined); setNotice(t("回复已提交，正在等待执行状态更新。")); await changed(); }
    catch (cause) { setError(missionErrorText(cause)); }
    finally { lock.current = false; setBusy(""); }
  };
  if (!run) return <section className="wmc-inline-empty"><Play size={29}/><h2>{t("还没有准备执行")}</h2><p>{t("保存目标与计划后，点击准备执行，核对本次实际输入。")}</p><button type="button" onClick={props.showPlan}><GitBranch size={15}/>{t("检查执行计划")}</button></section>;
  const jobs = run.jobs.map(link => snapshot.jobs.find(job => job.id === link.jobId)).filter((job): job is Job => !!job);
  const approvals = snapshot.approvals.filter(approval => run.jobs.some(link => link.jobId === approval.jobId));
  const liveRequest = request && snapshot.approvals.find(value => value.id === request.id && value.jobId === request.jobId && value.reviewId === request.reviewId && value.historyId === request.historyId);
  const criteria = scope ? run.frozen.item.steps.find(step => step.id === scope)?.criteria ?? [] : run.frozen.item.criteria;
  const reviewDisabled = !runView?.allowed.review || !fingerprint || !!busy || !!pending.current || !!pendingFault || storageError || evidenceChanged;
  const requiredIncomplete = criteria.some(criterion => criterion.required && outcomes[criterion.id] !== "accepted");
  const reviews = item.reviews.filter(review => review.runId === run.id).slice().reverse();
  const submitReview = async () => {
    const result = await mutate("windows.workbench.review.submit", { ...(scope ? { stepId: scope } : {}), outcome, note, criteria: criteria.map(criterion => ({ criterionId: criterion.id, outcome: outcomes[criterion.id] ?? "unverified" })), evidenceFingerprint: fingerprint, verificationEvidence: evidence });
    if (result && live.current) { setOutcomes({}); setEvidence([]); setNote(""); setNotice(t("审阅决定已保存，结果已关联到这一版运行证据。")); }
  };
  return <section className="wmc-execution" data-testid="mission-execution">
    <header className="wmc-run-heading"><label><span>{t("查看哪次执行")}</span><select value={run.id} disabled={!!busy} onChange={event => { const next = event.target.value; void safeNavigation.current().then(allowed => { if (allowed) props.chooseRun(next); }); }}>{item.runs.slice().reverse().map(value => <option key={value.id} value={value.id}>{t("执行 {index}", { index: item.runs.indexOf(value) + 1 })} · {formatDate(value.createdAt)}</option>)}</select></label><span className={`wmc-run-state ${runView?.state ?? run.state}`}>{t(runLabels[runView?.state ?? run.state])}</span><button type="button" disabled={!!busy} onClick={() => void refresh()} aria-label={t("刷新本次执行")}><RefreshCw size={15}/></button></header>
    {error && <div className="wmc-alert" role="alert"><span>{error}</span>{!!pending.current && <button type="button" disabled={!!busy} onClick={() => void retryPending()}>{t("重试原请求")}</button>}<button type="button" disabled={!!busy} onClick={() => void refresh()}>{t(pending.current ? "核对当前状态并重新确认" : "读取最新状态")}</button></div>}
    {(pending.current || pendingFault) && <aside className="wmc-alert" data-testid="mission-pending-execution" role="status"><p>{t("这次执行有一条原请求待核实。再次打开后仍使用原请求身份，不会自动提交。")}</p><div className="wmc-inline-actions">{pending.current && <button type="button" disabled={!!busy} onClick={() => void retryPending()}>{t("重试原请求")}</button>}<button type="button" disabled={!!busy} onClick={() => void refresh()}>{t("核对当前状态并重新确认")}</button><CopyButton text={pending.current ? JSON.stringify(pending.current, null, 2) : recovered.request?.raw || pendingFault} label={t("复制原执行请求")}/></div></aside>}
    {storageError && <aside className="wmc-alert" data-testid="mission-review-storage-error" role="alert"><p>{t("审阅草稿尚未可靠保存，请复制内容或重试后再切换位置。")}</p><div className="wmc-inline-actions"><CopyButton text={invalidDraft ? recovered.stored?.raw || JSON.stringify(draftRef.current, null, 2) : JSON.stringify(draftRef.current, null, 2)} label={t("复制审阅与决策草稿")}/><button type="button" onClick={() => { if (!run) return; try { if (invalidDraft) retainInvalidMissionDraft(localStorage, item.id, run.id); setInvalidDraft(false); if (draftRef.current) persistMissionExecutionDraft(localStorage, draftRef.current); setStorageError(false); setError(""); } catch (cause) { setError(missionErrorText(cause)); } }}>{t(invalidDraft ? "保留原记录并重新建立草稿" : "重试保存草稿")}</button></div></aside>}
    {notice && <p className="wmc-success-note" role="status"><CheckCircle2 size={15}/>{notice}</p>}
    <div className="wmc-run-summary"><div><strong>{run.frozen.item.title}</strong><span>{t("目标版本 {revision}", { revision: run.workItemRevision })} · {t("{count} 个阶段", { count: run.frozen.item.steps.length })}</span></div><div className="wmc-inline-actions"><button type="button" onClick={() => setFrozen(true)}>{t("查看冻结输入")}</button>{runView?.allowed.start && <button type="button" className="wmc-primary" disabled={!!busy} onClick={() => setFrozen(true)}><Play size={14}/>{t(run.state === "paused" ? "核对并继续" : "核对并启动")}</button>}{runView?.allowed.pause && <button type="button" disabled={!!busy} onClick={() => void mutate("windows.workbench.run.pause")}><Pause size={14}/>{t("暂停这次执行")}</button>}{runView?.allowed.retryAdmission && <button type="button" disabled={!!busy} onClick={() => void mutate("windows.workbench.run.retryAdmission")}><RefreshCw size={14}/>{t("核对并恢复准备")}</button>}</div></div>
    {runView?.blockers.length ? <section className="wmc-blockers"><h3><AlertCircle size={17}/>{t("当前需要处理")}</h3>{runView.blockers.map((blocker, index) => <div key={`${blocker.code}-${index}`}><p>{t(blocker.message)}</p>{blocker.stepId && <small>{run.frozen.item.steps.find(step => step.id === blocker.stepId)?.title}</small>}</div>)}{runView.blockers.some(blocker => blocker.code === "runtime" || blocker.code === "recovery") && <div className="wmc-inline-actions"><button type="button" onClick={() => props.settings("accounts")}>{t("检查账户与额度")}</button><button type="button" onClick={() => props.tasks("attention", project.cwd)}>{t("查看运行处理入口")}</button></div>}</section> : null}
    {props.mode === "runs" && <>
      {approvals.length > 0 && <section className="wmc-requests"><h3><HelpCircle size={17}/>{t("这项工作正在等待你的回复")}</h3>{approvals.map(approval => <div key={`${approval.jobId}:${approval.id}:${approval.reviewId}`}><span><strong>{t(approvalLabels[approval.kind])}</strong><small>{jobs.find(job => job.id === approval.jobId)?.title}</small></span><button type="button" disabled={!!busy || approval.responsePending || !approval.reviewId} onClick={() => { setBusy("request"); void call("operations.request", { jobId: approval.jobId, id: approval.id, reviewId: approval.reviewId }).then(setRequest).catch(cause => setError(missionErrorText(cause))).finally(() => setBusy("")); }}>{t(approval.responsePending ? "等待回复确认" : "审阅当前请求")}</button></div>)}</section>}
      <div className="wmc-run-stages">{run.frozen.item.steps.map((step, index) => {
        const stage = runView?.jobs.find(job => job.stepId === step.id), job = jobs.find(job => job.id === stage?.jobId);
        return <article key={step.id} className="wmc-run-stage"><span className="wmc-step-number">{index + 1}</span><div className="wmc-run-stage-main"><header><h3>{step.title}</h3><span className={`wmc-job-state ${job?.state ?? stage?.state ?? "missing"}`}>{t(jobLabels[job?.state ?? stage?.state ?? "missing"])}</span></header><p>{step.dependsOn.length ? t("前置阶段：{stages}", { stages: step.dependsOn.map(id => run.frozen.item.steps.find(parent => parent.id === id)?.title || t("来源阶段不可用")).join(" · ") }) : t("可以独立开始")}</p>
          <div className="wmc-stage-details"><span>{t(step.access === "readOnly" ? "只读检查" : "工作区写入")}</span>{step.gate === "approval-before-start" && <span><ShieldCheck size={13}/>{t(stage?.approved ? "阶段已获确认" : "等待阶段确认")}</span>}{step.criteria.length > 0 && <span>{t("{count} 项交接标准", { count: step.criteria.length })}</span>}</div>
          {(job?.lastError || stage?.issue) && <p className="wmc-inline-error">{errorText(job?.lastError || stage?.issue)}</p>}
          {stage?.delivery && <details className="wmc-stage-evidence"><summary><FileCheck2 size={14}/>{t("真实文件检查")} · {t(stage.delivery.status === "passed" ? "检查通过" : stage.delivery.status === "failed" ? "检查未通过" : "暂无法验证")}</summary><p>{formatDate(stage.delivery.finishedAt)}</p>{stage.delivery.findings.map((finding, position) => <div key={position}><strong>{finding.check.label}</strong><span>{t(finding.status === "passed" ? "通过" : finding.status === "failed" ? "未通过" : "未知")}</span><code>{finding.check.path}</code></div>)}</details>}
          <div className="wmc-inline-actions">{job && <button type="button" onClick={() => props.open(job)}>{t("打开执行会话")}<ArrowUpRight size={14}/></button>}{runView?.allowed.approve.includes(step.id) && <button type="button" disabled={!!busy} onClick={() => { setGate(step.id); if (gateOwner !== step.id) setGateNote(""); setGateOwner(step.id); }}><ShieldCheck size={14}/>{t("确认这个阶段")}</button>}{job?.delivery?.checks.length ? <button type="button" disabled={!!busy || !["completed", "paused", "needs_attention", "cancelled"].includes(job.state)} onClick={() => { setBusy("delivery"); void call("delivery.run", job.id).then(changed).catch(cause => setError(missionErrorText(cause))).finally(() => setBusy("")); }}><FileCheck2 size={14}/>{t("重新检查阶段产物")}</button> : null}</div>
        </div></article>;
      })}</div>
    </>}
    {props.mode === "review" && <>
      {props.renderVerification && <div className="wmc-verification-slot">{props.renderVerification({ item, project, run, runView, onChanged: changed, selectedEvidence: evidence, onEvidence: setEvidence })}</div>}
      <form className="wmc-review-form" data-testid="mission-review-form" onSubmit={event => { event.preventDefault(); void submitReview(); }}>
        <header className="wmc-section-heading"><div><h2>{t("对实际成果作出决定")}</h2><p>{t("逐项核对冻结的完成标准；接受时会再次核验文件与所选证据。")}</p></div></header>
        <label><span>{t("审阅范围")}</span><select value={scope} disabled={!!busy || !!pending.current} onChange={event => { setScope(event.target.value); setOutcomes({}); setEvidence([]); setReviewFingerprint(event.target.value ? runView?.jobs.find(stage => stage.stepId === event.target.value)?.evidenceFingerprint || "" : runView?.evidenceFingerprint || ""); }}><option value="">{t("整个工作目标")}</option>{run.frozen.item.steps.map((step, index) => <option value={step.id} key={step.id}>{index + 1}. {step.title}</option>)}</select></label>
        {!criteria.length && <p className="wmc-caption">{t("这个范围没有单独配置标准。请依据实际成果填写审阅说明；任务完成回复不会自动成为接受决定。")}</p>}
        <div className="wmc-review-criteria">{criteria.map(criterion => <label key={criterion.id}><span><strong>{criterion.text}{criterion.required && <em>{t("必需")}</em>}</strong><small>{t(missionCriterionLabels[missionCriterionKind(criterion)])}{criterion.kind === "delivery" && ` · ${criterion.deliveryCheck.path}`}</small></span><select aria-label={t("标准结果：{name}", { name: criterion.text })} disabled={reviewDisabled} value={outcomes[criterion.id] ?? "unverified"} onChange={event => setOutcomes({ ...outcomes, [criterion.id]: event.target.value as "accepted" | "failed" | "unverified" })}><option value="unverified">{t("尚未核对")}</option><option value="accepted">{t("已核对并接受")}</option><option value="failed">{t("未达到标准")}</option></select></label>)}</div>
        <div className="wmc-field-grid"><label><span>{t("本次决定")}</span><select value={outcome} disabled={reviewDisabled} onChange={event => setOutcome(event.target.value as typeof outcome)}>{Object.entries(reviewLabels).map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}</select></label><div className="wmc-evidence-count"><FileCheck2 size={17}/><span>{t("已关联 {count} 份真实验证记录", { count: evidence.length })}</span></div></div>
        <label><span>{t("审阅说明")}</span><textarea required rows={4} maxLength={8000} disabled={reviewDisabled} value={note} onChange={event => setNote(event.target.value)} placeholder={t("记录核对了什么、发现了什么，以及接受或返工的原因。")}/></label>
        {!runView?.allowed.review && <p className="wmc-caption">{t("处理当前运行与证据阻塞后，才能提交正式审阅。")}</p>}
        <div className="wmc-inline-actions"><button type="submit" className="wmc-primary" disabled={reviewDisabled || !note.trim() || (outcome === "accept" && requiredIncomplete)}>{busy === "windows.workbench.review.submit" ? <LoaderCircle size={15} className="spin"/> : <ClipboardCheck size={15}/>} {t("保存审阅决定")}</button>{outcome === "accept" && requiredIncomplete && <span className="wmc-caption">{t("请先逐项核对必需标准。")}</span>}</div>
      </form>
      <section className="wmc-review-history"><h3>{t("这次执行的审阅记录")}</h3>{!reviews.length && <p className="wmc-caption">{t("尚未保存审阅决定。")}</p>}{reviews.slice(0, reviewLimit).map(review => <article key={review.id}><header><strong>{t(reviewLabels[review.outcome])}</strong><time>{formatDate(review.createdAt)}</time></header><small>{review.stepId ? run.frozen.item.steps.find(step => step.id === review.stepId)?.title : t("整个工作目标")}</small><p className="wmc-prewrap">{review.note}</p><span className="wmc-caption">{t("{count} 项标准记录", { count: review.criteria.length })} · {t("{count} 份真实验证记录", { count: review.verificationEvidence?.length ?? 0 })}</span></article>)}{reviews.length > reviewLimit && <button type="button" onClick={() => setReviewLimit(value => value + 10)}>{t("更多审阅记录")}</button>}</section>
    </>}
    <details className="wmc-decision-journal"><summary>{t("工作决策与交接记录")} <span>{item.decisions.length}</span></summary>{item.decisions.slice(-20).reverse().map(decision => <article key={decision.id}><strong>{decision.title}</strong><small>{formatDate(decision.createdAt)}</small><p className="wmc-prewrap">{decision.detail}</p></article>)}<form onSubmit={event => { event.preventDefault(); void mutate("windows.workbench.decision.add", { title: decisionTitle, detail: decisionDetail }).then(result => { if (result && live.current) { setDecisionTitle(""); setDecisionDetail(""); setNotice(t("工作决策已保存。")); } }); }}><label><span>{t("决策标题")}</span><input disabled={!!busy || !!pending.current} value={decisionTitle} maxLength={160} onChange={event => setDecisionTitle(event.target.value)}/></label><label><span>{t("决定了什么，以及原因")}</span><textarea disabled={!!busy || !!pending.current} rows={3} value={decisionDetail} maxLength={12000} onChange={event => setDecisionDetail(event.target.value)}/></label><button type="submit" disabled={!!busy || !!pending.current || !decisionTitle.trim() || !decisionDetail.trim()}>{t("保存工作决策")}</button></form></details>
    {frozen && <WindowsMissionFrozenRun value={{ item, project, runs: props.runViews }} runId={run.id} call={call} changed={changed} close={() => { setFrozen(false); rereadPending(); }} started={() => { setFrozen(false); rereadPending(); }}/>}
    {gate && <Dialog title={t("确认阶段开始")} busy={!!busy} onClose={() => setGate("")}><form className="wmc-modal" onSubmit={event => { event.preventDefault(); void mutate("windows.workbench.gate.approve", { stepId: gate, note: gateNote }).then(result => { if (result && live.current) { setGate(""); setGateNote(""); setGateOwner(""); } }); }}><h2>{run.frozen.item.steps.find(step => step.id === gate)?.title}</h2><p>{t("确认后，这个阶段仍需满足前置任务和调度条件才会开始。")}</p><pre className="wmc-gate-prompt">{run.frozen.item.steps.find(step => step.id === gate)?.prompt}</pre><label><span>{t("阶段确认说明")}</span><textarea disabled={!!busy || !!pending.current} required rows={3} maxLength={4000} value={gateNote} onChange={event => setGateNote(event.target.value)}/></label>{error && <div role="alert" className="wmc-alert"><span>{error}</span>{!!pending.current && <button type="button" disabled={!!busy} onClick={() => void retryPending()}>{t("重试原请求")}</button>}<button type="button" disabled={!!busy} onClick={() => void refresh()}>{t("核对当前状态并重新确认")}</button></div>}<footer><button type="button" disabled={!!busy} onClick={() => setGate("")}>{t("暂不确认")}</button><button type="submit" className="wmc-primary" disabled={!!busy || !!pending.current || !gateNote.trim() || !runView?.allowed.approve.includes(gate)}>{t("确认并允许这个阶段")}</button></footer></form></Dialog>}
    {request && <Dialog title={t("审阅当前请求")} busy={!!busy} onClose={() => setRequest(undefined)}><div className="wmc-modal wmc-request-modal"><h2>{t(approvalLabels[request.kind])}</h2><p>{jobs.find(job => job.id === request.jobId)?.title}</p>{error && <p className="wmc-alert" role="alert">{error}</p>}{!liveRequest && <p className="wmc-alert">{t("这个请求已结束或更新，请重新读取当前请求。")}</p>}<fieldset disabled={!!busy || !liveRequest || liveRequest.responsePending}>{props.approval ? props.approval({ ...request, responsePending: liveRequest?.responsePending }, value => void respond(value)) : <button type="button" onClick={() => { const job = jobs.find(job => job.id === request.jobId); if (job) props.open(job); }}>{t("打开执行会话处理请求")}</button>}</fieldset></div></Dialog>}
  </section>;
}
