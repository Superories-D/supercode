import { redact } from "../core/redact";
import type { WindowsShutdownView } from "../shared/windows-system";
export interface WindowsShutdownStep { id: string; run: () => Promise<unknown> }
export class WindowsShutdown {
  private state: WindowsShutdownView = { state: "idle", completed: [] };
  private pending?: Promise<void>;
  constructor(private changed?: (value: WindowsShutdownView) => void, private now = Date.now) {}
  view(): WindowsShutdownView { return structuredClone(this.state); }
  private publish() { try { this.changed?.(this.view()); } catch { /* UI failure must not interrupt safe process teardown. */ } }
  run(steps: WindowsShutdownStep[]): Promise<void> {
    if (this.pending) return this.pending;
    if (new Set(steps.map(step => step.id)).size !== steps.length) return Promise.reject(Error("Shutdown step identifiers must be unique"));
    this.state = { state: "running", completed: [], startedAt: this.now() };
    this.publish();
    const task = Promise.resolve().then(async () => {
      for (const step of steps) {
        this.state.current = step.id; this.publish();
        try {
          // No deadline ever skips or kills a worker. A slow step remains visible
          // until its service has confirmed safe completion or returned an error.
          await step.run();
          this.state.completed.push(step.id);
        } catch (error) {
          this.state = { ...this.state, state: "failed", failed: step.id, issue: redact(error instanceof Error ? error.message : error, 2000) };
          this.publish();
          throw error;
        }
      }
      this.state = { state: "complete", completed: [...this.state.completed], startedAt: this.state.startedAt };
      this.publish();
    }).finally(() => { this.pending = undefined; });
    this.pending = task;
    return task;
  }
}
