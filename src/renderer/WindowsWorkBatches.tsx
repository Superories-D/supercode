import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, Layers3, LoaderCircle, RefreshCw } from "lucide-react";
import type { WindowsProjectProfile, WindowsRunView, WindowsWorkItem } from "../shared/windows-workbench";
import type { WorkBatch, WorkBatchPreview, WorkBatchesView } from "../shared/windows-work-batches";
import { Dialog } from "./Dialog";
import { errorText, formatDate, t, useI18n } from "./i18n";
import "./windows-work-actions.css";
import "./windows-work-batches.css";

export interface WindowsWorkBatchesProps {
  project: WindowsProjectProfile; items: WindowsWorkItem[]; runViews?: WindowsRunView[]; dirty?: boolean;
  call: (name: string, args?: unknown) => Promise<any>; onChanged: () => Promise<void>; onOpenItem: (id: string) => Promise<void>;
}
type Pending = { command: string; args: any; requestId: string };
const actionLabels = { prepare: "创建一轮暂停的阶段任务", start: "开始已准备的原运行", reuse: "保留已有的相同准备结果", skip: "保留完成结果，等待或维持审阅" };
const statusLabels: Record<string, string> = { ready: "已准备", paused: "已暂停", active: "执行中", admitting: "正在恢复关联", attention: "需要处理", accepted: "已接受", "awaiting-review": "等待人工验收", cancelled: "已取消", unprepared: "尚未准备", missing: "关联记录缺失" };

