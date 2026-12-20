import type { Account, Quota, WindowQuota } from "./types";

export interface QuotaWindowRow {
  kind: "fiveHour" | "weekly" | "other";
  window: WindowQuota | null;
  minutes?: number;
  absent?: boolean;
}
// primary/secondary are server slots, not fixed durations. Weekly-only plans
// can legitimately return their weekly window in primary.
export function quotaWindows(account: Pick<Account, "limitMode">, quota?: Quota): QuotaWindowRow[] {
  let fiveHour: WindowQuota | null = null, weekly: WindowQuota | null = null;
  const other: QuotaWindowRow[] = [];
  for (const [index, window] of [quota?.primary, quota?.secondary].entries()) {
    if (!window) continue;
    const duration = window.windowDurationMins;
    const kind = duration === 300 ? "fiveHour" : duration === 10080 ? "weekly"
      : duration != null ? "other"
      : account.limitMode === "weeklyOnly" ? "weekly" : index === 0 ? "fiveHour" : "weekly";
    if (kind === "fiveHour" && !fiveHour) fiveHour = window;
    else if (kind === "weekly" && !weekly) weekly = window;
    else other.push({ kind: "other", window, ...(duration != null ? { minutes: duration } : {}) });
  }
  return [
    { kind: "fiveHour", window: fiveHour, absent: !fiveHour && (account.limitMode === "weeklyOnly" || quota?.primary?.windowDurationMins === 10080 && !quota.secondary) },
    { kind: "weekly", window: weekly },
    ...other,
  ];
}
