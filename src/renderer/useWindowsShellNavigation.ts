import { useCallback, useEffect, useRef, useState } from "react";
import type { Job, Snapshot } from "../shared/types";
import { windowsNavigationTargetSchema, type WindowsNavigationResolution, type WindowsNavigationTarget } from "../shared/windows-navigation";
import { workvisitTarget } from "../shared/windows-workviews";
import { useWindowsWorkviews } from "./useWindowsWorkviews";
import { errorText, t } from "./i18n";

export interface WindowsWorkspaceNavigationRequest { requestId: string; target: Exclude<WindowsNavigationTarget, { kind: "job" }>; }
export type WindowsWorkspaceExitGuard = () => Promise<boolean>;
interface PendingNavigation { id: string; target: WindowsNavigationTarget; resolve: () => void; reject: (cause: Error) => void; timer: ReturnType<typeof setTimeout>; }
interface ShellNavigationOptions {
  snapshot?: Snapshot; screen: string; manage: string; selected?: string;
  call: (name: string, args?: unknown) => Promise<any>;
  readSnapshot: () => Promise<Snapshot>; acceptSnapshot: (snapshot: Snapshot) => void;
  openWorkspace: () => void; selectJob: (job: Job) => void;
  onIssue: (message: string) => void;
}

/** The shell only acknowledges destinations after their actual React surface
 * commits. All successful visits share the durable workviews history. */
export function useWindowsShellNavigation(options: ShellNavigationOptions) {
  const current = useRef(options); current.current = options;
  const [request, setRequest] = useState<WindowsWorkspaceNavigationRequest>();
  const [pendingId, setPendingId] = useState("");
  const pending = useRef<PendingNavigation | undefined>(undefined), exitGuard = useRef<WindowsWorkspaceExitGuard | undefined>(undefined), guardBusy = useRef(false), historyBusy = useRef(false), alive = useRef(true);
  const history = useWindowsWorkviews(options.call, options.snapshot?.platform === "win32");
  const finish = useCallback((id: string, error?: Error) => {
    if (pending.current?.id !== id) return;
    const value = pending.current; pending.current = undefined; clearTimeout(value.timer);
    if (alive.current) setPendingId("");
    error ? value.reject(error) : value.resolve();
  }, []);
  useEffect(() => { alive.current = true; return () => { alive.current = false; if (pending.current) finish(pending.current.id, Error(t("窗口已离开，原导航没有记作打开。"))); }; }, [finish]);
  const registerGuard = useCallback((guard?: WindowsWorkspaceExitGuard) => { exitGuard.current = guard; }, []);
  const leave = useCallback(async (action: () => void): Promise<boolean> => {
    const state = current.current;
    if (state.snapshot?.platform === "win32" && state.screen === "workspace" && !state.manage) {
      if (guardBusy.current) return false;
      if (!exitGuard.current) throw Error(t("工作区尚未完成载入，请稍后再切换位置。"));
      guardBusy.current = true;
      try { if (!await exitGuard.current()) return false; } finally { guardBusy.current = false; }
    }
    action(); return true;
  }, []);
  const navigate = useCallback((raw: WindowsNavigationTarget): Promise<void> => {
    const target = windowsNavigationTargetSchema.parse(raw);
    if (current.current.snapshot?.platform !== "win32") return Promise.reject(Error(t("统一工作导航仅在 Windows 可用")));
    if (pending.current) finish(pending.current.id, Error(t("工作位置切换已被新的导航替代。")));
    return new Promise<void>((resolve, reject) => {
      const id = crypto.randomUUID(), timer = setTimeout(() => finish(id, Error(t("工作入口未能确认打开，请检查提示后重试。"))), 30000);
      pending.current = { id, target, resolve, reject, timer }; setPendingId(id);
      void (async () => {
        if (target.kind === "job") {
          let permitted = false;
          if (!await leave(() => { permitted = true; }) || !permitted) throw Error(t("已保留当前工作位置。"));
          if (pending.current?.id !== id) return;
          const source = await current.current.readSnapshot();
          if (pending.current?.id !== id) return;
          const job = source.jobs.find(value => value.id === target.jobId);
          if (!job) throw Error(t("原执行会话已不存在，请重新选择会话。"));
          current.current.acceptSnapshot(source); current.current.selectJob(job);
        } else {
          setRequest({ requestId: id, target }); current.current.openWorkspace();
        }
      })().catch(cause => finish(id, cause instanceof Error ? cause : Error(String(cause))));
    });
  }, [finish, leave]);
  useEffect(() => {
    const value = pending.current;
    if (!value || value.target.kind !== "job" || options.screen !== "chat" || options.manage || options.selected !== value.target.jobId) return;
    const jobId = value.target.jobId;
    if (!options.snapshot?.jobs.some(job => job.id === jobId)) { finish(value.id, Error(t("原执行会话已不存在，请重新选择会话。"))); return; }
    const frame = requestAnimationFrame(() => {
      if (pending.current?.id !== value.id) return;
      if (!document.querySelector(".agent-main")) { finish(value.id, Error(t("会话界面尚未确认显示，请重新定位。"))); return; }
      finish(value.id);
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingId, options.screen, options.manage, options.selected, options.snapshot, finish]);
  const handled = useCallback((id: string, result: "opened" | "cancelled" | "failed") => finish(id, result === "opened" ? undefined : Error(t(result === "cancelled" ? "已保留当前工作位置。" : "目标位置已经变化，请检查工作区提示。"))), [finish]);
  const navigateRecorded = async (target: WindowsNavigationTarget) => {
    const resolved = await options.call("windows.navigation.resolve", { target }) as WindowsNavigationResolution;
    await navigate(resolved.target);
    await history.waitForIdle(); const latest = await history.load();
    if (!latest || !await history.mutate("windows.workviews.navigator.visit", { target: resolved.target, label: t(resolved.title), detail: t(resolved.subtitle) })) current.current.onIssue(t("工作位置已打开，但统一位置历史尚未保存；可重试原记录请求。"));
  };
  const move = async (direction: -1 | 1) => {
    if (historyBusy.current) return; historyBusy.current = true;
    try {
      await history.waitForIdle(); const latest = await history.load(); if (!latest) throw Error(t("个人位置历史暂不可读取，请打开统一导航检查。"));
      const visit = latest.history[latest.historyIndex + direction]; if (!visit) return;
      const result = await options.call("windows.navigation.resolve", { target: workvisitTarget(visit) }) as WindowsNavigationResolution;
      await navigate(result.target);
      await history.waitForIdle(); await history.load();
      if (!await history.mutate("windows.workviews.history.move", { entryId: visit.id })) current.current.onIssue(t("工作位置已打开，但统一位置历史尚未保存；可重试原记录请求。"));
    } catch (cause) { current.current.onIssue(errorText(cause)); } finally { historyBusy.current = false; }
  };
  return { request, navigate, navigateRecorded, handled, leave, registerGuard, move, history,
    canBack: !!history.view && history.view.historyIndex > 0,
    canForward: !!history.view && history.view.historyIndex < history.view.history.length - 1 };
}
