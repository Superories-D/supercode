import type { ModelQuotaSummary, ModelQuotaWindow, ProviderModel } from "../shared/providers";
import type { Quota } from "../shared/types";
import { modelDescription } from "../shared/model-guidance";

export type AntigravityQuotaPoolId = "gemini" | "claude-gpt" | "gemini-argon";

export interface AntigravityQuotaSummaryPool {
  poolId: AntigravityQuotaPoolId;
  windows: ModelQuotaWindow[];
  missingWindows?: ("fiveHour" | "weekly")[];
  status: "available" | "limited" | "unknown";
  remainingFraction?: number;
  resetsAt: number | null;
}

export type AntigravityQuotaSummary = Partial<Record<AntigravityQuotaPoolId, AntigravityQuotaSummaryPool>>;

type AntigravityModelMetadata = {
  displayName?: unknown;
  quotaInfo?: { remainingFraction?: unknown; resetTime?: unknown } | null;
  disabled?: unknown;
  isDisabled?: unknown;
  unavailable?: unknown;
  enabled?: unknown;
  available?: unknown;
  isAvailable?: unknown;
  availability?: unknown;
  status?: unknown;
};

type SummaryBucketSpec = {
  poolId: AntigravityQuotaPoolId;
  kind: "fiveHour" | "weekly";
  minutes: number;
  expectedWindow: "5h" | "weekly";
};

