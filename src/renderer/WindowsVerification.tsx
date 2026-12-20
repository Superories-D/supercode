import React, { useEffect, useRef, useState } from "react";
import { t, useI18n, errorText } from "./i18n";
import { verificationFinished, verificationOutput, verificationStatusLabels,
  type VerificationRecipeInput, type VerificationRecord, type VerificationPreview, type VerificationView, type VerificationComparison,
} from "../shared/windows-verification";
import "./windows-verification.css";

type Call = (name: string, args?: unknown) => Promise<any>;
export interface WindowsVerificationProps {
  call: Call; cwd: string; workId?: string; runId?: string; sourceFingerprint?: string; sourcePaths?: string[];
  onRepair?: (text: string) => void; onChanged?: () => void | Promise<void>;
}
export function defaultVerificationRecipe(cwd: string, sourcePaths: string[] = []): VerificationRecipeInput {
  return {name: "", executable: "", args: [], cwd, expectedExitCode: 0, timeoutMs: 120000, sourcePaths};
}
function date(value?: number) { return value ? new Date(value).toLocaleString() : "—"; }
const sourceLabels = {current: "源文件未变化", changed: "源文件或目标已变化", untracked: "未指定源文件，无法判断证据是否过期", unverified: "源文件暂无法复核"};
export function VerificationCommandPreview({preview}: {preview: VerificationPreview}) {
  useI18n();
  return <section className="verification-command" aria-label={t("验收运行预览")} data-testid="verification-command-preview">
    <h4>{t("验收运行预览")}</h4>
    <dl><dt>{t("实际程序")}</dt><dd><code>{preview.recipe.executable}</code></dd>
      <dt>{t("结构化参数")}</dt><dd><pre>{JSON.stringify(preview.recipe.args, null, 2)}</pre></dd>
      <dt>{t("实际工作目录")}</dt><dd><code>{preview.recipe.cwd}</code></dd>
      <dt>{t("预期退出码")}</dt><dd>{preview.recipe.expectedExitCode}</dd>
      <dt>{t("超时上限（秒）")}</dt><dd>{preview.recipe.timeoutMs / 1000}</dd>
      <dt>{t("程序 SHA256")}</dt><dd><code>{preview.executableSha256}</code></dd>
      <dt>{t("源文件快照 SHA256")}</dt><dd><code>{preview.source.fingerprint}</code></dd>
      <dt>{t("预览有效期")}</dt><dd>{date(preview.expiresAt)}</dd></dl>
    <p>{t("请检查程序、每个参数及目录后明确运行。程序可以修改此项目；不会通过命令行外壳解释参数。")}</p>
    {!preview.source.files.length && <p className="verification-warning">{t(sourceLabels.untracked)}</p>}
  </section>;
}
export function VerificationEvidence({record, comparison}: {record: VerificationRecord; comparison?: VerificationComparison}) {
  useI18n();
  return <section className="verification-evidence" data-testid="verification-evidence" aria-label={t("验收执行证据")}>
    <div className="verification-status" data-state={record.status}><strong>{t(verificationStatusLabels[record.status])}</strong>
      <span>{record.recipe.name}</span></div>
    <p>{t("退出码符合预期仅代表此配方执行通过，仍需在工作目标中进行人工审阅与接受。")}</p>
    <dl className="verification-facts"><dt>{t("实际退出码")}</dt><dd>{record.exitCode === undefined || record.exitCode === null ? "—" : record.exitCode}</dd>
      <dt>{t("进程信号")}</dt><dd>{record.signal ?? "—"}</dd><dt>{t("预期退出码")}</dt><dd>{record.recipe.expectedExitCode}</dd>
      <dt>{t("开始时间")}</dt><dd>{date(record.startedAt ?? record.createdAt)}</dd><dt>{t("结束时间")}</dt><dd>{date(record.finishedAt)}</dd>
      <dt>{t("已超时")}</dt><dd>{record.timedOut ? t("是") : t("否")}</dd><dt>{t("已取消")}</dt><dd>{record.cancelled ? t("是") : t("否")}</dd>
      <dt>{t("输出已完整结束")}</dt><dd>{record.outputComplete ? t("是") : t("否")}</dd>
      <dt>{t("完成时的源文件")}</dt><dd>{record.sourceAfter ? t(sourceLabels[record.sourceAfter.status]) : t("等待执行结束")}</dd></dl>
    {record.issue && <p role="alert" className="verification-error">{errorText(record.issue)}</p>}
    {comparison && <div className="verification-freshness" data-current={comparison.status === "current"} role="status">
      <strong>{t(sourceLabels[comparison.status])}</strong><small>{date(comparison.checkedAt)}</small>
      {!!comparison.changedPaths.length && <ul>{comparison.changedPaths.map(file => <li key={file}><code>{file}</code></li>)}</ul>}
      {comparison.issue && <p>{errorText(comparison.issue)}</p>}</div>}
    <div className="verification-streams">{(["stdout", "stderr"] as const).map(channel => <section key={channel}>
      <h5>{channel} <small>{record[channel].bytes.toLocaleString()} {t("字节")}</small></h5>
      <pre aria-label={channel}>{verificationOutput(record[channel]) || t("尚无输出")}</pre>
      <small>SHA256 <code>{record[channel].sha256}</code></small>
      {record[channel].truncated && <p>{t("仅保留输出开头与结尾；SHA256 覆盖本次观察到的全部原始输出字节。")}</p>}</section>)}</div>
    <details><summary>{t("查看完整证据记录")}</summary><pre>{JSON.stringify(record, null, 2)}</pre></details>
    {record.evidenceSha256 && <p className="verification-digest">{t("证据 SHA256")} <code>{record.evidenceSha256}</code></p>}
  </section>;
}

