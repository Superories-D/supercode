import type { WindowsRecoveryView } from "../shared/windows-system";

export class WindowsRendererRecovery {
  private attempts: number[] = [];
  private pending?: Promise<WindowsRecoveryView>;
  private state: WindowsRecoveryView;
  constructor(private options: {
    reload: () => Promise<void>;
    closing: () => boolean;
    changed?: (state: WindowsRecoveryView) => void;
    now?: () => number;
    windowMs?: number;
    maxReloads?: number;
  }) { this.state = { state: "healthy", reloads: 0, updatedAt: this.now() }; }
  private now() { return (this.options.now || Date.now)(); }
  view(): WindowsRecoveryView {
    this.prune();
    return { ...this.state, reloads: this.attempts.length };
  }
  private prune() { this.attempts = this.attempts.filter(at => at > this.now() - (this.options.windowMs ?? 120_000)); }
  private publish(state: WindowsRecoveryView["state"], reason?: string) {
    this.state = { state, reloads: this.attempts.length, ...(reason ? { lastReason: reason } : {}), updatedAt: this.now() };
    try { this.options.changed?.(this.view()); } catch { /* A tray failure cannot block renderer recovery. */ }
  }
  unresponsive() {
    if (!this.options.closing() && !this.pending) this.publish("attention", "unresponsive");
    return this.view();
  }
  responsive() {
    if (!this.pending && this.state.lastReason === "unresponsive") this.publish("healthy", "responsive");
  }
  recover(reason: "crashed" | "unresponsive" | "manual"): Promise<WindowsRecoveryView> {
    if (this.options.closing()) return Promise.resolve(this.view());
    if (this.pending) return this.pending;
    this.prune();
    if (this.attempts.length >= (this.options.maxReloads ?? 3)) {
      this.publish("attention", "reload-limit");
      return Promise.resolve(this.view());
    }
    this.attempts.push(this.now());
    this.publish("recovering", reason);
    const task = Promise.resolve().then(async () => {
      if (this.options.closing()) { this.publish("attention", "shutdown"); return this.view(); }
      try {
        // Only the trusted local renderer is loaded. Scheduler, workers and IPC
        // server stay alive; no task submission or process restart occurs here.
        await this.options.reload();
        this.publish("healthy", reason);
      } catch {
        this.publish("attention", "reload-failed");
      }
      return this.view();
    }).finally(() => { this.pending = undefined; });
    this.pending = task;
    return task;
  }
}