// Exact bucket aliases verified against upstream retrieveUserQuotaSummary & Cockpit schemas.
const SUMMARY_BUCKETS: Record<string, SummaryBucketSpec> = {
  "gemini-5h": { poolId: "gemini", kind: "fiveHour", minutes: 300, expectedWindow: "5h" },
  "gemini:5h": { poolId: "gemini", kind: "fiveHour", minutes: 300, expectedWindow: "5h" },
  "gemini-weekly": { poolId: "gemini", kind: "weekly", minutes: 10080, expectedWindow: "weekly" },
  "gemini:weekly": { poolId: "gemini", kind: "weekly", minutes: 10080, expectedWindow: "weekly" },
  "3p-5h": { poolId: "claude-gpt", kind: "fiveHour", minutes: 300, expectedWindow: "5h" },
  "claude:5h": { poolId: "claude-gpt", kind: "fiveHour", minutes: 300, expectedWindow: "5h" },
  "3p-weekly": { poolId: "claude-gpt", kind: "weekly", minutes: 10080, expectedWindow: "weekly" },
  "claude:weekly": { poolId: "claude-gpt", kind: "weekly", minutes: 10080, expectedWindow: "weekly" },
  "gemini-argon-wtu-weekly": { poolId: "gemini-argon", kind: "weekly", minutes: 10080, expectedWindow: "weekly" },
  "argon:weekly": { poolId: "gemini-argon", kind: "weekly", minutes: 10080, expectedWindow: "weekly" },
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function remainingFraction(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : undefined;
}

function resetTimestamp(value: unknown): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function explicitlyUnavailable(metadata: AntigravityModelMetadata): boolean {
  return metadata.disabled === true || metadata.isDisabled === true || metadata.unavailable === true ||
    metadata.enabled === false || metadata.available === false || metadata.isAvailable === false || metadata.availability === false ||
    [metadata.availability, metadata.status].some(value => typeof value === "string" && /^(disabled|unavailable)$/i.test(value.trim()));
}

export function antigravityPoolForModel(modelId: string): AntigravityQuotaPoolId | undefined {
  const normalized = modelId.trim().toLowerCase();
  if (!normalized) return undefined;
  if (normalized.includes("argon")) return "gemini-argon";
  if (normalized.startsWith("claude-") || normalized.startsWith("gpt-")) return "claude-gpt";
  if (normalized.startsWith("gemini")) return "gemini";
  return undefined;
}

function preferWindow(current: ModelQuotaWindow | undefined, candidate: ModelQuotaWindow): ModelQuotaWindow {
  if (!current) return candidate;
  const currentKnown = typeof current.remainingFraction === "number";
  const nextKnown = typeof candidate.remainingFraction === "number";
  if (!currentKnown && nextKnown) return candidate;
  if (currentKnown && nextKnown && candidate.remainingFraction! < current.remainingFraction!) return candidate;
  if (!currentKnown && !nextKnown && current.resetsAt === null && candidate.resetsAt !== null) return candidate;
  return current;
}

const EXPECTED_POOL_WINDOWS: Record<AntigravityQuotaPoolId, ("fiveHour" | "weekly")[]> = {
  gemini: ["fiveHour", "weekly"],
  "claude-gpt": ["fiveHour", "weekly"],
  "gemini-argon": ["weekly"],
};

function summarizePool(poolId: AntigravityQuotaPoolId, windows: ModelQuotaWindow[]): AntigravityQuotaSummaryPool {
  const known = windows.filter((w): w is ModelQuotaWindow & { remainingFraction: number } => typeof w.remainingFraction === "number");
  const missingWindows = EXPECTED_POOL_WINDOWS[poolId].filter(
    kind => !windows.some(w => w.kind === kind && typeof w.remainingFraction === "number"),
  );
  if (!known.length) {
    return {
      poolId,
      windows,
      ...(missingWindows.length ? { missingWindows } : {}),
      status: "unknown",
      resetsAt: windows.find(w => w.resetsAt !== null)?.resetsAt ?? null,
    };
  }
  const minFraction = Math.min(...known.map(w => w.remainingFraction));
  const tied = known.filter(w => w.remainingFraction === minFraction);
  const resetTimes = tied.map(w => w.resetsAt).filter((v): v is number => v !== null);
  const resetsAt = resetTimes.length ? (minFraction <= 0 ? Math.max(...resetTimes) : Math.min(...resetTimes)) : null;
  if (minFraction <= 0) {
    return {
      poolId,
      windows,
      ...(missingWindows.length ? { missingWindows } : {}),
      status: "limited",
      remainingFraction: 0,
      resetsAt,
    };
  }
  // Do not claim overall availability when a required pool window is missing or non-applicable.
  if (missingWindows.length) {
    return {
      poolId,
      windows,
      missingWindows,
      status: "unknown",
      resetsAt,
    };
  }
  return {
    poolId,
    windows,
    status: "available",
    remainingFraction: minFraction,
    resetsAt,
  };
}

export function antigravityQuotaSummary(response: unknown): AntigravityQuotaSummary {
  if (!record(response) || !Array.isArray(response.groups)) return {};
  const byPool = new Map<AntigravityQuotaPoolId, Map<"fiveHour" | "weekly", ModelQuotaWindow>>();

  for (const group of response.groups) {
    if (!record(group) || !Array.isArray(group.buckets)) continue;
    for (const rawBucket of group.buckets) {
      if (!record(rawBucket)) continue;
      // Disabled buckets may simply be non-applicable for this tier/group; skip instead of treating disabled as exhausted (0).
      if (rawBucket.disabled !== undefined && rawBucket.disabled !== false) continue;
      const bucketId = typeof rawBucket.bucketId === "string" ? rawBucket.bucketId.trim() : "";
      const spec = SUMMARY_BUCKETS[bucketId.toLowerCase()];
      if (!spec) continue;
      if (rawBucket.window !== undefined && (typeof rawBucket.window !== "string" || rawBucket.window.trim().toLowerCase() !== spec.expectedWindow)) {
        continue;
      }

      const fraction = remainingFraction(rawBucket.remainingFraction);
      const resetsAt = resetTimestamp(rawBucket.resetTime);
      const window: ModelQuotaWindow = {
        kind: spec.kind,
        minutes: spec.minutes,
        bucketId,
        ...(fraction === undefined ? {} : { remainingFraction: fraction }),
        resetsAt,
      };
      let poolMap = byPool.get(spec.poolId);
      if (!poolMap) {
        poolMap = new Map();
        byPool.set(spec.poolId, poolMap);
      }
      poolMap.set(spec.kind, preferWindow(poolMap.get(spec.kind), window));
    }
  }

  const summary: AntigravityQuotaSummary = {};
  for (const [poolId, poolMap] of byPool) {
    const windows = (["fiveHour", "weekly"] as const)
      .map(kind => poolMap.get(kind))
      .filter((w): w is ModelQuotaWindow => w !== undefined);
    if (windows.length) summary[poolId] = summarizePool(poolId, windows);
  }
  return summary;
}

function modelSummaryQuota(pool: AntigravityQuotaSummaryPool, rawExhausted = false, rawResetsAt: number | null = null): ModelQuotaSummary {
  const limited = rawExhausted || pool.status === "limited";
  const status = limited ? "limited" : pool.status;
  const fraction = limited ? 0 : pool.remainingFraction;
  const resetsAt = limited && pool.resetsAt === null ? rawResetsAt : pool.resetsAt;
  return {
    scope: "bestSupportingAccount",
    source: "antigravityQuotaSummary",
    sharedAcrossModels: true,
    poolId: pool.poolId,
    status,
    supportingAccounts: 1,
    quotaUsableAccounts: status === "limited" ? 0 : 1,
    observedAt: null,
    ...(fraction === undefined ? {} : { remainingFraction: fraction }),
    ...(resetsAt === null ? {} : { resetsAt }),
    windows: pool.windows,
    ...(pool.missingWindows?.length ? { missingWindows: pool.missingWindows } : {}),
  };
}

export function antigravityModels(response: unknown, summaryResponse?: unknown): ProviderModel[] {
  if (!record(response) || !record(response.models)) return [];
  const summary = antigravityQuotaSummary(summaryResponse);
  const agentIds=new Set<string>();
  if (Array.isArray(response.agentModelSorts)) for (const sort of response.agentModelSorts) {
    if (!record(sort) || !Array.isArray(sort.groups)) continue;
    for (const group of sort.groups) if (record(group) && Array.isArray(group.modelIds))
      for (const id of group.modelIds) if (typeof id==="string" && id) agentIds.add(id);
  }
  const defaultId=typeof response.defaultAgentModelId==="string"?response.defaultAgentModelId:undefined;
  const models: ProviderModel[] = [];
  for (const [modelId, rawMetadata] of Object.entries(response.models)) {
    if (!modelId || !record(rawMetadata)) continue;
    if (agentIds.size && !agentIds.has(modelId) && modelId!==defaultId) continue;
    const metadata = rawMetadata as AntigravityModelMetadata;
    if (explicitlyUnavailable(metadata)) continue;

    const rawFraction = record(metadata.quotaInfo) ? remainingFraction(metadata.quotaInfo.remainingFraction) : undefined;
    const rawResetsAt = record(metadata.quotaInfo) ? resetTimestamp(metadata.quotaInfo.resetTime) : null;
    const poolId = antigravityPoolForModel(modelId);
    const pool = poolId ? summary[poolId] : undefined;
    const rawExhausted = rawFraction !== undefined && rawFraction <= 0;
    const fraction = rawExhausted ? 0 : pool ? pool.remainingFraction : rawFraction;
    const resetsAt = pool ? (pool.resetsAt ?? (rawExhausted ? rawResetsAt : null)) : rawResetsAt;
    const availability = rawExhausted ? "limited" : pool ? pool.status : fraction === undefined ? "unknown" : fraction > 0 ? "available" : "limited";
    const effort = /-(low|medium|high|xhigh|max)$/.exec(modelId)?.[1] ?? "";
    models.push({
      id: modelId,
      model: modelId,
      displayName: typeof metadata.displayName === "string" && metadata.displayName ? metadata.displayName : modelId,
      description: typeof rawMetadata.description==="string" && rawMetadata.description.trim() ? rawMetadata.description : modelDescription(modelId, "Reported by Antigravity model access service"),
      provider: "gemini",
      ...(modelId===defaultId?{isDefault:true}:{}),
      defaultReasoningEffort: effort,
      supportedReasoningEfforts: effort ? [{ reasoningEffort: effort, description: effort }] : [],
      availability,
      ...(fraction === undefined ? {} : { remainingFraction: fraction }),
      resetsAt,
      ...(pool ? { quota: modelSummaryQuota(pool, rawExhausted, rawResetsAt) } : {}),
    });
  }
  return models;
}

function windowQuotaFromSummary(window: ModelQuotaWindow | undefined) {
  if (!window || typeof window.remainingFraction !== "number") return null;
  return {
    usedPercent: (1 - window.remainingFraction) * 100,
    windowDurationMins: typeof window.minutes === "number" ? window.minutes : null,
    resetsAt: window.resetsAt,
  };
}

export function antigravityModelQuotas(models: ProviderModel[], observedAt: number, summaryResponse?: unknown): Record<string, Quota> {
  const quotas: Record<string, Quota> = {};
  const summary = antigravityQuotaSummary(summaryResponse);
  let hasKnownFraction = false;
  let hasPositiveFraction = false;
  let hasUnknownFraction = false;

  for (const model of models) {
    const key = `gemini:${model.model}`;
    const summaryWindows = model.quota?.source === "antigravityQuotaSummary" ? model.quota.windows : undefined;
    if (summaryWindows?.length) {
      const fiveHour = windowQuotaFromSummary(summaryWindows.find(w => w.kind === "fiveHour"));
      const weekly = windowQuotaFromSummary(summaryWindows.find(w => w.kind === "weekly"));
      const primary = fiveHour ?? weekly;
      const secondary = fiveHour && weekly ? weekly : null;
      const fraction = remainingFraction(model.remainingFraction);
      const reached = model.availability === "limited" || (fraction !== undefined && fraction <= 0);
      if (fraction === undefined) {
        hasUnknownFraction = true;
      } else {
        hasKnownFraction = true;
        if (fraction > 0 && !reached) hasPositiveFraction = true;
      }
      if (primary || reached) {
        quotas[key] = {
          limitId: key,
          primary: primary ?? { usedPercent: 100, windowDurationMins: null, resetsAt: model.resetsAt ?? null },
          secondary,
          observedAt,
          reached,
        };
      }
      continue;
    }

    const fraction = remainingFraction(model.remainingFraction);
    if (fraction === undefined) {
      hasUnknownFraction = true;
      continue;
    }

    hasKnownFraction = true;
    if (fraction > 0) hasPositiveFraction = true;
    const usedPercent = (1 - fraction) * 100;
    quotas[key] = {
      limitId: key,
      primary: { usedPercent, windowDurationMins: null, resetsAt: model.resetsAt ?? null },
      secondary: null,
      observedAt,
      reached: fraction <= 0,
    };
  }

  const geminiPool = summary.gemini;
  if (geminiPool) {
    const fiveHour = windowQuotaFromSummary(geminiPool.windows.find(w => w.kind === "fiveHour"));
    const weekly = windowQuotaFromSummary(geminiPool.windows.find(w => w.kind === "weekly"));
    const primary = fiveHour ?? weekly;
    const secondary = fiveHour && weekly ? weekly : null;
    quotas.gemini = {
      limitId: "gemini",
      primary,
      secondary,
      observedAt,
      reached: geminiPool.status === "limited" && !hasPositiveFraction,
    };
  } else {
    // The response has no account-wide quota summary. Keep the aggregate window
    // unknown, while only marking it exhausted when every model is known empty.
    quotas.gemini = {
      limitId: "gemini",
      primary: null,
      secondary: null,
      observedAt,
      reached: hasKnownFraction && !hasPositiveFraction && !hasUnknownFraction,
    };
  }
  return quotas;
}
