import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Clipboard, Download, FileText, FolderOpen, Info, LoaderCircle, RefreshCw, ShieldCheck } from "lucide-react";
import type { WindowsAbout, WindowsHealth, WindowsSystemView } from "../shared/windows-system";
import type { WindowsSupportPreview } from "../main/windows-support";
import { errorText, formatDate, t, useI18n } from "./i18n";
import "./windows-settings.css";

type Call = (name: string, args?: unknown) => Promise<any>;

export function windowsByteSize(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "—";
  if (value < 1024) return `${Math.floor(value)} B`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`;
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
  return `${(value / 1024 ** 3).toFixed(1)} GiB`;
}

export function windowsVersionText(about: WindowsAbout): string {
  return [
    `Supercode ${about.appVersion}`,
    `Source: ${about.sourceVersion}`,
    `Windows: ${about.osRelease} (${about.arch})`,
    `Electron: ${about.electron}; Chromium: ${about.chromium}; Node.js: ${about.node}`,
    `Mode: ${about.mode}`,
    ...(about.build ? [`Build: ${about.build.source}`, `Built: ${about.build.createdAt}`] : []),
  ].join("\n");
}

function installMode(mode: WindowsAbout["mode"]): string {
  return ({ installed: t("安装版"), portable: t("便携版"), unpacked: t("解压运行"), development: t("开发环境") })[mode];
}

export function WindowsAboutFacts({ about }: { about: WindowsAbout }) {
  useI18n();
  return <dl className="windows-about-facts">
    <div><dt>{t("应用版本")}</dt><dd>{about.appVersion}</dd></div>
    <div><dt>{t("源代码版本")}</dt><dd>{about.sourceVersion}</dd></div>
    <div><dt>{t("运行方式")}</dt><dd>{installMode(about.mode)}</dd></div>
    <div><dt>{t("操作系统")}</dt><dd>Windows {about.osRelease} · {about.arch}</dd></div>
    <div><dt>Electron</dt><dd>{about.electron}</dd></div>
    <div><dt>Chromium</dt><dd>{about.chromium}</dd></div>
    <div><dt>Node.js</dt><dd>{about.node}</dd></div>
    {about.build && <><div><dt>{t("构建时间")}</dt><dd>{formatDate(Date.parse(about.build.createdAt))}</dd></div>
      <div className="windows-about-fingerprint"><dt>{t("源码指纹")}</dt><dd><code>{about.build.source}</code></dd></div></>}
  </dl>;
}

export function WindowsHealthFacts({ health }: { health: WindowsHealth }) {
  useI18n();
  return <>
    <p className="windows-settings-caption">{t("检查时间：{time}", { time: formatDate(health.checkedAt) })}</p>
    <ul className="windows-health-checks">
      {health.checks.map((check) => <li key={check.id}>
        <span className={`windows-health-status ${check.status}`} aria-label={check.status === "ok" ? t("正常") : check.status === "warning" ? t("提示") : t("异常")}>
          {check.status === "ok" ? <Check size={15} /> : <Info size={15} />}
        </span><div><strong>{t(check.title)}</strong><p>{t(check.detail)}</p></div>
      </li>)}
    </ul>
    <dl className="windows-state-counts">
      <div><dt>{t("应用内存")}</dt><dd>{windowsByteSize(health.memory.processBytes)}</dd></div>
      <div><dt>{t("系统可用内存")}</dt><dd>{windowsByteSize(health.memory.freeSystemBytes)}</dd></div>
      <div><dt>{t("数据盘可用空间")}</dt><dd>{health.disk ? windowsByteSize(health.disk.availableBytes) : t("未知")}</dd></div>
    </dl>
  </>;
}

export function WindowsSupportReportPreview({ preview, now, busy, exportReport }: {
  preview: WindowsSupportPreview; now: number; busy: boolean; exportReport: () => void;
}) {
  useI18n();
  const expired = now >= preview.expiresAt;
  return <section className="windows-support-preview" aria-labelledby="windows-support-preview-heading">
    <h3 id="windows-support-preview-heading">{t("将导出的完整报告")}</h3>
    <p>{t("生成于 {time}，导出会保存下面这份预览。", { time: formatDate(preview.createdAt) })}</p>
    <pre tabIndex={0} role="region" aria-label={t("诊断报告预览")} data-testid="windows-support-report">{JSON.stringify(preview.report, null, 2)}</pre>
    {expired && <p className="windows-settings-error" role="status">{t("预览已过期，请重新生成后导出。")}</p>}
    <div className="windows-settings-actions"><button className="windows-settings-primary" data-testid="windows-support-export"
      disabled={busy || expired} onClick={exportReport}><Download size={15} />{t("导出这份报告")}</button></div>
  </section>;
}

export function WindowsLocalHelp({ navigate }: { navigate?: (tab: string) => void }) {
  useI18n();
  return <section className="windows-settings-card windows-local-help" aria-labelledby="windows-local-help-heading">
    <header><h2 id="windows-local-help-heading">{t("使用帮助")}</h2><span className="windows-settings-tag">{t("本机可用")}</span></header>
    <details><summary>{t("第一次开始任务")}</summary><p>{t("先添加项目和你有权使用的账户，在运行环境中确认 CLI 就绪，再打开新聊天输入目标。任务可以在同一条会话中继续。")}</p>
      {navigate && <button onClick={() => navigate("developer")}>{t("打开运行环境")}<ChevronRight size={14} /></button>}</details>
    <details><summary>{t("任务在等待额度或审批")}</summary><p>{t("等待额度时客户端会保留会话并继续核实账户。需要审批时，在任务的问题或审批面板处理；不要重复创建同一个任务。")}</p></details>
    <details><summary>{t("关闭窗口和退出应用")}</summary><p>{t("默认关闭窗口会留在托盘。要结束本次运行，请使用托盘退出，客户端会确认受管任务安全停止后关闭。")}</p>
      {navigate && <button onClick={() => navigate("general")}>{t("打开常规设置")}<ChevronRight size={14} /></button>}</details>
    <details><summary>{t("界面异常时如何恢复")}</summary><p>{t("优先使用界面的重试入口恢复显示，再检查任务状态。重复发送目标可能创建额外工作；需要排查时可以先预览并导出本机诊断报告。")}</p></details>
    <details><summary>{t("安装版与便携版的数据")}</summary><p>{t("默认情况下，安装版与便携版共用当前 Windows 用户的应用数据。外观方案适合迁移视觉设置，完整工作数据请保留现有数据目录。")}</p></details>
  </section>;
}

export function WindowsSupportCenter({ call, navigate }: { call: Call; navigate?: (tab: string) => void }) {
  useI18n();
  const caller = useRef(call); caller.current = call;
  const mounted = useRef(true);
  const active = useRef(false);
  const [view, setView] = useState<WindowsSystemView>();
  const [preview, setPreview] = useState<WindowsSupportPreview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(Date.now);
  const run = async (work: () => Promise<string | void>) => {
    if (active.current) return;
    active.current = true; setBusy(true); setError(""); setNotice("");
    try {
      const message = await work();
      if (mounted.current && message) setNotice(message);
    } catch (failure) { if (mounted.current) setError(errorText(failure)); }
    finally { active.current = false; if (mounted.current) { setBusy(false); setNow(Date.now()); } }
  };
  const read = () => run(async () => {
    const value = await caller.current("windows.system.read");
    if (mounted.current) setView(value);
  });
  useEffect(() => {
    mounted.current = true; void read();
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!preview) return;
    const delay = Math.max(0, Math.min(2 ** 31 - 1, preview.expiresAt - Date.now() + 1));
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [preview]);
  return <section className="windows-support-center" data-testid="windows-support-center" aria-busy={busy}>
    <div className="windows-settings-section-heading"><h1>{t("帮助与关于")}</h1><button className="windows-settings-refresh" disabled={busy}
      aria-label={t("刷新本机状态")} onClick={() => void read()}><RefreshCw size={16} /></button></div>
    <p className="settings-intro">{t("了解这个安装实例、检查运行条件，并生成你可以先查看的支持报告。")}</p>
    {busy && <p role="status" className="windows-settings-inline-status"><LoaderCircle size={14} className="spin" />{t("正在读取本机信息…")}</p>}
    {error && <p role="alert" className="windows-settings-error">{error}</p>}
    {notice && <p role="status" className="windows-settings-inline-status"><Check size={14} />{notice}</p>}
    {view && <>
      <section className="windows-settings-card" aria-labelledby="windows-about-heading">
        <header><h2 id="windows-about-heading"><Info size={17} />{t("关于 Supercode")}</h2><span className="windows-settings-tag">MIT</span></header>
        <WindowsAboutFacts about={view.about} />
        <div className="windows-settings-actions">
          <button disabled={busy} onClick={() => void run(async () => { await caller.current("clipboard.writeText", windowsVersionText(view.about)); return t("版本信息已复制"); })}><Clipboard size={14} />{t("复制版本信息")}</button>
          <button disabled={busy} onClick={() => void run(async () => { await caller.current("data.open"); })}><FolderOpen size={14} />{t("打开当前数据目录")}</button>
        </div>
      </section>
      <section className="windows-settings-card" aria-labelledby="windows-health-heading">
        <header><h2 id="windows-health-heading"><ShieldCheck size={17} />{t("本机运行检查")}</h2></header>
        <WindowsHealthFacts health={view.health} />
        <div className="windows-settings-actions"><button disabled={busy} onClick={() => void run(async () => {
          const health: WindowsHealth = await caller.current("windows.health.read");
          if (mounted.current) setView((current) => current && ({ ...current, health }));
          return t("本机运行状态已更新");
        })}><RefreshCw size={14} />{t("重新检查本机状态")}</button></div>
      </section>
    </>}
    <section className="windows-settings-card" aria-labelledby="windows-support-heading">
      <header><h2 id="windows-support-heading"><FileText size={17} />{t("支持报告")}</h2></header>
      <p>{t("报告包含版本、运行环境、资源用量和任务状态汇总。对话正文、账户身份、文件路径和原始日志不写入报告。")}</p>
      <p className="windows-settings-caption">{t("生成后先查看内容，导出只保存到你选择的本机文件，不会自动发送。")}</p>
      <div className="windows-settings-actions"><button disabled={busy} data-testid="windows-support-preview" onClick={() => void run(async () => {
        const value: WindowsSupportPreview = await caller.current("windows.support.preview");
        if (mounted.current) { setPreview(value); setNow(Date.now()); }
      })}><FileText size={15} />{preview ? t("重新生成诊断预览") : t("生成诊断预览")}</button></div>
      {preview && <WindowsSupportReportPreview preview={preview} now={now} busy={busy} exportReport={() => void run(async () => {
        const result = await caller.current("windows.support.export", { id: preview.id });
        if (result?.saved) return t("支持报告已导出");
      })} />}
    </section>
    <WindowsLocalHelp navigate={navigate} />
  </section>;
}
