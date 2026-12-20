import { describe, it, expect } from "vitest";
import {
  eligible,
  errorKind,
  hasMeaningfulQuotaRecovery,
  hasModelQuotaFailure,
  isExhausted,
  isQuotaNotice,
  nextWake,
  parseQuotas,
  pickAccount,
  reconcileModelQuotaFailures,
  recordModelQuotaFailure,
  resetDeadline,
} from "../src/core/quota";
import { recordProviderOutcome } from "../src/core/provider-routing";
import type { Account, Job, Quota } from "../src/shared/types";
const now = 1_800_000_000_000;
const q = (primary = 20, secondary = 40): Quota => ({
  limitId: "codex",
  primary: {
    usedPercent: primary,
    windowDurationMins: 300,
    resetsAt: now + 5000,
  },
  secondary: {
    usedPercent: secondary,
    windowDurationMins: 10080,
    resetsAt: now + 50000,
  },
  observedAt: now,
  reached: false,
});
const account = (id: string, quota = q()): Account => ({
  id,
  identity: id,
  label: id,
  email: id,
  plan: "plus",
  enabled: true,
  status: "ready",
  quotas: { codex: quota },
  blockedUntil: null,
  failureCount: 0,
});
describe("quota selection", () => {
  it("retains the legacy quota when the per-limit map is empty", () => {
    const quota = parseQuotas(
      {
        rateLimits: { primary: { usedPercent: 100 } },
        rateLimitsByLimitId: {},
      },
      now,
    ).codex;
    expect(isExhausted(quota)).toBe(true);
  });
  it("does not trust observations from before a backwards system-clock jump", () => {
    expect(eligible(account("future", q()), "codex", now - 1000)).toBe(false);
  });
  it("interprets usedPercent, not remainingPercent, and seconds not milliseconds", () => {
    const parsed = parseQuotas(
      {
        rateLimits: {
          primary: {
            usedPercent: 100,
            windowDurationMins: 300,
            resetsAt: now / 1000 + 5,
          },
          secondary: null,
        },
      },
      now,
    ).codex;
    expect(isExhausted(parsed)).toBe(true);
    expect(parsed.primary?.resetsAt).toBe(now + 5000);
  });
  it("does not treat a missing 5h window as zero remaining", () => {
    const quota = q();
    quota.primary = null;
    expect(eligible(account("a", quota), "codex", now)).toBe(true);
  });
  it("does not invent unlimited quota from two absent windows", () => {
    const quota = q();
    quota.primary = null;
    quota.secondary = null;
    expect(eligible(account("a", quota), "codex", now)).toBe(false);
    quota.unlimited = true;
    expect(eligible(account("a", quota), "codex", now)).toBe(true);
  });
  it("waits for the later of BOTH exhausted windows", () => {
    expect(resetDeadline(q(100, 100), now, 60000)).toBe(now + 52000);
  });
  it("wakes at the earliest account that can recover", () => {
    const a = account("a", q(100, 100));
    const b = account("b", q(100, 20));
    expect(nextWake([a, b], "codex", now, 60000)).toBe(now + 7000);
  });
  it("uses backoff for absent or already-passed reset timestamps", () => {
    const quota = q(100);
    quota.primary!.resetsAt = now - 1;
    expect(resetDeadline(quota, now, 60000)).toBe(now + 60000);
    quota.primary!.resetsAt = null;
    expect(resetDeadline(quota, now, 60000)).toBe(now + 60000);
  });
  it("never assumes a time-passed window has been refilled", () => {
    expect(eligible(account("a", q(100)), "codex", now + 10000)).toBe(false);
  });
  it("picks the first eligible configured account ignoring cursor and skips disabled, reauth, stale and depleted accounts", () => {
    const all = [account("a"), account("b"), account("c")];
    all[1].enabled = false;
    expect(pickAccount(all, 1, "codex", now)?.account.id).toBe("a");
    all[0].quotas.codex.primary!.usedPercent = 100;
    expect(pickAccount(all, 1, "codex", now)?.account.id).toBe("c");
    all[2].status = "reauth";
    expect(pickAccount(all, 1, "codex", now)).toBeNull();
    all[0].quotas.codex.primary!.usedPercent = 0;
    expect(pickAccount(all, 2, "codex", now)?.account.id).toBe("a");
    expect(pickAccount(all, 0, "codex", now + 120001)).toBeNull();
  });
  it("honors the selected model quota bucket", () => {
    const a = account("a");
    a.quotas.spark = { ...q(100), limitId: "spark" };
    expect(eligible(a, "codex", now)).toBe(true);
    expect(eligible(a, "spark", now)).toBe(false);
    expect(eligible(a, "unknown-model", now)).toBe(false);
  });
  it("merges sparse notifications without losing an exhausted week", () => {
    const prior = q(10, 100);
    const changed = parseQuotas(
      { rateLimits: { primary: { usedPercent: 30 }, secondary: null } },
      now + 100,
      { codex: prior },
      true,
    ).codex;
    expect(changed.secondary?.usedPercent).toBe(100);
    expect(isExhausted(changed)).toBe(true);
  });
  it("lets a full server read clear old exhausted windows", () => {
    const changed = parseQuotas(
      { rateLimits: { primary: { usedPercent: 0 }, secondary: null } },
      now,
      { codex: q(100, 100) },
      false,
    ).codex;
    expect(changed.secondary).toBeNull();
    expect(isExhausted(changed)).toBe(false);
  });
  it("honors explicit server reached flags and rejects malformed percentages", () => {
    expect(
      isExhausted(
        parseQuotas({ rateLimits: { spendControlReached: true } }, now).codex,
      ),
    ).toBe(true);
    expect(
      parseQuotas({ rateLimits: { primary: { usedPercent: "0" } } }, now).codex
        .primary,
    ).toBeNull();
  });
});
describe("error classification", () => {
  it("retries a failed native quota HTTP request as a transport error", () => {
    expect(errorKind(new Error("failed to fetch codex rate limits: error sending request for url (https://chatgpt.com/backend-api/wham/usage)"))).toBe("transient");
  });
  it("handles camelCase, rollout snake_case, and RpcError details", () => {
    expect(errorKind({ codexErrorInfo: "usageLimitExceeded" })).toBe("quota");
    expect(errorKind({ codex_error_info: "usage_limit_exceeded" })).toBe(
      "quota",
    );
    expect(
      errorKind({
        detail: {
          data: { codexErrorInfo: "usageLimitExceeded" },
          message: "blocked",
        },
      }),
    ).toBe("quota");
  });
  it("does not rotate a whole account just because of a HTTP 429", () => {
    expect(errorKind(new Error("HTTP 429 Too Many Requests"))).toBe(
      "transient",
    );
    expect(errorKind({ codexErrorInfo: "rateLimitExceeded" })).toBe(
      "transient",
    );
  });
  it("distinguishes authentication and generic failures", () => {
    expect(errorKind(new Error("refresh_token_reused"))).toBe("auth");
    expect(errorKind(new Error("invalid workspace"))).toBe("other");
  });
  it("does not classify normal development discussion as quota exhaustion", () => {
    expect(isQuotaNotice("Implemented Usage limit exceeded handling.")).toBe(
      false,
    );
    expect(isQuotaNotice("You've hit your usage limit. Try again later.")).toBe(
      true,
    );
  });
  it("isolates per-model exhaustion without poisoning sibling models for Codex or Gemini", () => {
    const codexAcc = account("a", q(20, 40));
    const jobX = { id: "jx", provider: "codex", bucket: "codex", model: "model-x" } as Job;
    recordProviderOutcome(codexAcc, jobX, { kind: "quota", error: "limit" }, now, 60_000);
    expect(eligible(codexAcc, "codex", now, "model-x")).toBe(false);
    expect(eligible(codexAcc, "codex", now, "model-y")).toBe(true);
    expect(codexAcc.quotas.codex.primary?.usedPercent).toBe(20);
    expect(nextWake([codexAcc], "codex", now, 60_000, "model-x")).toBe(now + 60_000);

    const gemAcc: Account = {
      ...account("g"),
      provider: "gemini",
      quotas: {
        "gemini:model-x": { limitId: "gemini:model-x", primary: { usedPercent: 10, windowDurationMins: null, resetsAt: now + 5000 }, secondary: null, reached: false, observedAt: now },
        "gemini:model-y": { limitId: "gemini:model-y", primary: { usedPercent: 10, windowDurationMins: null, resetsAt: now + 5000 }, secondary: null, reached: false, observedAt: now },
      },
    };
    const gemJobX = { id: "gjx", provider: "gemini", bucket: "gemini:model-x", model: "model-x" } as Job;
    recordProviderOutcome(gemAcc, gemJobX, { kind: "quota", error: "limit" }, now, 60_000);
    expect(eligible(gemAcc, "gemini:model-x", now, "model-x")).toBe(false);
    expect(eligible(gemAcc, "gemini:model-y", now, "model-y")).toBe(true);
    expect(gemAcc.modelQuotaFailures?.["gemini:model-x"]?.snapshot?.reached).toBe(false);
  });
  it("leaves unrelated account.blockedUntil untouched on quota outcome", () => {
    const acc = account("a", q(20, 40));
    acc.blockedUntil = now + 90_000;
    const jobX = { id: "jx", provider: "codex", bucket: "codex", model: "model-x" } as Job;
    recordProviderOutcome(acc, jobX, { kind: "quota", error: "limit" }, now, 30_000);
    expect(acc.blockedUntil).toBe(now + 90_000);
  });
  it("keeps persisted model failures across unchanged/empty fetches and clears only on meaningful recovery", () => {
    const acc = account("a", q(50, 40));
    recordModelQuotaFailure(acc, "codex:model-x", now + 30_000, now, q(50, 40));
    // Unchanged percentage snapshot does not clear even with fresh observedAt.
    const unchanged = { ...q(50, 40), observedAt: now + 10_000 };
    expect(hasMeaningfulQuotaRecovery(acc.modelQuotaFailures?.["codex:model-x"]?.snapshot, unchanged)).toBe(false);
    reconcileModelQuotaFailures(acc, "codex:", () => unchanged, now + 10_000);
    expect(hasModelQuotaFailure(acc, "codex", now + 10_000, "model-x")).toBe(true);
    // Empty/missing snapshot past until also preserves failure until positive fresh evidence arrives.
    reconcileModelQuotaFailures(acc, "codex:", () => undefined, now + 40_000);
    expect(acc.modelQuotaFailures?.["codex:model-x"]).toBeDefined();
    // Explicit server reached -> non-exhausted clears immediately.
    const reachedSnap: Quota = { ...q(50, 40), reached: true };
    recordModelQuotaFailure(acc, "codex:model-z", now + 30_000, now, reachedSnap);
    reconcileModelQuotaFailures(acc, "codex:", () => unchanged, now + 10_000);
    expect(hasModelQuotaFailure(acc, "codex", now + 10_000, "model-z")).toBe(false);
    // Lowered usage or forward reset timestamp clears codex:model-x.
    const recovered = { ...q(10, 40), observedAt: now + 15_000 };
    expect(hasMeaningfulQuotaRecovery(acc.modelQuotaFailures?.["codex:model-x"]?.snapshot, recovered)).toBe(true);
    reconcileModelQuotaFailures(acc, "codex:", () => recovered, now + 15_000);
    expect(hasModelQuotaFailure(acc, "codex", now + 15_000, "model-x")).toBe(false);
  });
});
