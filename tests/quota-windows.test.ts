import { expect, it } from "vitest";
import { quotaWindows } from "../src/shared/quota-windows";
import { accountValue } from "../src/shared/account-value";
import { eligible, hasFiveHourQuota, pickAccount } from "../src/core/quota";
import type { Account, Quota } from "../src/shared/types";
const now = Date.now();
function account(id: string, minutes: number): Account {
  const quota: Quota = { limitId: "codex", primary: { usedPercent: 6, windowDurationMins: minutes, resetsAt: now + 86400000 }, secondary: null, reached: false, observedAt: now };
  return { id, identity: id, label: id, email: id, plan: "plus", enabled: true, status: "ready", quotas: { codex: quota }, blockedUntil: null, failureCount: 0 };
}
it("renders the reported weekly-only primary window as weekly with its real percentage and deadline", () => {
  const a = account("weekly", 10080); a.limitMode = "weeklyOnly";
  const rows = quotaWindows(a, a.quotas.codex);
  expect(rows[0]).toMatchObject({ kind: "fiveHour", absent: true, window: null });
  expect(rows[1]).toMatchObject({ kind: "weekly", window: { usedPercent: 6, resetsAt: now + 86400000 } });
  expect(hasFiveHourQuota(a)).toBe(false);
  expect(accountValue(a, "codex", now).factors.some(factor => factor.key === "weeklyOnly")).toBe(true);
  expect(eligible(a, "codex", now)).toBe(true);
  a.quotas.codex.primary!.usedPercent = 100;
  expect(eligible(a, "codex", now)).toBe(false);
});
it("picks usable accounts in fixed configured order regardless of weekly-only or sticky preference", () => {
  const weekly = account("weekly", 10080), five = account("five", 300);
  expect(pickAccount([weekly, five], 0, "codex", now, "smart", "", five.id)?.account.id).toBe("weekly");
  expect(pickAccount([weekly, five], 0, "codex", now, "roundRobin")?.account.id).toBe("weekly");
  weekly.quotas.codex.primary!.usedPercent = 100;
  expect(pickAccount([weekly, five], 0, "codex", now, "smart")?.account.id).toBe("five");
  weekly.quotas.codex.primary!.usedPercent = 0; weekly.quotas.codex.observedAt = now - 120001;
  expect(pickAccount([weekly, five], 0, "codex", now, "smart")?.account.id).toBe("five");
});
it("honors real server restrictions over manual metadata and does not invent absent quota", () => {
  const a = account("a", 300); a.limitMode = "weeklyOnly";
  expect(quotaWindows(a, a.quotas.codex)[0].absent).toBe(false);
  a.quotas.codex.primary = null;
  expect(eligible(a, "codex", now)).toBe(false);
});
