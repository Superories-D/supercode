import React, { useEffect, useRef, useState } from "react";
import { ArrowRight, Check, CheckCircle2, CircleAlert, ClipboardCheck, FolderOpen, GitBranch, RefreshCw, ShieldCheck } from "lucide-react";
import type { WindowsProjectProfile, WindowsWorkItem } from "../shared/windows-workbench";
import { projectSetupRecordInputSchema, type ProjectSetupRecordInput, type ProjectAssessment, type ProjectSetupView } from "../shared/windows-project-assessment";
import { CopyButton } from "./CopyButton";
import { t, useI18n, formatDate, errorText } from "./i18n";
import "./windows-project-setup.css";

export function WindowsProjectSetup({ project, items, call, createWork, openWork, settings }: {
  project: WindowsProjectProfile; items: WindowsWorkItem[]; call: (name: string, args?: unknown) => Promise<any>;
  createWork: () => void; openWork: (id: string) => void; settings: (section: string) => void;
}) {
  useI18n(); const [view, setView] = useState<ProjectSetupView>(), [report, setReport] = useState<ProjectAssessment>();
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [firstWorkId, setFirstWorkId] = useState("");
  const live = useRef(true), lock = useRef(false), generation = useRef(0);
  const [pending, setPending] = useState<ProjectSetupRecordInput>();
  const recoveryKey = `relay.windows.project-setup.pending.${project.id}`;
  const record = view?.items.find(item => item.projectId === project.id);
  const run = async (fn: (current: () => boolean) => Promise<void>) => {
    if (lock.current) return; lock.current = true; const ticket = generation.current; setBusy(true); setError("");
    const current = () => live.current && generation.current === ticket;
    try { await fn(current); } catch (error) { if (current()) setError(errorText(error)); }
    finally { lock.current = false; if (live.current) setBusy(false); }
  };
  useEffect(() => {
    live.current = true; const ticket = ++generation.current; setReport(undefined); setFirstWorkId(""); setView(undefined); setPending(undefined); setError("");
    let restored: ProjectSetupRecordInput | undefined;
    try { const raw = localStorage.getItem(recoveryKey); if (raw) { const value = projectSetupRecordInputSchema.parse(JSON.parse(raw)); if (value.projectId !== project.id) throw Error("Project mismatch"); restored = value; setPending(value); setFirstWorkId(value.firstWorkId ?? ""); } }
    catch { setError(t("上次项目准备记录无法恢复，请保留原始草稿并检查。")); }
    void call("windows.projectSetup.read").then(value => { if (live.current && ticket === generation.current) { setView(value); if (!restored) setFirstWorkId(value.items.find((record: any) => record.projectId === project.id)?.firstWorkId ?? ""); } }).catch(error => { if (live.current && ticket === generation.current) setError(errorText(error)); });
    return () => { live.current = false; generation.current++; };
  }, [project.id]);
  const inspect = () => run(async current => { const value = await call("windows.projectSetup.inspect", project.id); if (current()) setReport(value); });
  const save = () => run(async current => {
    const command = pending ?? projectSetupRecordInputSchema.parse({ requestId: crypto.randomUUID(), revision: view!.revision, projectId: project.id, assessmentId: report!.id, ...(firstWorkId ? { firstWorkId } : {}) });
    localStorage.setItem(recoveryKey, JSON.stringify(command)); setPending(command);
    const value = await call("windows.projectSetup.record", command);
    localStorage.removeItem(recoveryKey); if (current()) { setPending(undefined); setView(value); }
  });
  const projectItems = items.filter(item => item.projectId === project.id && !item.archivedAt);
  return <section className="windows-project-setup" data-testid="windows-project-setup"><header><div><p className="wps-eyebrow">PROJECT READINESS</p><h2>{t("从项目准备到首个已接受成果")}</h2><p>{t("核对本机能力，建立工作目标，再用真实结果完成项目启用。")}</p></div><button className="wps-primary" disabled={busy} onClick={() => void inspect()}><RefreshCw size={16}/>{t(busy ? "正在检查项目…" : "检查当前项目")}</button></header>
    {error && <p className="wps-error" role="alert">{error}</p>}
    {pending && <section className="wps-confirm" role="status"><div><h3>{t("一条项目准备记录仍待确认")}</h3><p>{t("原请求和所选目标已保留。再次确认会查找同一次保存，不会重复记录完成。")}</p></div><button disabled={busy} onClick={() => void save()}>{t("继续核对原保存")}</button><button disabled={busy} onClick={() => void run(async current => { const value = await call("windows.projectSetup.read"); localStorage.removeItem(recoveryKey); if (current()) { setView(value); setPending(undefined); } })}>{t("读取记录并停止重试")}</button></section>}
    <div className="wps-route"><div data-done={true}><FolderOpen size={18}/><strong>{t("项目已定位")}</strong><span>{project.name}</span></div><div data-done={!!record?.assessment}><ShieldCheck size={18}/><strong>{t("检查执行条件")}</strong><span>{record?.assessment ? formatDate(record.assessment.at) : t("尚未确认准备检查")}</span></div><div data-done={!!record?.firstWorkId}><ClipboardCheck size={18}/><strong>{t("建立首个目标")}</strong><span>{record?.firstWorkId ? projectItems.find(item => item.id === record.firstWorkId)?.title || t("已关联工作目标") : t("目标与验收标准待准备")}</span></div><div data-done={record?.completion === "current"}><CheckCircle2 size={18}/><strong>{t("接受实际成果")}</strong><span>{record?.completedAt ? (record.completion === "current" ? formatDate(record.completedAt) : t(record.completion === "unavailable" ? "接受来源暂时无法读取" : "曾接受成果，当前版本需重新核对")) : t("完成回复之后仍需验收")}</span></div></div>
    <section className="wps-project"><div><span>{t("当前项目目录")}</span><code>{project.cwd}</code></div><CopyButton text={project.cwd} label={t("复制目录")}/><span className="wps-badge">{t(project.defaults.sandbox === "readOnly" ? "默认只读" : "允许在工作区内修改")}</span></section>
    {report ? <><div className="wps-report-heading"><h3>{t("本次准备检查")}</h3><span>{formatDate(report.checkedAt)}</span></div><div className="wps-checks">{report.checks.map(check => <article key={check.id} data-status={check.status}>{check.status === "passed" ? <CheckCircle2 size={20}/> : <CircleAlert size={20}/>}<div><strong>{t(check.title)}</strong><p>{t(check.detail)}</p>{check.action === "accounts" && check.status !== "passed" && <button onClick={() => settings("accounts")}>{t("检查模型账户")}<ArrowRight size={13}/></button>}{check.action === "runtime" && check.status !== "passed" && <button onClick={() => settings("advanced:settings")}>{t("检查运行时")}<ArrowRight size={13}/></button>}</div><span>{t(check.status === "passed" ? "已核对" : check.status === "blocked" ? "需要先解决" : check.status === "attention" ? "待确认" : "尚未确认")}</span></article>)}</div>
      {report.git && <section className="wps-baseline"><h3><GitBranch size={18}/>{t("本次读取的工作区基线")}</h3><div><span>{report.git.branch}</span><code>{report.git.head?.slice(0, 12) || t("尚无提交")}</code><span>{t("暂存 {staged} · 未暂存 {unstaged} · 未跟踪 {untracked} · 冲突 {conflicts}", report.git)}</span></div><p>{t("此记录用于准备与对照；工作文件变化后应重新检查。")}</p></section>}
      {report.scripts.length > 0 && <section className="wps-scripts"><h3>{t("项目声明的构建与测试入口")}</h3><p>{t("这些是项目文件中的声明。到验收执行台选择实际程序与参数后，才会产生运行证据。")}</p>{report.scripts.map(script => <div key={script.name}><strong>{script.name}</strong><code>{script.command}</code><CopyButton text={script.command} label={t("复制声明")}/></div>)}</section>}
      <section className="wps-confirm"><div><h3>{t("关联本项目的第一项工作")}</h3><p>{t("启用完成以目标接受记录为依据，未验收的工作会保留在进行中。")}</p></div><select disabled={busy || !!pending} aria-label={t("选择首个工作目标")} value={firstWorkId} onChange={event => setFirstWorkId(event.target.value)}><option value="">{t("稍后选择工作目标")}</option>{projectItems.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select><div><button disabled={busy || !!pending || !view || report.checks.some(check => check.status === "blocked")} className="wps-primary" onClick={() => void save()}><Check size={15}/>{t("保存检查与启用进度")}</button>{firstWorkId ? <button onClick={() => openWork(firstWorkId)}>{t("继续首个工作目标")}<ArrowRight size={15}/></button> : <button onClick={createWork}>{t("建立工作目标")}<ArrowRight size={15}/></button>}</div></section>
    </> : <div className="wps-empty"><ShieldCheck size={38}/><h3>{t("先把执行条件检查清楚")}</h3><p>{t("检查项目可访问性、写入能力、Git 基线、构建声明、CLI 和模型账户。结果会说明已确认与尚未确认的部分。")}</p><button disabled={busy} onClick={() => void inspect()}>{t("开始项目准备检查")}</button></div>}
  </section>;
}
