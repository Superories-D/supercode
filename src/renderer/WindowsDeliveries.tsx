import React, { useEffect, useRef, useState } from "react";
import { Archive, CheckCircle2, CircleAlert, Download, FileCheck2, GitCompareArrows, PackageCheck, RefreshCw, RotateCcw, X } from "lucide-react";
import { t, useI18n, errorText, formatDate } from "./i18n";
import { CopyButton } from "./CopyButton";
import type { WindowsProjectProfile, WindowsWorkItem } from "../shared/windows-workbench";
import type { WindowsDeliveriesView, WindowsDeliveryEntry, WindowsDeliveryManifest, WindowsDeliveryPreview, WindowsDeliveryExportPreview, WindowsDeliveryComparison, WindowsDeliveryDiff, WindowsDeliveryRework } from "../shared/windows-deliveries";
import "./windows-deliveries.css";

type Call = (name: string, args?: unknown) => Promise<any>;
export interface WindowsDeliveriesProps {
  call: Call; project: WindowsProjectProfile; item?: WindowsWorkItem; items: WindowsWorkItem[];
  onChanged?: () => void | Promise<void>; onOpenItem: (id: string) => void; onRework?: (draft: WindowsDeliveryRework) => void | Promise<void>;
}
const states = {copying: "正在封存", ready: "已封存", failed: "封存失败", interrupted: "封存已中断"};
const differences = {added: "新增", removed: "移除", changed: "内容变化", same: "内容相同"};
const outcome = {accepted: "已接受", failed: "未通过", unverified: "未核验"};
function size(bytes: number) { return bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`; }
function reference(entry: WindowsDeliveryEntry) { return {id: entry.id, manifestSha256: entry.manifestSha256}; }

export function DeliveryManifestReview({manifest}: {manifest: WindowsDeliveryManifest}) {
  useI18n();
  return <section className="goal-delivery-manifest" data-testid="goal-delivery-manifest" aria-label={t("交付版本明细")}>
    <div className="goal-delivery-proof"><PackageCheck size={20}/><div><strong>{manifest.work.title}</strong><p>{t("用户接受于 {date}", {date: formatDate(manifest.run.acceptedAt)})}</p></div><span>{t("{count} 个产物 · {size}", {count: manifest.artifacts.length, size: size(manifest.totalBytes)})}</span></div>
    <dl><dt>{t("目标运行")}</dt><dd><code>{manifest.run.id}</code></dd><dt>{t("人工接受记录")}</dt><dd><code>{manifest.acceptance.id}</code></dd>
      <dt>{t("接受时的证据指纹")}</dt><dd><code>{manifest.run.evidenceFingerprint}</code></dd></dl>
    <blockquote>{manifest.acceptance.note}</blockquote>
    <h4>{t("逐项接受依据")}</h4>
    <ul className="goal-delivery-criteria">{manifest.work.criteria.map(criterion => <li key={criterion.id}><span>{criterion.text}</span><strong data-outcome={manifest.acceptance.criteria.find(value => value.criterionId === criterion.id)?.outcome ?? "unverified"}>{t(outcome[manifest.acceptance.criteria.find(value => value.criterionId === criterion.id)?.outcome ?? "unverified"])}</strong></li>)}</ul>
    <div className="goal-delivery-table-wrap"><table><caption>{t("完整文件清单与 SHA256")}</caption><thead><tr><th>{t("范围")}</th><th>{t("产物相对路径")}</th><th>{t("大小")}</th><th>SHA256</th></tr></thead>
      <tbody>{manifest.artifacts.map(file => <tr key={file.key}><td>{file.scope === "goal" ? t("目标验收") : manifest.work.steps.find(step => step.id === file.stepId)?.title ?? t("阶段验收")}</td><td><code>{file.relative}</code></td><td>{size(file.bytes)}</td><td><code>{file.sha256}</code></td></tr>)}</tbody></table></div>
    <details><summary>{t("冻结来源与真实验收回执")}</summary><p>{t("{packs} 个上下文包 · {checks} 次关联程序验收", {packs: manifest.context.packs.length, checks: manifest.verification.length})}</p>
      {manifest.context.packs.map(pack => <article key={pack.id}><strong>{pack.title}</strong><code>{pack.fingerprint}</code><small>{t("{files} 个来源文件 · {notes} 条知识", {files: pack.files.length, notes: pack.notes.length})}</small></article>)}
      {manifest.verification.map(record => <article key={record.id}><strong>{record.executableName}</strong><span>{t("退出码 {code} · {date}", {code: record.exitCode, date: formatDate(record.finishedAt)})}</span><code>{record.evidenceSha256}</code></article>)}
      <p>{t("来源指纹描述接受时冻结的依据；程序通过仍由上述人工决定接受。")}</p></details>
  </section>;
}
export function DeliveryComparisonView({comparison, diff, onDiff, busy = false}: {comparison: WindowsDeliveryComparison; diff?: WindowsDeliveryDiff; onDiff: (key: string) => void; busy?: boolean}) {
  useI18n(); return <section className="goal-delivery-comparison" data-testid="goal-delivery-comparison" aria-label={t("交付版本变化")}>
    <div className="goal-delivery-counts">{Object.entries(comparison.counts).map(([key, value]) => <span key={key} data-change={key}>{t(differences[key as keyof typeof differences])}<strong>{value}</strong></span>)}</div>
    <div className="goal-delivery-table-wrap"><table><caption>{t("历史封存文件比较")}</caption><thead><tr><th>{t("产物相对路径")}</th><th>{t("变化")}</th><th>{t("旧版本")}</th><th>{t("新版本")}</th><th>{t("文本比较")}</th></tr></thead><tbody>
      {comparison.rows.map(row => <tr key={row.key}><td><code>{row.relative}</code></td><td data-change={row.status}>{t(differences[row.status])}</td><td>{row.before ? size(row.before.bytes) : "—"}</td><td>{row.after ? size(row.after.bytes) : "—"}</td><td><button type="button" disabled={busy} onClick={() => onDiff(row.key)} aria-label={t("比较文件 {path}", {path: row.relative})}>{t("查看文本差异")}</button></td></tr>)}
    </tbody></table></div>
    {diff && <div className="goal-delivery-diff" data-testid="goal-delivery-diff"><h4>{t("文本比较")}</h4>{diff.kind === "text" ? <><pre>{diff.lines.map((line, index) => <span key={index} data-kind={line.kind}>{line.kind === "add" ? "+ " : line.kind === "remove" ? "− " : "  "}{line.text}{"\n"}</span>)}</pre>{diff.truncated && <p>{t("仅比较两份文件的前 400 行；完整文件仍可从精确交付包导出。")}</p>}</> : <p>{t(diff.kind === "binary" ? "此产物不是可可靠显示的 UTF-8 文本；请比较完整 SHA256 或导出查看。" : "文本超过 128 KiB 比较上限；完整文件仍可从精确交付包导出。")}</p>}</div>}
  </section>;
}

export function WindowsDeliveries({call, project, item, items, onChanged, onOpenItem, onRework}: WindowsDeliveriesProps) {
  useI18n(); const [view, setView] = useState<WindowsDeliveriesView>(), [error, setError] = useState(""), [message, setMessage] = useState(""), [busy, setBusy] = useState("");
  const [workId, setWorkId] = useState(item?.id ?? ""), [runId, setRunId] = useState(""), [title, setTitle] = useState("");
  const [preview, setPreview] = useState<WindowsDeliveryPreview>(), [request, setRequest] = useState<{requestId: string; expectedRevision: number; previewId: string; fingerprint: string}>();
  const [selected, setSelected] = useState(""), [detail, setDetail] = useState<{entry: WindowsDeliveryEntry; manifest: WindowsDeliveryManifest}>();
  const [exportPreview, setExportPreview] = useState<WindowsDeliveryExportPreview>(), [exportRequest, setExportRequest] = useState<{requestId: string; previewId: string; fingerprint: string}>();
  const [compareId, setCompareId] = useState(""), [comparison, setComparison] = useState<WindowsDeliveryComparison>(), [diff, setDiff] = useState<WindowsDeliveryDiff>(), [rework, setRework] = useState<WindowsDeliveryRework>();
  const epoch = useRef(0), action = useRef<number | undefined>(undefined), detailsEpoch = useRef(0);
  const goals = items.filter(value => value.projectId === project.id && value.runs.some(run => run.acceptedAt !== undefined)), goal = goals.find(value => value.id === workId), runs = goal?.runs.filter(run => run.acceptedAt !== undefined) ?? [];
  const entries = view?.entries ?? [], current = entries.find(entry => entry.id === selected), alternatives = entries.filter(entry => entry.id !== selected && entry.workId === current?.workId && entry.status === "ready");
  async function refresh(generation: number) { const result: WindowsDeliveriesView = await call("windows.deliveries.read", {projectId: project.id}); if (generation === epoch.current) setView(result); return result; }
  function clearPreview() { setPreview(undefined); setRequest(undefined); }
  useEffect(() => {
    const generation = ++epoch.current; action.current = undefined; setBusy(""); setError(""); setMessage(""); setView(undefined); setSelected(""); setDetail(undefined); clearPreview(); setExportPreview(undefined); setExportRequest(undefined); setComparison(undefined); setDiff(undefined); setRework(undefined);
    let mounted = true, polling = false;
    void refresh(generation).catch(reason => { if (mounted && generation === epoch.current) setError(errorText(reason)); });
    const timer = setInterval(async () => { if (!mounted || polling) return; polling = true; try { await refresh(generation); } catch (reason) { if (mounted && generation === epoch.current) setError(errorText(reason)); } finally { polling = false; } }, 1500);
    return () => { mounted = false; clearInterval(timer); ++epoch.current; };
  }, [project.id, item?.id, call]);
  useEffect(() => { const next = item?.id ?? goals[0]?.id ?? ""; setWorkId(next); setRunId(""); setTitle(""); clearPreview(); }, [project.id, item?.id]);
  useEffect(() => { if (!goal && goals.length && !item) setWorkId(goals[0].id); }, [goals.map(value => value.id).join(","), workId, item?.id]);
  useEffect(() => { setRunId(runs.at(-1)?.id ?? ""); setTitle(goal ? t("{title} · 交付版本", {title: goal.title}).slice(0, 200) : ""); clearPreview(); }, [workId, goal?.revision]);
  useEffect(() => {
    const generation = epoch.current, detailGeneration = ++detailsEpoch.current; setDetail(undefined); setExportPreview(undefined); setExportRequest(undefined); setComparison(undefined); setDiff(undefined); setCompareId(""); setRework(undefined);
    if (!current || current.status !== "ready") return;
    void call("windows.deliveries.detail", reference(current)).then(result => { if (generation === epoch.current && detailGeneration === detailsEpoch.current) setDetail(result); }).catch(reason => { if (generation === epoch.current && detailGeneration === detailsEpoch.current) setError(errorText(reason)); });
  }, [selected, current?.manifestSha256, current?.status, call]);
  async function perform(label: string, body: (generation: number) => Promise<void>) {
    const generation = epoch.current; if (action.current === generation) return; action.current = generation; setBusy(label); setError(""); setMessage("");
    try { await body(generation); } catch (reason) { if (generation === epoch.current) setError(errorText(reason)); }
    finally { if (generation === epoch.current) { action.current = undefined; setBusy(""); try { await refresh(generation); } catch (reason) { if (generation === epoch.current) setError(errorText(reason)); } } }
  }
  const changed = () => { try { void Promise.resolve(onChanged?.()).catch(() => {}); } catch {} };
  const blocked = !!busy || !!view?.active || !!view?.issue;
  return <section className="windows-deliveries" data-testid="windows-deliveries" aria-label={t("目标交付版本")} aria-busy={!!busy || !!view?.active}>
    <header><div><span className="goal-delivery-eyebrow"><Archive size={15}/>{t("已接受成果")}</span><h2>{t("目标交付版本")}</h2><p>{t("把已经人工接受的运行，连同真实产物、验收条件和来源依据，封存为可复核的交付版本。")}</p></div><button type="button" onClick={() => void perform(t("刷新交付历史"), async generation => { await refresh(generation); })} disabled={!!busy}><RefreshCw size={15}/>{t("刷新")}</button></header>
    {(error || view?.issue) && <div role="alert" className="goal-delivery-alert"><CircleAlert size={17}/><span>{error || t(view!.issue!)}</span></div>}
    {message && <div role="status" className="goal-delivery-message"><CheckCircle2 size={17}/>{message}</div>}
    {(busy || view?.active) && <div role="status" className="goal-delivery-progress"><span>{busy || t("交付操作正在进行")}</span>{view?.progress && <><progress value={view.progress.bytes} max={Math.max(1, view.progress.totalBytes)}/><small>{size(view.progress.bytes)} / {size(view.progress.totalBytes)}</small></>}{view?.active && <button type="button" onClick={() => { const generation = epoch.current; void call("windows.deliveries.cancel", {id: view.active!.id}).then(() => { if (generation === epoch.current) setMessage(t("已请求取消，将保留明确的中断记录")); }).catch(reason => { if (generation === epoch.current) setError(errorText(reason)); }); }}>{t("取消当前交付操作")}</button>}</div>}
    <div className="goal-delivery-layout"><aside>
      <form className="goal-delivery-create" onSubmit={event => { event.preventDefault(); if (blocked || !runId || !title.trim()) return; void perform(t("正在核验接受依据与真实文件…"), async generation => {
        const result: WindowsDeliveryPreview = await call("windows.deliveries.preview", {workId, runId, title}); const latest = await refresh(generation);
        if (generation !== epoch.current) return; setPreview(result); setRequest({requestId: crypto.randomUUID(), expectedRevision: latest.revision, previewId: result.id, fingerprint: result.fingerprint});
      }); }}>
        <h3>{t("创建交付版本")}</h3><p>{t("只有人工接受的运行可封存；每个文件都会重新读取并核对完整 SHA256。")}</p>
        <label>{t("已接受目标")}<select value={workId} disabled={blocked} onChange={event => { setWorkId(event.target.value); clearPreview(); }} data-testid="delivery-work-select"><option value="">{t("选择已接受目标")}</option>{goals.map(value => <option key={value.id} value={value.id}>{value.title}</option>)}</select></label>
        <label>{t("已接受运行")}<select value={runId} disabled={blocked || !goal} onChange={event => { setRunId(event.target.value); clearPreview(); }}>{runs.map((run, index) => <option key={run.id} value={run.id}>{t("运行 {index} · {date}", {index: index + 1, date: formatDate(run.acceptedAt!)})}</option>)}</select></label>
        <label>{t("交付版本名称")}<input value={title} maxLength={200} disabled={blocked} onChange={event => { setTitle(event.target.value); clearPreview(); }} required/></label>
        <button type="submit" disabled={blocked || !runId || !title.trim()} data-testid="delivery-capture-preview"><FileCheck2 size={16}/>{t("核验并预览封存")}</button>
        {!goals.length && <p className="goal-delivery-empty">{t("此项目还没有人工接受的目标。请先在目标工作区完成审阅与接受。")}</p>}
      </form>
      <nav className="goal-delivery-history" aria-label={t("交付版本历史")}><h3>{t("交付版本历史")}</h3>{!view ? <p>{t("正在读取交付版本…")}</p> : !entries.length ? <p className="goal-delivery-empty">{t("尚未封存交付版本。项目中的源文件不会被移动或覆盖。")}</p> : entries.map(entry => <button type="button" key={entry.id} disabled={!!busy} onClick={() => setSelected(entry.id)} aria-pressed={selected === entry.id} data-testid="delivery-history-entry"><strong>{entry.title}</strong><span data-status={entry.status}>{t(states[entry.status])}</span><small>{formatDate(entry.createdAt)} · {size(entry.totalBytes)}</small></button>)}</nav>
    </aside><div className="goal-delivery-detail">
      {preview && <section className="goal-delivery-preview" data-testid="delivery-capture-preview-panel"><header><h3>{t("确认封存清单")}</h3><button type="button" disabled={!!busy} onClick={clearPreview} aria-label={t("关闭封存预览")}><X size={16}/></button></header><p>{t("此预览有效至 {date}。源文件、接受决定或列表变化时，会拒绝旧预览。", {date: formatDate(preview.expiresAt)})}</p><DeliveryManifestReview manifest={preview.manifest}/>
        <button className="primary" type="button" disabled={blocked || !request} data-testid="delivery-capture-confirm" onClick={() => void perform(t("正在封存已接受成果…"), async generation => {
          const entry: WindowsDeliveryEntry = await call("windows.deliveries.capture", request); if (generation !== epoch.current) return; setSelected(entry.id); clearPreview(); changed();
          if (entry.status !== "ready") { setError(entry.issue ? t(entry.issue) : t("封存未完成，请根据记录重新预览")); return; } setMessage(t("交付版本已封存，历史文件与来源指纹已保存"));
        })}><Archive size={16}/>{t("确认封存此交付版本")}</button></section>}
      {current && <section className="goal-delivery-selected"><header><div><span data-status={current.status}>{t(states[current.status])}</span><h3>{current.title}</h3></div><button type="button" onClick={() => onOpenItem(current.workId)}>{t("打开来源目标")}</button></header>
        <p className="goal-delivery-sha">{t("清单 SHA256")} <code>{current.manifestSha256}</code></p>{current.issue && <p role="status" className="goal-delivery-alert">{t(current.issue)}</p>}
        {current.verification && <p data-valid={current.verification.valid}>{t(current.verification.valid ? "上次完整复核通过：{date}" : "上次完整复核未通过：{date}", {date: formatDate(current.verification.at)})}{current.verification.issue && <span> · {t(current.verification.issue)}</span>}</p>}
        {detail ? <><div className="goal-delivery-actions"><button type="button" disabled={blocked} onClick={() => void perform(t("正在复核全部封存文件…"), async generation => { const result = await call("windows.deliveries.verify", reference(current)); if (generation === epoch.current) result.valid ? setMessage(t("全部封存文件与清单的完整指纹一致")) : setError(result.issue ? t(result.issue) : t("封存文件完整性未通过")); })}><PackageCheck size={16}/>{t("复核封存完整性")}</button>
          <button type="button" disabled={blocked} data-testid="delivery-export-preview" onClick={() => void perform(t("正在准备精确导出清单…"), async generation => { const result: WindowsDeliveryExportPreview = await call("windows.deliveries.exportPreview", reference(current)); if (generation !== epoch.current) return; setExportPreview(result); setExportRequest({requestId: crypto.randomUUID(), previewId: result.id, fingerprint: result.fingerprint}); })}><Download size={16}/>{t("预览精确导出")}</button>
          <button type="button" disabled={blocked} onClick={() => void perform(t("正在准备历史返工来源…"), async generation => { const result = await call("windows.deliveries.rework", reference(current)); if (generation === epoch.current) setRework(result); })}><RotateCcw size={16}/>{t("基于此版本准备返工")}</button></div><DeliveryManifestReview manifest={detail.manifest}/></> : current.status === "ready" ? <p>{t("正在核验交付版本明细…")}</p> : <p>{t("此记录没有完整封存。重新核验源目标后，可以创建新版本；历史请求不会自动重放。")}</p>}
        {exportPreview && <section className="goal-delivery-export" data-testid="delivery-export-review"><h4>{t("确认导出内容")}</h4><p>{t("将导出 {count} 个文件，共 {size}，包括产物、manifest.json、README.md 和 SHA256SUMS.txt。", {count: exportPreview.files.length, size: size(exportPreview.totalBytes)})}</p><p>{t("导出保留产物和用户编写的需求内容，可能含项目敏感信息。结构化来源不包含本机绝对路径、原始程序日志或账户资料。")}</p><code>{exportPreview.fingerprint}</code><details><summary>{t("查看精确导出路径")}</summary><ul>{exportPreview.files.map(file => <li key={file.path}><code>{file.path}</code><span>{size(file.bytes)}</span></li>)}</ul></details>
          <button className="primary" type="button" disabled={blocked || !exportRequest} data-testid="delivery-export-confirm" onClick={() => void perform(t("正在保存精确交付 ZIP…"), async generation => {
            const result = await call("windows.deliveries.export", exportRequest); if (generation !== epoch.current) return;
            if (!result || result.canceled || result.cancelled || result.saved === false) { setMessage(t("已取消导出")); return; }
            if (result.state !== "ready") { setError(result.issue ? t(result.issue) : t("导出尚未确认完成，请检查回执")); return; }
            setMessage(t("精确交付 ZIP 已保存并核对完整 SHA256")); setExportPreview(undefined); setExportRequest(undefined);
          })}><Download size={16}/>{t("选择新文件名并导出 ZIP")}</button></section>}
        {!!view?.exports.filter(record => record.deliveryId === current.id).length && <details className="goal-delivery-export-history"><summary>{t("导出回执")}</summary>{view.exports.filter(record => record.deliveryId === current.id).map(record => <article key={record.requestId}><strong>{record.state === "ready" ? t("已确认完整导出") : t("导出未确认完成")}</strong><code>{record.destination}</code>{record.sha256 && <code>{record.sha256}</code>}{record.issue && <p>{t(record.issue)}</p>}</article>)}</details>}
        {rework && <section className="goal-delivery-rework"><h4>{t("审阅返工来源")}</h4><p>{t("这份草稿仅引用历史版本。创建或修改工作目标后，仍需单独准备与运行；不会覆盖当前文件。")}</p><textarea readOnly value={rework.prompt} rows={9} aria-label={t("历史返工草稿")}/><div className="goal-delivery-actions"><CopyButton text={rework.prompt} label={t("复制返工草稿")}/>{onRework && <button type="button" disabled={blocked} onClick={() => void perform(t("正在打开返工草稿…"), async () => { await onRework(rework); })}>{t("将来源带入返工草稿")}</button>}</div></section>}
        {!!alternatives.length && <section className="goal-delivery-compare-form"><h4><GitCompareArrows size={16}/>{t("比较同一目标的历史版本")}</h4><label>{t("旧版本")}<select value={compareId} disabled={blocked} onChange={event => { setCompareId(event.target.value); setComparison(undefined); setDiff(undefined); }}><option value="">{t("选择比较版本")}</option>{alternatives.map(entry => <option key={entry.id} value={entry.id}>{entry.title} · {formatDate(entry.createdAt)}</option>)}</select></label><p>{t("当前选择为新版本；比较仅使用封存文件。")}</p>
          <button type="button" disabled={blocked || !compareId} data-testid="delivery-compare" onClick={() => void perform(t("正在比较交付版本…"), async generation => { const other = alternatives.find(value => value.id === compareId); if (!other) return; const result = await call("windows.deliveries.compare", {leftId: other.id, leftSha256: other.manifestSha256, rightId: current.id, rightSha256: current.manifestSha256}); if (generation === epoch.current) { setComparison(result); setDiff(undefined); } })}>{t("比较两个版本")}</button></section>}
        {comparison && <DeliveryComparisonView comparison={comparison} diff={diff} busy={blocked} onDiff={key => void perform(t("正在读取封存文本差异…"), async generation => { const other = entries.find(value => value.id === comparison.leftId); if (!other) return; const result = await call("windows.deliveries.diff", {leftId: other.id, leftSha256: other.manifestSha256, rightId: current.id, rightSha256: current.manifestSha256, artifactKey: key}); if (generation === epoch.current) setDiff(result); })}/>}
      </section>}
      {!preview && !current && <div className="goal-delivery-welcome"><Archive size={36}/><h3>{t("让接受的成果有一个固定版本")}</h3><p>{t("先核验并预览新的交付，或从历史中选择版本查看依据、导出和比较。")}</p><p>{t("封存不会替代人工接受，也不会启动模型任务。")}</p></div>}
    </div></div>
  </section>;
}
