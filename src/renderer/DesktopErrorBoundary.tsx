import React, { useEffect, useRef } from "react";
import { CircleHelp, RefreshCw, ShieldCheck, TriangleAlert } from "lucide-react";
import { formatDate, t, useI18n } from "./i18n";
import { WindowsSupportCenter } from "./WindowsSupportCenter";
import "./windows-settings.css";

type Call = (name: string, args?: unknown) => Promise<any>;
export interface DesktopIncident {
  code: string;
  kind: "Error" | "TypeError" | "RangeError" | "ReferenceError" | "SyntaxError" | "URIError" | "RenderError";
  at: number;
}

/** Raw messages/stacks can contain prompts or local paths; retain no such data. */
export function createDesktopIncident(error: unknown, now = Date.now()): DesktopIncident {
  let kind: DesktopIncident["kind"] = "RenderError";
  try {
    if (error instanceof Error && ["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError"].includes(error.name))
      kind = error.name as DesktopIncident["kind"];
  } catch { /* Even an unusual thrown value cannot break the recovery screen. */ }
  const at = Number.isFinite(now) && now >= 0 && now <= 8_640_000_000_000_000 ? Math.floor(now) : 0;
  return { code: `UI-${at.toString(36).toUpperCase()}`, kind, at };
}

export function DesktopRecoveryScreen({ incident, attempts, retry, support, children }: {
  incident: DesktopIncident;
  attempts: number;
  retry: () => void;
  support: () => void;
  children?: React.ReactNode;
}) {
  const { language } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [incident.code]);
  return <div className="desktop-shell desktop-recovery-shell" lang={language} data-color-scheme="dark" data-testid="desktop-recovery-screen">
    <main className="desktop-recovery-card">
      <div className="desktop-recovery-brand"><ShieldCheck size={19} /><span>Supercode</span></div>
      <section aria-labelledby="desktop-recovery-heading" role="alert">
        <TriangleAlert size={28} className="desktop-recovery-icon" />
        <h1 id="desktop-recovery-heading" tabIndex={-1} ref={heading}>{t("界面遇到了问题")}</h1>
        <p>{t("可以重新打开界面并读取当前状态。这个重试不会主动停止、继续或重新发送任务。")}</p>
        {attempts > 1 && <p className="desktop-recovery-note">{t("界面已重试 {count} 次。如果问题持续，可以先查看本机支持报告。", { count: attempts })}</p>}
      </section>
      <div className="windows-settings-actions">
        <button className="windows-settings-primary" data-testid="desktop-recovery-retry" onClick={retry}><RefreshCw size={15} />{t("重新打开界面")}</button>
        <button data-testid="desktop-recovery-support" onClick={support}><CircleHelp size={15} />{t("查看本机支持")}</button>
      </div>
      <dl className="desktop-recovery-details">
        <div><dt>{t("界面事件")}</dt><dd>{incident.code}</dd></div>
        <div><dt>{t("错误类型")}</dt><dd>{incident.kind}</dd></div>
        <div><dt>{t("发生时间")}</dt><dd>{formatDate(incident.at)}</dd></div>
      </dl>
      {children}
    </main>
  </div>;
}

interface BoundaryProps { children: React.ReactNode; call?: Call }
interface BoundaryState { incident?: DesktopIncident; attempts: number; showSupport: boolean }

/** Renderer recovery owns display state only. It never issues a task command. */
export class DesktopErrorBoundary extends React.Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { attempts: 0, showSupport: false };

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { incident: createDesktopIncident(error), showSupport: false };
  }

  private retry = () => {
    this.setState((state) => ({ incident: undefined, attempts: state.attempts + 1, showSupport: false }));
  };

  private call: Call = (name, args) => {
    if (this.props.call) return this.props.call(name, args);
    if (typeof window === "undefined" || !window.relay?.command)
      return Promise.reject(new Error(t("本机连接尚未就绪，请重新打开应用。")));
    return window.relay.command(name, args);
  };

  render() {
    const { incident, attempts, showSupport } = this.state;
    if (!incident) return <React.Fragment key={attempts}>{this.props.children}</React.Fragment>;
    return <DesktopRecoveryScreen incident={incident} attempts={attempts} retry={this.retry}
      support={() => this.setState({ showSupport: true })}>
      {showSupport && <SupportRenderBoundary><WindowsSupportCenter call={this.call} /></SupportRenderBoundary>}
    </DesktopRecoveryScreen>;
  }
}

/** A support-panel defect must still leave the top-level retry control usable. */
class SupportRenderBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    return this.state.failed
      ? <p className="desktop-recovery-note" role="status">{t("支持面板暂时无法显示，请使用上方的界面重试入口。")}</p>
      : this.props.children;
  }
}
