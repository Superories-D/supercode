import type { Snapshot } from "../shared/types";
import { dispatchHeld } from "../shared/dispatch";
import type { WindowsPresence } from "../shared/windows-system";

type PresenceSource = Pick<Snapshot, "jobs" | "approvals" | "dispatch">;
const activeStates = new Set(["preparing", "running", "pausing", "rotating", "watching"]);
export function windowsPresence(snapshot: PresenceSource): WindowsPresence {
  const tasks = snapshot.jobs;
  const live = new Set(tasks.filter(job => !["cancelled", "completed"].includes(job.state)).map(job => job.id));
  const attention = new Set(tasks.filter(job => job.state === "needs_attention" || !!job.delivery?.blockedCompletion).map(job => job.id));
  for (const approval of snapshot.approvals) if (live.has(approval.jobId)) attention.add(approval.jobId);
  const active = tasks.filter(job => activeStates.has(job.state)).length;
  const queued = tasks.filter(job => ["queued", "waiting"].includes(job.state)).length;
  const paused = tasks.filter(job => job.state === "paused" || (["queued", "waiting"].includes(job.state) && dispatchHeld(snapshot, job, "win32"))).length;
  const dispatchPaused = !!snapshot.dispatch?.paused;
  return { active, queued, paused, attention: attention.size, dispatchPaused,
    kind: attention.size ? "attention" : active ? "active" : paused || dispatchPaused ? "paused" : "idle" };
}
export interface TaskbarPresentation {
  progress: -1 | 2;
  mode: "none" | "indeterminate";
  overlay: "none" | "attention" | "paused";
  description: string;
}
export function windowsTaskbarPresentation(presence: WindowsPresence, enabled: boolean): TaskbarPresentation {
  if (!enabled) return { progress: -1, mode: "none", overlay: "none", description: "" };
  // There is no reliable percentage for an agent task. Use only an indeterminate
  // indicator for live work, and a separate labelled overlay for blocked work.
  return {
    progress: presence.active ? 2 : -1,
    mode: presence.active ? "indeterminate" : "none",
    overlay: presence.attention ? "attention" : presence.kind === "paused" ? "paused" : "none",
    description: presence.attention ? `${presence.attention} 个任务需要处理` : presence.kind === "paused" ? "新任务调度已暂停或任务已暂停" : "",
  };
}
export class WindowsTaskbar {
  private previous = "";
  constructor(private apply: (value: TaskbarPresentation) => void) {}
  update(presence: WindowsPresence, enabled: boolean) {
    const next = windowsTaskbarPresentation(presence, enabled), signature = JSON.stringify(next);
    if (signature === this.previous) return;
    this.apply(next);
    this.previous = signature;
  }
}
