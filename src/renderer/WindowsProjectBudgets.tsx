import React, { useEffect, useRef, useState } from "react";
import { Gauge, RefreshCw, ShieldCheck } from "lucide-react";
import type { Job } from "../shared/types";
import type { WindowsProjectProfile } from "../shared/windows-workbench";
import type { ProjectBudgetPreview, ProjectBudgetRules, ProjectBudgetsView } from "../shared/windows-project-budgets";
import { Dialog } from "./Dialog";
import { errorText, formatDate, t, useI18n } from "./i18n";
import "./windows-work-actions.css";
import "./windows-project-budgets.css";

export interface WindowsProjectBudgetsProps {
  project: WindowsProjectProfile; jobs: Job[]; call: (name: string, args?: unknown) => Promise<any>;
  onChanged: () => Promise<void>; onOpenJob?: (id: string) => void | Promise<void>;
}
type Pending = { command: string; args: any; requestId: string };
const gateNames: Record<string, string> = { unavailable: "记录暂不可用", capacity: "容量限制", attempts: "启动尝试上限", tokens: "已报告 Token 阈值", unmeasured: "用量无法完整计量" };
export function WindowsProjectBudgets(props: WindowsProjectBudgetsProps) {
  useI18n();
  const [open, setOpen] = useState(false), [tab, setTab] = useState<"rules" | "usage" | "recovery">("rules"), [view, setView] = useState<ProjectBudgetsView>(), [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [enabled, setEnabled] = useState(true), [capacity, setCapacity] = useState(String(props.project.defaults.maxConcurrency)), [attempts, setAttempts] = useState(""), [tokens, setTokens] = useState(""), [unknown, setUnknown] = useState<"block" | "allow">("block"), [ruleNote, setRuleNote] = useState("");
  const [preview, setPreview] = useState<ProjectBudgetPreview>(), [jobId, setJobId] = useState(""), [reason, setReason] = useState(""), [minutes, setMinutes] = useState("15");
  const [operation, setOperation] = useState<"reconcile" | "reset">("reconcile"), [recoveryNote, setRecoveryNote] = useState(""), [acknowledgeUnknown, setAcknowledgeUnknown] = useState(false), [historyLimit, setHistoryLimit] = useState(40);
  const [pending, setPending] = useState<Pending>(), pendingRef = useRef<Pending | undefined>(undefined), lock = useRef(false), initialized = useRef("");
  const policy = view?.policies.find(policy => policy.projectId === props.project.id), metric = view?.metrics.find(metric => metric.projectId === props.project.id), period = view?.periods.find(period => period.id === policy?.periodId);
  const disabled = busy || !!pending;
  const blocked = view?.gates.filter(row => row.reasons.some(reason => reason.projectId === props.project.id)) ?? [];
  const exceptions = blocked.filter(row => row.reasons.some(reason => reason.projectId === props.project.id && ["attempts", "tokens", "unmeasured"].includes(reason.code)));
  const remember = (value?: Pending) => { pendingRef.current = value; setPending(value); };
  const fillRules = (rules: ProjectBudgetRules) => { setEnabled(rules.enabled); setCapacity(String(rules.capacity)); setAttempts(rules.maxAttempts?.toString() ?? ""); setTokens(rules.maxReportedTokens?.toString() ?? ""); setUnknown(rules.unknownTokens); };
  const perform = async (action: () => Promise<void>) => { if (lock.current) return; lock.current = true; setBusy(true); setError(""); try { await action(); } catch (cause) { setError(t(errorText(cause))); } finally { lock.current = false; setBusy(false); } };
  const load = async () => {
    const value = await props.call("windows.projectBudgets.read") as ProjectBudgetsView; setView(value);
    if (initialized.current !== props.project.id) { const rules = value.policies.find(policy => policy.projectId === props.project.id)?.rules; if (rules) fillRules(rules); initialized.current = props.project.id; }
    return value;
  };
  useEffect(() => { if (open) void perform(async () => { await load(); }); }, [open, props.project.id]);
  const send = async (command: string, args: Record<string, unknown>) => {
    const request = pendingRef.current ?? { command, args: { ...args, requestId: crypto.randomUUID() }, requestId: "" }; request.requestId = request.args.requestId; remember(request);
    const result = await props.call(request.command, request.args) as ProjectBudgetsView; remember(); setView(result); setPreview(undefined); setNotice(t("操作已记入项目预算审计，当前事实已更新。"));
    if (request.command === "windows.projectBudgets.save") { const next = result.policies.find(policy => policy.projectId === props.project.id); if (next) fillRules(next.rules); setRuleNote(""); }
    await props.onChanged();
  };
  const reconcileSubmission = async () => { const next = await load(), request = pendingRef.current?.requestId, receipt = next.receipts.find(receipt => receipt.requestId === request); remember(); setPreview(undefined); setNotice(t(receipt ? "已核对原请求的保存记录，请按当前状态继续。" : "原请求尚未被接受，请重新预览后确认。")); await props.onChanged(); };
  const rulesValue = (): ProjectBudgetRules => ({ enabled, capacity: Number(capacity), ...(attempts.trim() ? { maxAttempts: Number(attempts) } : {}), ...(tokens.trim() ? { maxReportedTokens: Number(tokens) } : {}), unknownTokens: unknown });
  return <>
    <button type="button" className="wwa-entry" data-testid="project-budgets-open" onClick={() => setOpen(true)}><Gauge size={16}/>{t("项目预算与容量")}</button>
    {open && <Dialog title={t("项目预算与容量")} busy={busy} onClose={() => setOpen(false)}><div className="wwa-dialog wpb-dialog" data-testid="project-budgets-dialog">
      <header className="wwa-heading"><div><p className="wwa-eyebrow">{props.project.name}</p><h2>{t("让执行规模和真实用量可控")}</h2><p>{t("容量覆盖项目目录及其子目录、别名和原会话。预算阻止下一次启动，正在执行的工作仍按正常流程结束。")}</p></div><Gauge size={25}/></header>
      <nav className="wwa-tabs" aria-label={t("预算内容类别")}>{(["rules", "usage", "recovery"] as const).map(value => <button type="button" key={value} disabled={disabled} aria-current={tab === value ? "page" : undefined} onClick={() => setTab(value)}>{t(value === "rules" ? "执行规则" : value === "usage" ? "用量与审计" : "例外与中断恢复")}</button>)}<button type="button" disabled={busy} aria-label={t("刷新真实预算记录")} onClick={() => void perform(async () => { await load(); })}><RefreshCw size={14}/></button></nav>
      {error && <p className="wwa-alert error" role="alert">{error}</p>}{view?.issue && <p className="wwa-alert">{t(view.issue)}</p>}{notice && <p className="wwa-notice" role="status">{notice}</p>}
      {pending && <aside className="wwa-pending"><strong>{t("这次预算操作的保存结果尚未确认")}</strong><p>{t("重试将沿用同一请求，不会重置第二次或重复发放例外。")}</p><div className="wwa-buttons"><button type="button" disabled={busy} onClick={() => void perform(() => send(pending.command, pending.args))}>{t("重试原预算请求")}</button><button type="button" disabled={busy} onClick={() => void perform(reconcileSubmission)}>{t("核对预算保存结果")}</button></div></aside>}
      {!view ? <p className="wwa-empty">{t("正在读取真实预算记录")}{!busy && <button type="button" onClick={() => void perform(async () => { await load(); })}>{t("重新读取")}</button>}</p> : <>
        {metric && <section className="wpb-metrics" aria-label={t("本期真实执行与用量")}><div><strong>{metric.attempts}</strong><span>{t("已记录启动尝试")}</span></div><div><strong>{metric.confirmedStarts}</strong><span>{t("已观察到启动确认")}</span></div><div><strong>{metric.openReservations}</strong><span>{t("尚未确认空闲的预留")}</span></div><div><strong>{metric.reportedTokens}</strong><span>{t("本期已报告 Token 下限")}</span></div></section>}
        {tab === "rules" && <>
          {!preview ? <form onSubmit={event => { event.preventDefault(); void perform(async () => { setPreview(await props.call("windows.projectBudgets.preview", { projectId: props.project.id, rules: rulesValue() })); }); }}><fieldset disabled={disabled}>
            <label className="wwa-check"><input type="checkbox" checked={enabled} onChange={event => setEnabled(event.target.checked)}/>{t("启用执行容量与预算门禁")}</label><p className="wwa-muted">{t("关闭门禁后仍会记录实际尝试和报告用量；重新启用不会清账。")}</p>
            <div className="wwa-split"><label>{t("本项目最大同时占用数")}<input type="number" min={1} max={8} required value={capacity} onChange={event => setCapacity(event.target.value)}/><small>{t("跨所有目标计算，待确认的进程与预留也占用容量。")}</small></label><label>{t("本期启动尝试上限")}<input type="number" min={1} max={100000} value={attempts} onChange={event => setAttempts(event.target.value)} placeholder={t("留空表示不设置此阈值")}/><small>{t("包含已持久预留但尚未观察到启动确认的尝试。")}</small></label></div>
            <label>{t("本期已报告 Token 阈值")}<input type="number" min={1} max={1000000000000} value={tokens} onChange={event => setTokens(event.target.value)} placeholder={t("留空表示不设置此阈值")}/></label>
            <label>{t("无法完整计量时如何处理")}<select value={unknown} onChange={event => setUnknown(event.target.value as "block" | "allow")}><option value="block">{t("阻止下一次启动，等待明确核对")}</option><option value="allow">{t("继续执行，明确保留用量未知记录")}</option></select></label>
            <p className="wwa-muted">{t("Token 来自 CLI 实际报告的计数增量。没有报告或计数回退时不会假定用量为零，也不会换算成美元。")}</p>
            {!policy && <p className="wwa-muted">{t("首次建立计量基线需要项目空闲；请先让现有任务安全结束或暂停。")}</p>}
            <label>{t("设置或调整规则的原因")}<textarea required rows={3} maxLength={4000} value={ruleNote} onChange={event => setRuleNote(event.target.value)}/></label>
          </fieldset><footer><button type="submit" className="wwa-primary" data-testid="project-budget-preview" disabled={disabled || !ruleNote.trim()}>{t("预览规则与实际影响")}</button></footer></form> : <section className="wwa-preview" data-testid="project-budget-preview-result"><h3>{t("确认本项目的执行规则")}</h3><dl className="wwa-facts"><dt>{t("规范项目目录")}</dt><dd>{preview.cwd}</dd><dt>{t("容量上限")}</dt><dd>{preview.rules.capacity}</dd><dt>{t("启动尝试上限")}</dt><dd>{preview.rules.maxAttempts ?? t("未设置")}</dd><dt>{t("已报告 Token 阈值")}</dt><dd>{preview.rules.maxReportedTokens ?? t("未设置")}</dd><dt>{t("门禁状态")}</dt><dd>{t(preview.rules.enabled ? "启用" : "关闭门禁但继续记账")}</dd><dt>{t("未知用量")}</dt><dd>{t(preview.rules.unknownTokens === "block" ? "阻止下一次启动" : "允许继续并保留未知记录")}</dd></dl>
            <p>{t("规则变更保留本期已发生的全部用量，不会停止当前正在执行的工作。")}</p><h4>{t("当前会受新阈值影响的任务")}</h4>{preview.affected.length ? preview.affected.map(row => <p key={row.jobId}><strong>{row.title}</strong> · {row.codes.map(code => t(gateNames[code])).join(" · ")}</p>) : <p className="wwa-muted">{t("按当前已观察的记录，没有额外的阈值阻塞。")}</p>}
            <footer><button type="button" disabled={disabled} onClick={() => setPreview(undefined)}>{t("返回调整")}</button><button type="button" className="wwa-primary" data-testid="project-budget-save" disabled={disabled} onClick={() => void perform(() => send("windows.projectBudgets.save", { previewId: preview.id, expectedRevision: preview.revision, note: ruleNote }))}>{t("确认保存项目规则")}</button></footer>
          </section>}
        </>}
        {tab === "usage" && <>
          {!policy ? <p className="wwa-empty">{t("先设置项目规则，之后的执行会持续留下本机计量记录。")}</p> : <>
            <section className="wwa-summary"><h3>{t("本期计量边界")}</h3><p>{t("开始时间")}: {formatDate(period!.startedAt)}</p><p>{t("启用时已有的 Token 计数作为基线；本期只累加之后可验证的增量。")}</p><p>{t("未观察到启动确认 {count} 次；没有完整用量报告 {unknown} 次；计数无法完整比对的任务 {reset} 个。", { count: metric!.unconfirmedStarts, unknown: metric!.unmeasuredAttempts, reset: metric!.resetCounters })}</p><p className="wwa-muted">{t("这些记录表示用量存在未知部分。上方数值是已报告下限，不是完整成本估计。")}</p></section>
            <h3>{t("当前预算阻塞")}</h3>{blocked.length ? blocked.map(row => <article className="wwa-record" key={row.jobId}><strong>{row.title}</strong>{row.reasons.filter(reason => reason.projectId === props.project.id).map((reason, index) => <p key={index}>{t(reason.message)}</p>)}{props.onOpenJob && <button type="button" disabled={disabled} onClick={() => void perform(async () => { await props.onOpenJob!(row.jobId); setOpen(false); })}>{t("查看原任务")}</button>}</article>) : <p>{t("当前没有本项目的预算阈值阻塞。")}</p>}
            <h3>{t("最近的调度尝试")}</h3>{view.attempts.filter(attempt => attempt.projectId === props.project.id).slice().reverse().slice(0, historyLimit).map(attempt => <article className="wwa-record" key={attempt.id}><div><strong>{attempt.title}</strong><small>{formatDate(attempt.reservedAt)}</small></div><p>{t(attempt.startedAt !== undefined ? "已观察到启动确认" : "未观察到启动确认")} · {t(attempt.idleConfirmed ? "进程空闲已确认" : "进程空闲尚未确认")} · {t(attempt.tokenReported ? "收到实际用量报告" : "本次用量尚无完整报告")}</p>{attempt.overrideId && <span className="wwa-tag">{t("使用单次例外")}</span>}</article>)}
            {view.attempts.filter(attempt => attempt.projectId === props.project.id).length > historyLimit && <button type="button" onClick={() => setHistoryLimit(value => value + 40)}>{t("继续显示启动记录")}</button>}
            <details><summary>{t("查看规则、例外与周期变更审计")}</summary>{view.audits.filter(record => record.projectId === props.project.id).slice().reverse().map(record => <section className="wwa-record" key={record.id}><strong>{t(record.kind === "rules" ? "调整项目规则" : record.kind === "period" ? "开始新的计量周期" : record.kind === "override" ? "批准单次预算例外" : "核对中断预留")}</strong><p>{record.note}</p><small>{formatDate(record.at)}</small></section>)}</details>
          </>}
        </>}
        {tab === "recovery" && <>
          {!policy ? <p className="wwa-empty">{t("请先为项目保存一份预算规则。")}</p> : <>
            <form onSubmit={event => { event.preventDefault(); void perform(() => send("windows.projectBudgets.override", { projectId: props.project.id, jobId, expectedRevision: view.revision, policyRevision: policy.revision, reason, minutes: Number(minutes) })); }}><div className="wwa-section-title"><ShieldCheck size={20}/><div><h3>{t("只允许一个明确任务越过一次预算阈值")}</h3><p>{t("例外不改变项目容量、人工批准和进程归属要求。它有固定有效期，使用后会留下审计记录。")}</p></div></div>
              <fieldset disabled={disabled || !exceptions.length}><label>{t("选择受预算阈值阻塞的任务")}<select required value={jobId} onChange={event => setJobId(event.target.value)}><option value="">{t("请选择")}</option>{exceptions.map(row => <option key={row.jobId} value={row.jobId}>{row.title}</option>)}</select></label><label>{t("例外有效时间（分钟）")}<input type="number" min={1} max={60} required value={minutes} onChange={event => setMinutes(event.target.value)}/></label><label>{t("允许这一次例外的具体原因")}<textarea required rows={3} maxLength={4000} value={reason} onChange={event => setReason(event.target.value)}/></label></fieldset><footer><button type="submit" data-testid="project-budget-override" disabled={disabled || !exceptions.some(row => row.jobId === jobId) || !reason.trim()}>{t("批准这个任务的一次例外")}</button></footer>
            </form><section className="wpb-recovery"><h3>{t("核对中断记录或开始新周期")}</h3><p>{t("两项操作都会先确认项目中没有仍在运行或归属未知的进程。原来的尝试、未知用量和审批记录会保留。")}</p><form onSubmit={event => { event.preventDefault(); void perform(() => send(`windows.projectBudgets.${operation}`, { projectId: props.project.id, expectedRevision: view.revision, note: recoveryNote, acknowledgeUnknown })); }}><fieldset disabled={disabled}>
              <label>{t("选择要执行的核对操作")}<select value={operation} onChange={event => setOperation(event.target.value as "reconcile" | "reset")}><option value="reconcile">{t("核实中断预留已空闲，保留本期计量")}</option><option value="reset">{t("保留历史并明确开始新的计量周期")}</option></select></label><label>{t("核对结论与后续安排")}<textarea required rows={3} maxLength={4000} value={recoveryNote} onChange={event => setRecoveryNote(event.target.value)}/></label>
              {operation === "reset" && <label className="wwa-check"><input type="checkbox" checked={acknowledgeUnknown} onChange={event => setAcknowledgeUnknown(event.target.checked)}/>{t("我已核对本期未知记录，确认保留历史并开始新周期。")}</label>}
            </fieldset><footer><button type="submit" data-testid="project-budget-recovery" disabled={disabled || !recoveryNote.trim() || operation === "reset" && !acknowledgeUnknown}>{t(operation === "reset" ? "核对空闲后开始新周期" : "核对空闲并记录恢复结果")}</button></footer></form></section>
            <details><summary>{t("查看本项目已批准的单次例外")}</summary>{view.overrides.filter(override => override.projectId === props.project.id).slice().reverse().map(override => <section className="wwa-record" key={override.id}><strong>{props.jobs.find(job => job.id === override.jobId)?.title ?? override.jobId}</strong><p>{override.reason}</p><span className="wwa-tag">{t(override.usedBy ? "已用于一个启动预留" : override.policyRevision !== policy.revision ? "规则变化后已失效" : override.expiresAt <= Date.now() ? "已过期" : "尚未使用")}</span><p>{t("到期时间")}: {formatDate(override.expiresAt)}</p></section>)}</details>
          </>}
        </>}
      </>}
    </div></Dialog>}
  </>;
}
