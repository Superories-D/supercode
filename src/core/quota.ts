import type { Account, ModelQuotaFailure, Quota, WindowQuota } from "../shared/types";
import { freshModelAccess, supportsModel } from "../shared/model-access";
import { modelQuotaKey, providerBucket, providerOf } from "../shared/providers";
export const hasFiveHourQuota = (account: Account, bucket = "codex") =>
  [account.quotas[bucket]?.primary, account.quotas[bucket]?.secondary].some(window =>
    !!window && (window.windowDurationMins === 300 || window.windowDurationMins == null && account.limitMode === "fiveHour"));
const finite = (x: unknown): x is number =>
  typeof x === "number" && Number.isFinite(x);
function windowOf(raw: any): WindowQuota | null {
  if (!raw || !finite(raw.usedPercent)) return null;
  return {
    usedPercent: Math.min(100, Math.max(0, raw.usedPercent)),
    windowDurationMins: finite(raw.windowDurationMins)
      ? raw.windowDurationMins
      : null,
    resetsAt: finite(raw.resetsAt) ? raw.resetsAt * 1000 : null,
  };
}
export function parseQuotas(
  raw: any,
  now = Date.now(),
  previous: Record<string, Quota> = {},
  sparse = false,
): Record<string, Quota> {
  const buckets = {
    ...(raw?.rateLimits
      ? { [raw.rateLimits.limitId ?? "codex"]: raw.rateLimits }
      : {}),
    ...(raw?.rateLimitsByLimitId ?? {}),
  };
  return Object.fromEntries(
    Object.entries(buckets)
      .filter(
        ([key, value]) => key.length > 0 && value && typeof value === "object",
      )
      .map(([key, value]) => {
        const r = value as any;
        const old = sparse ? previous[key] : undefined;
        return [
          key,
          {
            limitId: key,
            primary: windowOf(r.primary) ?? old?.primary ?? null,
            secondary: windowOf(r.secondary) ?? old?.secondary ?? null,
            observedAt: now,
            reached: Boolean(
              r.rateLimitReachedType ||
                r.spendControlReached ||
                (sparse && old?.reached),
            ),
            unlimited:
              r.credits?.unlimited === true ||
              (sparse && old?.unlimited === true),
          },
        ];
      }),
  );
}
export function isExhausted(q?: Quota): boolean {
  return (
    !!q &&
    (q.reached ||
      [q.primary, q.secondary].some((w) => w !== null && w.usedPercent >= 100))
  );
}
// BOTH exhausted windows must reset. Never infer replenishment from wall time alone.
export function resetDeadline(
  q: Quota | undefined,
  now: number,
  fallbackMs: number,
): number {
  const blocked = q
    ? ([q.primary, q.secondary].filter(
        (w) => w !== null && w.usedPercent >= 100,
      ) as WindowQuota[])
    : [];
  if (
    blocked.length === 0 ||
    blocked.some((w) => !w.resetsAt || w.resetsAt <= now)
  )
    return now + fallbackMs;
  return Math.max(...blocked.map((w) => w.resetsAt!)) + 2000;
}
export function hasQuotaEvidence(q?: Quota): boolean {
  return (
    !!q && (q.primary != null || q.secondary != null || q.unlimited === true)
  );
}
export function hasModelQuotaFailure(
  account: Account,
  bucket: string,
  now: number,
  model?: string,
): boolean {
  const provider = providerOf(account);
  const effectiveBucket = model ? providerBucket(provider, model, bucket) : bucket;
  if ((account.quotaBackoffs?.[effectiveBucket] ?? 0) > now) return true;
  if ((account.modelQuotaFailures?.[effectiveBucket]?.until ?? 0) > now) return true;
  if (model && model.trim()) {
    const key = modelQuotaKey(provider, model, effectiveBucket);
    if ((account.quotaBackoffs?.[key] ?? 0) > now) return true;
    if ((account.modelQuotaFailures?.[key]?.until ?? 0) > now) return true;
  }
  return false;
}
function matchWindowPair(previous: Quota, current: WindowQuota, index: number): WindowQuota | null {
  const prevWindows = [previous.primary, previous.secondary];
  if (current.windowDurationMins != null) {
    const byDuration = prevWindows.find(w => w && w.windowDurationMins === current.windowDurationMins);
    if (byDuration) return byDuration;
  }
  return prevWindows[index] ?? null;
}
export function hasMeaningfulQuotaRecovery(
  previous: Quota | null | undefined,
  current: Quota | undefined,
): boolean {
  if (!current || isExhausted(current) || !hasQuotaEvidence(current)) return false;
  if (!previous) return false;
  // Explicit server-observed reached exhaustion recovers once fresh evidence is non-exhausted.
  // Execution failures snapshot pre-mutation baseline (reached: false), avoiding trivial stale clear.
  if (previous.reached) return true;
  const currentWindows = [current.primary, current.secondary];
  for (let i = 0; i < currentWindows.length; i++) {
    const curW = currentWindows[i];
    if (!curW) continue;
    const prevW = matchWindowPair(previous, curW, i);
    if (!prevW) continue;
    if (curW.resetsAt !== null && prevW.resetsAt !== null && curW.resetsAt > prevW.resetsAt) {
      return true;
    }
    if (curW.usedPercent + 1e-6 < prevW.usedPercent) {
      return true;
    }
  }
  return false;
}
export function recordModelQuotaFailure(
  account: Account,
  key: string,
  until: number,
  now: number,
  snapshot: Quota | null | undefined,
): void {
  account.quotaBackoffs = {
    ...(account.quotaBackoffs || {}),
    [key]: until,
  };
  account.modelQuotaFailures = {
    ...(account.modelQuotaFailures || {}),
    [key]: {
      until,
      observedAt: now,
      snapshot: snapshot ? structuredClone(snapshot) : null,
    },
  };
}
export function reconcileModelQuotaFailures(
  account: Account,
  keyPrefix: string,
  freshQuotaForKey: (key: string) => Quota | undefined,
  now: number,
): Set<string> {
  const stillFailed = new Set<string>();
  const backoffs = { ...(account.quotaBackoffs || {}) };
  const failures = { ...(account.modelQuotaFailures || {}) };
  const keys = new Set([
    ...Object.keys(backoffs),
    ...Object.keys(failures),
  ]);
  for (const key of keys) {
    if (!key.startsWith(keyPrefix)) continue;
    const failure = failures[key];
    const until = Math.max(backoffs[key] ?? 0, failure?.until ?? 0);
    const current = freshQuotaForKey(key);
    // Preserve persisted failure on empty/missing responses until fresh non-exhausted evidence arrives.
    const hasFreshEvidence = Boolean(current) && hasQuotaEvidence(current) && !isExhausted(current);
    const recoveredByChange = hasFreshEvidence && hasMeaningfulQuotaRecovery(failure?.snapshot, current);
    const expiredWithEvidence = until <= now && hasFreshEvidence;
    if (recoveredByChange || expiredWithEvidence) {
      delete backoffs[key];
      delete failures[key];
    } else if (until > now || !hasFreshEvidence) {
      stillFailed.add(key);
    }
  }
  account.quotaBackoffs = Object.keys(backoffs).length ? backoffs : undefined;
  account.modelQuotaFailures = Object.keys(failures).length ? failures : undefined;
  return stillFailed;
}
export function eligible(
  account: Account,
  bucket: string,
  now: number,
  model?: string,
): boolean {
  const provider = providerOf(account);
  const effectiveBucket = model ? providerBucket(provider, model, bucket) : bucket;
  if (
    !account.enabled ||
    account.cockpitCodex?.missing ||
    (effectiveBucket.startsWith("gemini") ? provider !== "gemini" : provider !== "codex") ||
    account.status === "reauth" ||
    account.status === "offline" ||
    Object.values(account.warmups || {}).some(
      (w) => w.status === "running" || w.processSafe === false,
    ) ||
    (typeof account.expiresAt === "number" && account.expiresAt <= now) ||
    (account.blockedUntil ?? 0) > now ||
    hasModelQuotaFailure(account, effectiveBucket, now, model)
  )
    return false;
  if (account.gemini?.authSource === "cockpit")
    return account.status === "ready" && !!model && freshModelAccess(account, now) && account.modelAccess!.ids.includes(model);
  const q = account.quotas[effectiveBucket];
  return (
    !!q &&
    hasQuotaEvidence(q) &&
    now >= q.observedAt &&
    now - q.observedAt <= 120_000 &&
    !isExhausted(q)
  );
}
function missingFromCompleteCatalog(account: Account, model: string | undefined, now: number): boolean {
  if (!model || !freshModelAccess(account, now)) return false;
  const access = account.modelAccess!;
  return access.complete && !access.ids.includes(model);
}
export function pickAccount(
  accounts: Account[],
  _cursor: number,
  bucket: string,
  now: number,
  _policy: "smart" | "roundRobin" = "roundRobin",
  model?: string,
  _preferredAccountId?: string,
): { account: Account; cursor: number } | null {
  let fallback: Account | null = null;
  for (let i = 0; i < accounts.length; i++) {
    const account = accounts[i];
    if (
      eligible(account, bucket, now, model) &&
      supportsModel(account, model, now) !== false
    ) {
      if (!missingFromCompleteCatalog(account, model, now)) {
        return { account, cursor: 0 };
      }
      fallback ??= account;
    }
  }
  return fallback ? { account: fallback, cursor: 0 } : null;
}
export function nextWake(
  accounts: Account[],
  bucket: string,
  now: number,
  retryMs: number,
  model?: string,
): number {
  const times = accounts
    .filter(
      (a) =>
        a.enabled &&
        (bucket.startsWith("gemini") ? providerOf(a) === "gemini" : providerOf(a) === "codex") &&
        a.status !== "reauth" &&
        supportsModel(a, model, now) !== false &&
        !(typeof a.expiresAt === "number" && a.expiresAt <= now),
    )
    .map((a) => {
      const provider = providerOf(a);
      const effectiveBucket = model ? providerBucket(provider, model, bucket) : bucket;
      const mKey = model ? modelQuotaKey(provider, model, effectiveBucket) : effectiveBucket;
      return Math.max(
        a.blockedUntil ?? 0,
        a.quotaBackoffs?.[effectiveBucket] ?? 0,
        a.quotaBackoffs?.[mKey] ?? 0,
        a.modelQuotaFailures?.[mKey]?.until ?? 0,
        resetDeadline(a.quotas[effectiveBucket], now, retryMs),
      );
    });
  return times.length
    ? Math.max(now + 1000, Math.min(...times))
    : now + retryMs;
}
export function errorKind(
  error: unknown,
): "quota" | "auth" | "transient" | "other" {
  const original =
    typeof error === "object" && error !== null ? (error as any) : {};
  const obj = original.detail ?? original;
  const code = JSON.stringify(
    obj.codexErrorInfo ??
      obj.codex_error_info ??
      obj.error?.codexErrorInfo ??
      obj.error?.codex_error_info ??
      obj.data ??
      "",
  ).toLowerCase();
  const message = String(
    obj.message ?? obj.error?.message ?? error,
  ).toLowerCase();
  if (
    /usagelimitexceeded|usage_limit_exceeded/.test(code) ||
    /(?:you['’]ve|you have) (?:hit|reached) (?:your |the )?(?:usage|weekly|5.?hour) limit|usage limit exceeded|quota exceeded|额度(?:已)?(?:耗尽|用完)/.test(
      message,
    )
  )
    return "quota";
  if (
    /unauthorized|authrequired|refresh_token_(expired|reused|invalidated)/.test(
      code + message,
    ) ||
    /401|please (log|sign) in/.test(message)
  )
    return "auth";
  // HTTP 429 alone can be service throttling. It must NOT blacklist an account as exhausted.
  if (
    /429|503|502|timed? ?out|econn|network|error sending request|overloaded|streamdisconnected|ratelimitexceeded|rate_limit_exceeded/.test(
      message + code,
    )
  )
    return "transient";
  return "other";
}
export function isQuotaNotice(text: unknown): boolean {
  return (
    typeof text === "string" &&
    /^\s*(?:error:\s*)?(?:(?:you['’]ve|you have) (?:hit|reached) (?:your |the )?(?:usage|weekly|5.?hour) limit|usage limit exceeded|quota exceeded|额度(?:已)?(?:耗尽|用完))/i.test(
      text,
    )
  );
}