export function WindowsWorkBatches(props: WindowsWorkBatchesProps) {
  useI18n();
  const [open, setOpen] = useState(false), [view, setView] = useState<WorkBatchesView>(), [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [mode, setMode] = useState<"prepare" | "start">("prepare"), [selected, setSelected] = useState<string[]>([]), [query, setQuery] = useState("");
  const [preview, setPreview] = useState<WorkBatchPreview>(), [selectedBatch, setSelectedBatch] = useState(""), [historyLimit, setHistoryLimit] = useState(12);
  const [handoff, setHandoff] = useState<{ batchId: string; workId: string }>(), [handoffNote, setHandoffNote] = useState("");
  const [pending, setPending] = useState<Pending>(), pendingRef = useRef<Pending | undefined>(undefined), lock = useRef(false);
  const remember = (value?: Pending) => { pendingRef.current = value; setPending(value); };
  const disabled = busy || !!props.dirty || !!pending;
  const items = props.items.filter(item => item.projectId === props.project.id && !item.archivedAt && (!query.trim() || `${item.title}\n${item.brief}`.toLowerCase().includes(query.trim().toLowerCase())));
  const batches = view?.batches.filter(batch => batch.projectId === props.project.id).slice().reverse() ?? [];
  const currentBatch = batches.find(batch => batch.id === selectedBatch);
  const perform = async (action: () => Promise<void>) => { if (lock.current) return; lock.current = true; setBusy(true); setError(""); try { await action(); } catch (cause) { setError(t(errorText(cause))); } finally { lock.current = false; setBusy(false); } };
  const load = async () => { const next = await props.call("windows.workBatches.read") as WorkBatchesView; setView(next); return next; };
  useEffect(() => { if (open) void perform(async () => { await load(); }); }, [open, props.project.id]);
  const reconcile = async () => {
    const next = await load(), request = pendingRef.current?.requestId;
    const found = next.batches.find(batch => batch.requestId === request || batch.members.some(member => member.handoff?.requestId === request));
    remember(); setPreview(undefined); setHandoff(undefined);
    if (found) { setSelectedBatch(found.id); setNotice(t("已读取原批次记录，请按成员的实际状态继续。")); }
    else setNotice(t("没有已接受的批次提交，可以重新预览后确认。"));
    await props.onChanged();
  };
  const apply = async () => {
    if (!preview || props.dirty) return;
    const command = pendingRef.current ?? { command: "windows.workBatches.apply", requestId: crypto.randomUUID(), args: {} };
    if (!pendingRef.current) command.args = { previewId: preview.id, requestId: command.requestId, expectedRevision: preview.revision };
    remember(command); const result = await props.call(command.command, command.args) as { batchId: string; view: WorkBatchesView };
    remember(); setView(result.view); setSelectedBatch(result.batchId); setPreview(undefined); setNotice(t("批次已记录。每个成员的确认结果和当前运行状态分别列在下方。")); await props.onChanged();
  };
  const retry = async (batch: WorkBatch, workId?: string) => {
    if (!view || props.dirty) return;
    const result = await props.call("windows.workBatches.retry", { batchId: batch.id, expectedRevision: view.revision, ...(workId ? { memberIds: [workId] } : {}) });
    setView(result.view); setSelectedBatch(batch.id); setNotice(t("已使用原成员和原请求核对未确认操作。")); await props.onChanged();
  };
  const handBack = async () => {
    if (!view || !handoff || props.dirty) return;
    const command = pendingRef.current ?? { command: "windows.workBatches.handoff", requestId: crypto.randomUUID(), args: {} };
    if (!pendingRef.current) command.args = { ...handoff, requestId: command.requestId, expectedRevision: view.revision, note: handoffNote };
    remember(command); const result = await props.call(command.command, command.args); remember(); setView(result.view); setHandoff(undefined); setHandoffNote("");
    setNotice(t("该成员已交回原目标处理，后续批次恢复不会再次提交它。")); await props.onChanged();
  };
  return <>
    <button type="button" className="wwa-entry" data-testid="work-batches-open" onClick={() => setOpen(true)}><Layers3 size={16}/>{t("目标执行批次")}</button>
    {open && <Dialog title={t("目标执行批次")} busy={busy} onClose={() => setOpen(false)}><div className="wwa-dialog wwb-dialog" data-testid="work-batches-dialog">
      <header className="wwa-heading"><div><p className="wwa-eyebrow">{props.project.name}</p><h2>{t("把一组目标明确地带入执行")}</h2><p>{t("先检查固定的目标版本与原运行，再确认准备或开始。部分失败会保留每个成员的独立结果。")}</p></div><Layers3 size={25}/></header>
      {props.dirty && <p className="wwa-alert">{t("请先保存当前目标的草稿，再提交执行批次。")}</p>}
      {error && <p className="wwa-alert error" role="alert">{error}</p>}{view?.issue && <p className="wwa-alert">{t(view.issue)}</p>}{notice && <p className="wwa-notice" role="status">{notice}</p>}
      {pending && <aside className="wwa-pending"><strong>{t("保留这一次批次提交的请求身份")}</strong><p>{t("可以重试原确认，或核对已经保存的批次；不会用新的请求替代未知结果。")}</p><button type="button" disabled={busy} onClick={() => void perform(reconcile)}>{t("核对实际批次结果")}</button></aside>}
      {!view ? <p className="wwa-empty">{t("正在读取批次记录")}{!busy && <button type="button" onClick={() => void perform(async () => { await load(); })}>{t("重新读取")}</button>}</p> : <>
        {!preview && <form onSubmit={event => { event.preventDefault(); void perform(async () => { setPreview(await props.call("windows.workBatches.preview", { projectId: props.project.id, workIds: selected, mode })); }); }}>
          <fieldset disabled={disabled}>
            <div className="wwb-modes"><label><input type="radio" name="work-batch-mode" checked={mode === "prepare"} onChange={() => setMode("prepare")}/><span><strong>{t("只准备，全部保持暂停")}</strong><small>{t("新目标创建冻结任务；相同的已准备或完成结果会被保留。")}</small></span></label><label><input type="radio" name="work-batch-mode" checked={mode === "start"} onChange={() => setMode("start")}/><span><strong>{t("开始已经准备的原运行")}</strong><small>{t("仅放行预览列出的原运行；人工阶段门禁仍需单独批准。")}</small></span></label></div>
            <label>{t("选择本次批次的固定成员")}<input value={query} onChange={event => setQuery(event.target.value)} placeholder={t("搜索本项目工作目标")}/></label>
            <div className="wwa-source-list">{items.map(item => <label className="wwa-source" key={item.id}><input type="checkbox" checked={selected.includes(item.id)} disabled={!selected.includes(item.id) && selected.length >= 25} onChange={() => setSelected(current => current.includes(item.id) ? current.filter(id => id !== item.id) : [...current, item.id])}/><span><strong>{item.title}</strong><small>{t("目标修订 {revision}", { revision: item.revision })}</small></span><span className="wwa-tag">{t(statusLabels[props.runViews?.find(run => run.runId === item.runs.at(-1)?.id)?.state ?? "unprepared"])}</span></label>)}{!items.length && <p className="wwa-empty">{t("没有匹配的工作目标。请先创建目标，或调整搜索。")}</p>}</div>
          </fieldset><footer><span className="wwa-muted">{t("已选择 {count} 个目标，最多 25 个。", { count: selected.length })}</span><button type="submit" className="wwa-primary" data-testid="work-batches-preview" disabled={disabled || !selected.length}>{t("预览实际批次操作")}<ArrowRight size={15}/></button></footer>
        </form>}
        {preview && <section data-testid="work-batches-preview-result"><h3>{t(preview.mode === "prepare" ? "准备预览：确认后不会开始模型执行" : "开始预览：确认后允许原运行参与调度")}</h3><p className="wwa-muted">{t("项目修订 {revision}，固定 {count} 个目标。", { revision: preview.projectRevision, count: preview.entries.length })}</p>
          {preview.entries.map(entry => <article className="wwa-record" key={entry.workId}><div><strong>{entry.title}</strong><span className="wwa-tag">{t(actionLabels[entry.action])}</span></div><p>{t("目标修订 {revision}", { revision: entry.itemRevision })} · {t("{count} 个阶段", { count: entry.frozen.inputs.length })}</p>{entry.originalRunId && <small>{t("保留原运行身份")}: <code>{entry.originalRunId}</code></small>}{entry.blockers.map((message, index) => <p className="wwa-alert" key={index}>{t(message)}</p>)}<details><summary>{t("核对全部冻结指令、权限与依赖")}</summary>{entry.frozen.inputs.map((input, index) => <section key={entry.frozen.item.steps[index].id}><h4>{index + 1}. {input.title}</h4><p>{t(input.sandbox === "readOnly" ? "只读工作区" : "可修改工作区")} · {t(entry.frozen.item.steps[index].gate === "automatic" ? "自动阶段" : "执行前需要人工批准")}</p><p>{t("前置阶段")}: {entry.frozen.dependencies[index].map(parent => entry.frozen.inputs[parent].title).join(" · ") || t("无")}</p><pre>{input.prompt}</pre></section>)}</details></article>)}
          <footer><button type="button" disabled={busy || !!pending} onClick={() => setPreview(undefined)}>{t("返回修改选择")}</button><button type="button" className="wwa-primary" data-testid="work-batches-confirm" disabled={busy || props.dirty || preview.entries.some(entry => entry.blockers.length)} onClick={() => void perform(apply)}>{busy && <LoaderCircle size={14}/>}<span>{t(pending ? "重试同一批次确认" : preview.mode === "prepare" ? "确认只准备这一批目标" : "确认开始这一批原运行")}</span></button></footer>
        </section>}
        <section className="wwb-history"><div className="wwa-section-title"><div><h3>{t("批次记录与部分恢复")}</h3><p>{t("已处理的成员保留原结果。恢复只提交未确认的原命令。")}</p></div><button type="button" disabled={busy} aria-label={t("刷新批次记录")} onClick={() => void perform(async () => { await load(); })}><RefreshCw size={15}/></button></div>
          <div className="wwb-history-list">{batches.slice(0, historyLimit).map(batch => <button type="button" disabled={busy || !!pending} className={batch.id === selectedBatch ? "selected" : ""} key={batch.id} onClick={() => setSelectedBatch(batch.id)}><span>{formatDate(batch.createdAt)}</span><strong>{t(batch.mode === "prepare" ? "准备批次" : "开始批次")}</strong><small>{t("已处理 {done}/{total} 个成员", { done: batch.members.filter(member => ["applied", "handed-off"].includes(member.state)).length, total: batch.members.length })}</small></button>)}</div>
          {batches.length > historyLimit && <button type="button" onClick={() => setHistoryLimit(value => value + 12)}>{t("继续显示历史批次")}</button>}
          {!batches.length && <p className="wwa-empty">{t("还没有批次。先选择目标并预览具体操作。")}</p>}
          {currentBatch && <><div className="wwb-batch-title"><h4>{t("固定成员的实际结果")}</h4><button type="button" disabled={disabled || !currentBatch.members.some(member => ["pending", "attention"].includes(member.state))} onClick={() => void perform(() => retry(currentBatch))}>{t("核对并恢复未确认成员")}</button></div>{currentBatch.members.map(member => <article className="wwa-record" key={member.workId} data-testid="work-batch-member"><div><strong>{member.title}</strong><span className="wwa-tag">{t(member.state === "applied" ? "原操作已处理" : member.state === "handed-off" ? "已交回原目标" : member.state === "pending" ? "原操作尚未确认" : "原操作需要处理")}</span></div><p>{t("当前运行状态")}: {t(statusLabels[view.runtime.find(runtime => runtime.batchId === currentBatch.id && runtime.workId === member.workId)?.state ?? "missing"])}</p>{member.issue && <p className="wwa-alert">{t(member.issue)}</p>}{member.handoff && <p>{member.handoff.note}</p>}<div className="wwa-buttons"><button type="button" disabled={busy || props.dirty || !!pending} onClick={() => void perform(async () => { await props.onOpenItem(member.workId); setOpen(false); })}>{t("查看原工作目标")}</button>{["pending", "attention"].includes(member.state) && <><button type="button" disabled={disabled} onClick={() => void perform(() => retry(currentBatch, member.workId))}>{t("重试这个原成员")}</button><button type="button" disabled={disabled} onClick={() => { setHandoff({ batchId: currentBatch.id, workId: member.workId }); setHandoffNote(""); }}>{t("交回原目标处理")}</button></>}</div></article>)}</>}
          {handoff && <form className="wwa-pending" onSubmit={event => { event.preventDefault(); void perform(handBack); }}><h4>{t("结束这个成员的批次恢复")}</h4><p>{t("系统会先核对原提交，再关联已经创建的运行。之后从原目标处理，批次不会重新提交该成员。")}</p><label>{t("交接原因与后续处理")}<textarea required rows={3} maxLength={4000} value={handoffNote} disabled={disabled} onChange={event => setHandoffNote(event.target.value)}/></label><footer><button type="button" disabled={busy || !!pending} onClick={() => setHandoff(undefined)}>{t("返回")}</button><button type="submit" disabled={busy || props.dirty || !handoffNote.trim()}>{t(pending ? "重试同一交接请求" : "确认交回原目标")}</button></footer></form>}
        </section>
      </>}
    </div></Dialog>}
  </>;
}
