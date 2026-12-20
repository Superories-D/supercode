import type { Snapshot } from "../shared/types";
import { windowsPresence } from "./windows-presence";
export type WindowsTrayAction = "open" | "attention" | "pause-dispatch" | "resume-dispatch";
type TraySource = Pick<Snapshot, "jobs" | "approvals" | "dispatch">;
export interface WindowsTrayItem { action?: WindowsTrayAction; label: string; enabled: boolean }
export function windowsTrayItems(snapshot: TraySource, closing: boolean, busy: boolean, text: (value: string) => string): WindowsTrayItem[] {
  const presence = windowsPresence(snapshot);
  return [
    { action: "open", label: text("打开 Supercode"), enabled: true },
    { label: `${text("运行中")} ${presence.active} · ${text("排队中")} ${presence.queued} · ${text("需要处理")} ${presence.attention}`, enabled: false },
    { action: "attention", label: text("打开需要处理的任务"), enabled: presence.attention > 0 && !closing },
    { action: presence.dispatchPaused ? "resume-dispatch" : "pause-dispatch", label: text(presence.dispatchPaused ? "恢复新任务调度" : "暂停新任务调度"), enabled: !closing && !busy },
  ];
}
export class WindowsTrayActions {
  private inFlight?: Promise<void>;
  constructor(private options: {
    snapshot: () => TraySource; closing: () => boolean;
    dispatch: (paused: boolean) => Promise<unknown>;
    open: (id?: string) => void;
    changed?: () => void;
  }) {}
  get busy() { return !!this.inFlight; }
  execute(action: WindowsTrayAction): Promise<void> {
    if (action === "open") { this.options.open(); return Promise.resolve(); }
    if (this.options.closing()) return Promise.reject(Error("应用正在安全退出"));
    if (action === "attention") {
      // Resolve at click time: menu snapshots can outlive an approval or a task.
      const snapshot = this.options.snapshot();
      const pending = new Set(snapshot.approvals.map(approval => approval.jobId));
      const job = snapshot.jobs.find(item => !["cancelled", "completed"].includes(item.state) && pending.has(item.id)) ||
        snapshot.jobs.find(item => item.state === "needs_attention" || !!item.delivery?.blockedCompletion);
      this.options.open(job?.id);
      return Promise.resolve();
    }
    if (this.inFlight) return this.inFlight;
    // An explicit desired state cannot accidentally invert a change made from
    // another window. Scheduler.dispatch durably saves its normal admission gate.
    const task = Promise.resolve().then(() => {
      if (this.options.closing()) throw Error("应用正在安全退出");
      return this.options.dispatch(action === "pause-dispatch");
    }).then(() => {}).finally(() => { this.inFlight = undefined; this.options.changed?.(); });
    this.inFlight = task;
    this.options.changed?.();
    return task;
  }
}