export function WindowsVerification({call, cwd, workId, runId, sourceFingerprint, sourcePaths = [], onRepair, onChanged}: WindowsVerificationProps) {
  useI18n();
  const [view, setView] = useState<VerificationView>();
  const [form, setForm] = useState(() => defaultVerificationRecipe(cwd, sourcePaths));
  const [sourceText, setSourceText] = useState(sourcePaths.join("\n"));
  const [recipeId, setRecipeId] = useState("");
  const [preview, setPreview] = useState<VerificationPreview>();
  const [selected, setSelected] = useState("");
  const [record, setRecord] = useState<VerificationRecord>();
  const [comparison, setComparison] = useState<VerificationComparison>();
  const [repair, setRepair] = useState("");
  const [busy, setBusy] = useState(""); const [error, setError] = useState(""); const [message, setMessage] = useState("");
  const [historyLimit, setHistoryLimit] = useState(20);
  const lock = useRef<number | undefined>(undefined), generation = useRef(0), selectedRef = useRef("");
  selectedRef.current = selected;
  const association = workId ? {workId, ...(runId ? {runId} : {}), ...(sourceFingerprint ? {sourceFingerprint} : {})} : undefined;
  const filter = {...(workId ? {workId} : {}), ...(runId ? {runId} : {})};
  async function request(name: string, args?: unknown) {
    const epoch = generation.current; const result = await call(name, args);
    if (epoch !== generation.current) throw Error("验收工作目标已变化");
    return result;
  }
  async function refresh(epoch = generation.current) {
    const next = await call("windows.verification.read", filter) as VerificationView;
    if (epoch !== generation.current) return;
    setView(next);
    const id = selectedRef.current || next.runs[0]?.id;
    if (id && next.runs.some(run => run.id === id)) {
      const detail = await call("windows.verification.detail", {id});
      if (epoch === generation.current) { setSelected(id); selectedRef.current = id; setRecord(detail); }
    }
  }
  useEffect(() => {
    const epoch = ++generation.current; let alive = true, polling = false;
    selectedRef.current = ""; setSelected(""); setRecord(undefined); setPreview(undefined); setComparison(undefined); setRepair("");
    setForm(defaultVerificationRecipe(cwd, sourcePaths)); setSourceText(sourcePaths.join("\n")); setRecipeId(""); setError(""); setMessage(""); setView(undefined); setBusy("");
    const poll = async () => {
      if (polling || !alive) return; polling = true;
      try { await refresh(epoch); } catch (error) { if (alive && epoch === generation.current) setError(errorText(error)); }
      finally { polling = false; }
    };
    void poll(); const timer = setInterval(() => { void poll(); }, 1200);
    return () => { alive = false; clearInterval(timer); ++generation.current; };
  }, [cwd, workId, runId, sourceFingerprint]);
  async function act(label: string, action: () => Promise<void>) {
    const epoch = generation.current; if (lock.current === epoch) return; lock.current = epoch; setBusy(label); setError(""); setMessage("");
    try { await action(); if (epoch === generation.current) { await refresh(epoch); await onChanged?.(); } }
    catch (error) { if (epoch === generation.current) setError(errorText(error)); }
    finally { if (lock.current === epoch) lock.current = undefined; if (epoch === generation.current) setBusy(""); }
  }
  function update(patch: Partial<VerificationRecipeInput>) { setForm(old => ({...old, ...patch})); setPreview(undefined); }
  function currentRecipe() { return {...form, cwd, sourcePaths: sourceText.split(/\r?\n/).map(value => value.trim()).filter(Boolean)}; }
  function loadRecipe(next: VerificationRecipeInput, id = "") {
    setForm({...next, cwd}); setSourceText(next.sourcePaths.join("\n")); setRecipeId(id); setPreview(undefined); setRepair(""); setMessage("");
  }
  async function choose(id: string) {
    selectedRef.current = id; setSelected(id); setRecord(undefined); setComparison(undefined); setRepair("");
    const epoch = generation.current;
    try { const next = await call("windows.verification.detail", {id}); if (epoch === generation.current && selectedRef.current === id) setRecord(next); }
    catch (error) { if (epoch === generation.current) setError(errorText(error)); }
  }
  const running = record && ["starting", "running", "stopping"].includes(record.status);
  const sealed = record && verificationFinished(record.status) && !!record.evidenceSha256;
  return <section className="windows-verification" data-testid="windows-verification" aria-label={t("真实验收执行台")} aria-busy={!!busy}>
    <header><div><h3>{t("真实验收执行台")}</h3><p>{t("把测试、构建或检查程序的真实结果，作为本次工作的可复核证据。")}</p></div>
      <button type="button" disabled={!!busy} onClick={() => void act("refresh", async () => { await refresh(); })}>{t("刷新")}</button></header>
    {error && <p className="verification-error" role="alert">{error}</p>}
    {message && <p className="verification-notice" role="status">{message}</p>}
    {!!view?.issues.length && <div className="verification-error" role="alert">{view.issues.map(issue => <p key={issue}>{errorText(issue)}</p>)}</div>}
    {view && !view.dispatchReady && <section className="verification-error" aria-label={t("验收启动恢复")}>
      <h4>{t("验收进程归属尚未确认，新的任务调度已暂停")}</h4>
      <p>{t("其他项目只有在未知进程域排除，且已知验收项目重新隔离后才可继续调度。原记录和回执会保留。")}</p>
      {view.recoveryDomains?.map(domain => <div key={domain.id}>
        <p><code>{domain.id}</code> · {domain.directory}</p><p>{errorText(domain.issue)}</p>
        <button type="button" disabled={!!busy} data-testid="verification-recover-domain" onClick={() => void act("recover-domain", async () => {
          await request("windows.verification.recover", {id: domain.id}); setMessage(t("已重新检查残留进程域"));
        })}>{t("核对原始归属并停止此进程域")}</button>
      </div>)}
      <button type="button" disabled={!!busy} data-testid="verification-rescan" onClick={() => void act("rescan", async () => {
        await request("windows.verification.rescan");
      })}>{t("重新检查进程域与项目隔离")}</button>
    </section>}
    {!view && !error && <p role="status">{t("正在读取验收记录…")}</p>}
    <form className="verification-form" onSubmit={event => { event.preventDefault(); void act("preview", async () => {
      const result = await request("windows.verification.preview", {recipe: currentRecipe(), ...(association ? {association} : {})}); setPreview(result);
    }); }}>
      <div className="verification-recipe-picker"><label>{t("保存的验收配方")}<select value={recipeId} disabled={!!busy} onChange={event => {
        const next = view?.recipes.recipes.find(item => item.id === event.target.value);
        next ? loadRecipe(next, next.id) : loadRecipe(defaultVerificationRecipe(cwd, sourcePaths));
      }}><option value="">{t("新配方")}</option>{view?.recipes.recipes.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <button type="button" disabled={!!busy || !view} onClick={() => void act("save", async () => {
          const next = await request("windows.verification.recipe.save", {revision: view!.recipes.revision, ...(recipeId ? {id: recipeId} : {}), recipe: currentRecipe()});
          if (!recipeId) setRecipeId(next.recipes.at(-1)?.id || ""); setMessage(t("验收配方已保存"));
        })}>{t("保存配方")}</button>
        {recipeId && <button type="button" disabled={!!busy || !view} onClick={() => void act("remove", async () => {
          await request("windows.verification.recipe.remove", {id: recipeId, revision: view!.recipes.revision}); setRecipeId(""); setMessage(t("验收配方已移除"));
        })}>{t("移除配方")}</button>}</div>
      <div className="verification-fields"><label>{t("配方名称")}<input required maxLength={160} value={form.name} disabled={!!busy} onChange={event => update({name: event.target.value})}/></label>
        <label>{t("真实程序（.exe）")}<input required spellCheck={false} value={form.executable} maxLength={32700} disabled={!!busy}
          placeholder="C:\Program Files\nodejs\node.exe" onChange={event => update({executable: event.target.value})}/></label>
        <label>{t("项目工作目录")}<input readOnly value={cwd} spellCheck={false}/></label>
        <label>{t("预期退出码")}<input type="number" required min={-2147483648} max={4294967295} value={form.expectedExitCode} disabled={!!busy}
          onChange={event => update({expectedExitCode: Number(event.target.value)})}/></label>
        <label>{t("超时上限（秒）")}<input type="number" required min={1} max={3600} value={form.timeoutMs / 1000} disabled={!!busy}
          onChange={event => update({timeoutMs: Math.round(Number(event.target.value) * 1000)})}/></label></div>
      <fieldset disabled={!!busy}><legend>{t("结构化参数")}</legend><p>{t("每行是一个独立参数，保留空格、引号和空参数。不要在参数外添加命令行引号。")}</p>
        {form.args.map((argument, index) => <div className="verification-argument" key={index}>
          <label><span>{t("参数 {index}", {index: index + 1})}</span><input value={argument} maxLength={8192} spellCheck={false}
            onChange={event => update({args: form.args.map((old, n) => n === index ? event.target.value : old)})}/></label>
          <button type="button" aria-label={t("移除参数 {index}", {index: index + 1})} onClick={() => update({args: form.args.filter((_, n) => n !== index)})}>{t("移除")}</button>
        </div>)}<button type="button" disabled={form.args.length >= 128} onClick={() => update({args: [...form.args, ""]})}>{t("添加参数")}</button>
      </fieldset>
      <label>{t("源文件路径（每行一个，相对于项目）")}<textarea value={sourceText} rows={3} spellCheck={false} disabled={!!busy}
        onChange={event => { setSourceText(event.target.value); setPreview(undefined); }} placeholder="src/main.ts&#10;package.json"/></label>
      <small>{t("执行前后会计算这些文件的 SHA256；再次复核可识别代码变化造成的旧证据。每个文件上限 32 MiB，总量 128 MiB。")}</small>
      <div className="verification-actions"><button type="submit" className="primary" data-testid="verification-preview" disabled={!!busy || !view || !view.dispatchReady || !!view.issues.length}>{busy === "preview" ? t("正在检查程序与源文件…") : t("预览本次验收")}</button>
        {view?.activeId && <span role="status">{t("当前已有验收程序执行，新执行会等待用户重新确认。")}</span>}</div>
    </form>
    {preview && <><VerificationCommandPreview preview={preview}/><div className="verification-actions">
      <button type="button" className="primary" data-testid="verification-start" disabled={!!busy || !view?.dispatchReady || !!view.activeId || Date.now() >= preview.expiresAt}
        onClick={() => void act("start", async () => {
          const next = await request("windows.verification.start", {previewId: preview.id, fingerprint: preview.fingerprint});
          selectedRef.current = next.id; setSelected(next.id); setRecord(next); setComparison(undefined); setPreview(undefined); setRepair("");
        })}>{t("明确运行此程序")}</button><button type="button" disabled={!!busy} onClick={() => setPreview(undefined)}>{t("取消预览")}</button>
    </div></>}
    <div className="verification-history"><h4>{t("验收执行历史")}</h4>
      {!view?.runs.length && <p>{t("尚无验收执行记录。预览后明确运行，才会启动程序。")}</p>}
      {!!view?.runs.length && <ul>{view.runs.slice(0, historyLimit).map(item => <li key={item.id}>
        <button type="button" aria-pressed={selected === item.id} data-state={item.status} onClick={() => void choose(item.id)}>
          <strong>{item.recipe.name}</strong><span>{t(verificationStatusLabels[item.status])}</span><small>{date(item.createdAt)}</small>
          {item.integrity === "invalid" && <em>{t("证据完整性检查失败")}</em>}</button>
      </li>)}</ul>}
      {view && view.runs.length > historyLimit && <button type="button" onClick={() => setHistoryLimit(old => old + 20)}>{t("显示更多")}</button>}
    </div>
    {record && <><div className="verification-actions">
      {running && <button type="button" disabled={!!busy || record.status === "stopping"} data-testid="verification-cancel"
        onClick={() => void act("cancel", async () => { await request("windows.verification.cancel", {id: record.id}); })}>{t("取消本次验收")}</button>}
      {record.status === "recoveryRequired" && <button type="button" disabled={!!busy} onClick={() => void act("recover", async () => { await request("windows.verification.recover", {id: record.id}); })}>{t("确认并停止残留验收进程")}</button>}
      {sealed && <><button type="button" disabled={!!busy} onClick={() => void act("compare", async () => { setComparison(await request("windows.verification.compare", {id: record.id})); })}>{t("复核证据是否过期")}</button>
        <button type="button" disabled={!!busy} onClick={() => loadRecipe(record.recipe)}>{t("沿用配方重新预览")}</button>
        {["failed", "timedOut"].includes(record.status) && <button type="button" disabled={!!busy} data-testid="verification-repair" onClick={() => void act("repair", async () => {
          setRepair(await request("windows.verification.repair", {id: record.id, evidenceSha256: record.evidenceSha256}));
        })}>{t("生成修复提示")}</button>}
        <button type="button" disabled={!!busy} data-testid="verification-export" onClick={() => void act("export", async () => {
          const result = await request("windows.verification.export", {id: record.id, evidenceSha256: record.evidenceSha256}); if (result?.saved) setMessage(t("验收证据已保存"));
        })}>{t("导出已查看的证据")}</button></>}
    </div><VerificationEvidence record={record} comparison={comparison}/>
      {sealed && <p className="verification-export-notice">{t("导出包含程序参数、项目路径和所显示的输出，可能含项目敏感信息。请先查看证据记录再选择保存位置。")}</p>}
    </>}
    {repair && <section className="verification-repair"><h4>{t("修复提示预览")}</h4><textarea readOnly value={repair} rows={10} aria-label={t("修复提示预览")}/>
      <p>{t("此提示不会自动发送给模型，也不会自动重跑验收。")}</p>
      {onRepair && <button type="button" disabled={!!busy} onClick={() => { onRepair(repair); setMessage(t("修复提示已加入草稿，请检查后发送")); }}>{t("加入修复草稿")}</button>}
    </section>}
  </section>;
}
