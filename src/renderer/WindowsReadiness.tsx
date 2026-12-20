import React, { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, CircleAlert, RefreshCw } from "lucide-react";
import type { CliSetupState } from "../shared/cli-setup";
import type { Snapshot } from "../shared/types";
import type { Project } from "../core/desktop";
import { errorText, t, useI18n } from "./i18n";
import { workspaceReadiness } from "./windows-workspace";

export function WindowsReadiness({ snapshot, projects, call, settings, addProject, newChat }: {
  snapshot: Snapshot;
  projects: Project[];
  call: (name: string, args?: unknown) => Promise<any>;
  settings: (section: string) => void;
  addProject: () => void;
  newChat: () => void;
}) {
  useI18n();
  const [cli, setCli] = useState<CliSetupState>();
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<boolean>();
  const [checking, setChecking] = useState(false);
  const currentCall = useRef(call);
  currentCall.current = call;
  const refresh = useRef<() => void>(() => {});
  useEffect(() => {
    let alive = true, pending = false;
    const read = async () => {
      if (pending) return;
      pending = true;
      if (alive) setChecking(true);
      try {
        const value = await currentCall.current("cli.status") as CliSetupState;
        if (!value || !["checking", "downloading", "installing", "verifying", "ready", "error"].includes(value.phase)) throw new Error(t("CLI 状态暂不可读取"));
        if (alive) { setCli(value); setError(""); }
      } catch (cause) {
        if (alive) { setCli(undefined); setError(errorText(cause)); }
      } finally {
        pending = false;
        if (alive) setChecking(false);
      }
    };
    refresh.current = () => { void read(); };
    void read();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void read(); }, 5000);
    const focus = () => { void read(); };
    window.addEventListener("focus", focus);
    return () => { alive = false; clearInterval(timer); window.removeEventListener("focus", focus); refresh.current = () => {}; };
  }, []);
  const steps = workspaceReadiness(snapshot, projects, cli);
  const complete = steps.filter(step => step.complete).length;
  const open = expanded ?? complete !== steps.length;
  return <section className="ww-readiness" aria-label={t("开始使用检查清单")}>
    <header><button className="ww-readiness-toggle" aria-expanded={open} aria-controls="ww-readiness-steps" onClick={() => setExpanded(!open)}><span className="ww-readiness-progress">{complete}/{steps.length}</span><span><strong>{t(complete === steps.length ? "工作环境已就绪" : "准备你的工作空间")}</strong><small>{t("根据本机实际状态更新，打开下一步不会自动发送任务。")}</small></span><ChevronDown size={16} className={open ? "expanded" : ""}/></button><button aria-label={t("刷新准备状态")} title={t("刷新准备状态")} disabled={checking} onClick={() => refresh.current()}><RefreshCw size={15} className={checking ? "spin" : ""}/></button></header>
    {open && <div id="ww-readiness-steps" className="ww-readiness-steps">{steps.map((step, index) => <button key={step.id} onClick={() => step.id === "cli" ? settings("developer") : step.id === "accounts" ? settings("accounts") : step.id === "project" ? addProject() : newChat()}>
      <span className={`ww-step-number ${step.complete ? "complete" : step.attention ? "attention" : ""}`}>{step.complete ? <Check size={14}/> : step.attention ? <CircleAlert size={14}/> : index + 1}</span><span><strong>{t(step.label)}</strong><small>{t(step.detail)}</small>{step.id === "cli" && cli?.phase === "ready" && cli.version && <small>{cli.version}</small>}</span>
    </button>)}</div>}
    {error && <p className="ww-readiness-error" role="status">{t("CLI 状态暂不可读取")}: {error}</p>}
  </section>;
}
