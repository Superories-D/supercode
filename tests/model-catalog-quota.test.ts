import { describe, expect, it, vi } from "vitest";
import type { Account, Quota } from "../src/shared/types";
import type { ProviderModel } from "../src/shared/providers";
import { antigravityModelQuotas, antigravityModels } from "../src/core/antigravity-models";
import { Scheduler, codexQuotaWindows, providerModelCatalog, type ProviderCatalogInput } from "../src/core/scheduler";

const now = 1_800_000_000_000;
const hour = 3_600_000;
const quota = (primary: [number, number | null] | null, secondary: [number, number | null] | null = null, extra: Partial<Quota> = {}): Quota => ({
  limitId: "codex", observedAt: now - 1000, reached: false,
  primary: primary && { usedPercent: primary[0], windowDurationMins: primary[1], resetsAt: now + hour },
  secondary: secondary && { usedPercent: secondary[0], windowDurationMins: secondary[1], resetsAt: now + 7 * 24 * hour },
  ...extra,
});
const account = (id: string, provider: "codex" | "gemini", quotas: Record<string, Quota>, extra: Partial<Account> = {}): Account => ({
  provider, id, identity: `secret-identity-${id}`, label: `Label ${id}`, email: `${id}@example.test`, plan: "pro", enabled: true, status: "ready",
  quotas, blockedUntil: null, failureCount: 0, ...extra,
});
const codexModel = (model = "gpt-codex", extra: Partial<ProviderModel> = {}): ProviderModel => ({
  id: model, model, displayName: model, description: "", defaultReasoningEffort: "medium",
  supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "medium" }], ...extra,
});
const geminiModel = (model: string, remainingFraction?: number, resetsAt: number | null = null): ProviderModel => ({
  ...codexModel(model), provider: "gemini",
  availability: remainingFraction === undefined ? "unknown" : remainingFraction > 0 ? "available" : "limited",
  ...(remainingFraction === undefined ? {} : { remainingFraction }), resetsAt,
});
const codexInput = (id: string, q: Quota | undefined, extra: Partial<Account> = {}): ProviderCatalogInput => ({
  account: account(id, "codex", q ? { codex: q } : {}, extra), quotas: q ? { codex: q } : {}, models: [codexModel()], fresh: true, observedAt: now - 1000,
});
const geminiInput = (id: string, models: ProviderModel[], extra: Partial<ProviderCatalogInput> = {}): ProviderCatalogInput => {
  const quotas = antigravityModelQuotas(models, now - 1000);
  return { account: account(id, "gemini", quotas), quotas, models, fresh: true, observedAt: now - 1000, ...extra };
};

describe("Codex quota window classification", () => {
  it("classifies by server duration and never invents five-hour from the primary slot", () => {
    expect(codexQuotaWindows({ limitMode: "auto" }, quota([10, 300], [20, 10080])).map(w => [w.kind, w.minutes])).toEqual([["fiveHour", 300], ["weekly", 10080]]);
    // A weekly-only plan can return its weekly window in primary.
    expect(codexQuotaWindows({ limitMode: "auto" }, quota([10, 10080]))).toMatchObject([{ kind: "weekly", minutes: 10080 }]);
    expect(codexQuotaWindows({ limitMode: "auto" }, quota([10, 1440]))).toMatchObject([{ kind: "other", minutes: 1440 }]);
    const unknown = codexQuotaWindows({ limitMode: "auto" }, quota([40, null], [50, null]));
    expect(unknown.map(w => w.kind)).toEqual(["unknown", "unknown"]);
    expect(unknown[0]).not.toHaveProperty("minutes");
  });

  it("uses an unknown duration only when the account has an explicit limit mode", () => {
    expect(codexQuotaWindows({ limitMode: "fiveHour" }, quota([40, null]))[0].kind).toBe("fiveHour");
    expect(codexQuotaWindows({ limitMode: "weeklyOnly" }, quota([40, null]))[0].kind).toBe("weekly");
    // A reported duration always beats the manual mode.
    expect(codexQuotaWindows({ limitMode: "weeklyOnly" }, quota([40, 300]))[0].kind).toBe("fiveHour");
  });

  it("reports remaining fractions and reset times without usage percentages", () => {
    const [window] = codexQuotaWindows({ limitMode: "auto" }, quota([33, 300]));
    expect(window).toEqual({ kind: "fiveHour", minutes: 300, remainingFraction: 0.67, resetsAt: now + hour });
  });
});

describe("provider model catalog quota summaries", () => {
  it("picks the first usable supporting account in configured order instead of mixing accounts or highest remaining", () => {
    const [model] = providerModelCatalog("codex", [
      codexInput("a", quota([90, 300], [5, 10080])),
      codexInput("b", quota([20, 300], [30, 10080])),
      codexInput("c", quota([50, 300], [1, 10080])),
    ], now);
    expect(model.quota).toMatchObject({
      scope: "bestSupportingAccount", source: "codexAccountWindows", sharedAcrossModels: true, status: "available",
      supportingAccounts: 3, quotaUsableAccounts: 3, observedAt: now - 1000,
    });
    expect(model.quota!.windows!.map(w => [w.kind, w.remainingFraction])).toEqual([["fiveHour", 0.1], ["weekly", 0.95]]);
    expect(model.quota).not.toHaveProperty("remainingFraction");
    expect(model.availability).toBe("available");
  });

  it("reflects Codex per-model quota cooldown in counts and status while keeping real shared windows visible", () => {
    const cooledA = codexInput("a", quota([20, 300], [10, 10080]), {
      modelQuotaFailures: {
        "codex:gpt-codex": { until: now + hour, observedAt: now - 500, snapshot: quota([20, 300], [10, 10080]) },
      },
    });
    const [mixed] = providerModelCatalog("codex", [cooledA, codexInput("b", quota([70, 300], [40, 10080]))], now);
    expect(mixed.quota).toMatchObject({ status: "available", supportingAccounts: 2, quotaUsableAccounts: 1 });
    expect(mixed.quota!.windows!.map(w => [w.kind, w.remainingFraction])).toEqual([["fiveHour", 0.3], ["weekly", 0.6]]);

    const [allCooled] = providerModelCatalog("codex", [cooledA], now);
    expect(allCooled.availability).toBe("limited");
    expect(allCooled.quota).toMatchObject({ status: "limited", supportingAccounts: 1, quotaUsableAccounts: 0 });
    // Real shared window percentages remain visible even though this model is cooled down.
    expect(allCooled.quota!.windows!.map(w => [w.kind, w.remainingFraction])).toEqual([["fiveHour", 0.8], ["weekly", 0.9]]);
  });

  it("does not let an exhausted account win and reports zero as limited, not unknown", () => {
    const exhausted = quota([100, 300], [10, 10080], { reached: true });
    const [mixed] = providerModelCatalog("codex", [codexInput("a", exhausted), codexInput("b", quota([80, 300], [10, 10080]))], now);
    expect(mixed.quota).toMatchObject({ status: "available", supportingAccounts: 2, quotaUsableAccounts: 1 });
    expect(mixed.quota!.windows![0].remainingFraction).toBeCloseTo(0.2);

    const [limited] = providerModelCatalog("codex", [codexInput("a", quota([100, 300], [100, 10080])), codexInput("b", quota([100, 300], [100, 10080]))], now);
    expect(limited.quota).toMatchObject({ status: "limited", quotaUsableAccounts: 0, supportingAccounts: 2 });
    expect(limited.quota!.windows!.map(w => w.remainingFraction)).toEqual([0, 0]);
  });

  it("keeps missing quota unknown and ranks it below known available quota", () => {
    const [unknown] = providerModelCatalog("codex", [codexInput("a", undefined)], now);
    expect(unknown.quota).toMatchObject({ status: "unknown", quotaUsableAccounts: 0, observedAt: now - 1000, windows: [] });
    expect(unknown.quota).not.toHaveProperty("remainingFraction");
    const [known] = providerModelCatalog("codex", [codexInput("a", undefined), codexInput("b", quota([60, 300]))], now);
    expect(known.quota).toMatchObject({ status: "available", quotaUsableAccounts: 1, supportingAccounts: 2 });
    expect(known.quota!.windows).toHaveLength(1);
  });

  it("keeps flat Gemini fields and quota from the same first usable supporting account", () => {
    const resetFirst = now + hour;
    const resetSecond = now + 2 * hour;
    const first = { ...geminiModel("gemini-4-argon-high", 0.2, resetFirst), description: "first account catalog" };
    const second = { ...geminiModel("gemini-4-argon-high", 0.9, resetSecond), description: "second account catalog" };
    const unmapped = geminiModel("custom-experimental", 0.5, resetSecond);
    const [model, custom] = providerModelCatalog("gemini", [geminiInput("a", [first]), geminiInput("b", [second, unmapped])], now);
    expect(model).toMatchObject({ remainingFraction: 0.2, resetsAt: resetFirst, availability: "available", description: "first account catalog" });
    expect(model.quota).toEqual({
      scope: "bestSupportingAccount", source: "geminiModel", sharedAcrossModels: true, poolId: "gemini-argon", status: "available",
      supportingAccounts: 2, quotaUsableAccounts: 2, observedAt: now - 1000, remainingFraction: 0.2, resetsAt: resetFirst,
    });
    // Without summary or known pool mapping, sharedAcrossModels remains unknown (omitted).
    expect(custom.quota).not.toHaveProperty("sharedAcrossModels");
    expect(custom.quota).not.toHaveProperty("poolId");
    expect(custom.quota).not.toHaveProperty("windows");
  });

  it("exposes Antigravity retrieveUserQuotaSummary pool windows and keeps missing weekly unknown", () => {
    const t5h = new Date(now + 2 * hour).toISOString();
    const tWeekly = new Date(now + 48 * hour).toISOString();
    const tArgon = new Date(now + 72 * hour).toISOString();
    const fullSummary = {
      groups: [
        { buckets: [
          { bucketId: "gemini-5h", window: "5h", remainingFraction: 0.8, resetTime: t5h },
          { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.4, resetTime: tWeekly },
          { bucketId: "3p-5h", window: "5h", remainingFraction: 0.6, resetTime: t5h },
          { bucketId: "3p-weekly", window: "weekly", remainingFraction: 0, resetTime: tWeekly },
          { bucketId: "gemini-argon-wtu-weekly", window: "weekly", remainingFraction: 0.9, resetTime: tArgon },
        ] },
      ],
    };
    const fullModels = antigravityModels({ models: {
      "gemini-3.1-pro-high": {},
      "claude-sonnet-4-6": {},
      "gemini-4-argon-high": {},
    } }, fullSummary);
    const partialModels = antigravityModels({ models: {
      "gemini-partial": {},
    } }, { groups: [{ buckets: [{ bucketId: "gemini-5h", window: "5h", remainingFraction: 0.9, resetTime: t5h }] }] });
    const catalog = providerModelCatalog("gemini", [
      geminiInput("a", fullModels),
      geminiInput("b", partialModels),
    ], now);
    const byId = Object.fromEntries(catalog.map(m => [m.model, m]));
    expect(byId["gemini-3.1-pro-high"].quota).toMatchObject({
      source: "antigravityQuotaSummary", sharedAcrossModels: true, poolId: "gemini", status: "available", remainingFraction: 0.4,
      windows: [
        { kind: "fiveHour", minutes: 300, bucketId: "gemini-5h", remainingFraction: 0.8, resetsAt: Date.parse(t5h) },
        { kind: "weekly", minutes: 10080, bucketId: "gemini-weekly", remainingFraction: 0.4, resetsAt: Date.parse(tWeekly) },
      ],
    });
    expect(byId["claude-sonnet-4-6"].quota).toMatchObject({
      source: "antigravityQuotaSummary", sharedAcrossModels: true, poolId: "claude-gpt", status: "limited", remainingFraction: 0, resetsAt: Date.parse(tWeekly),
    });
    expect(byId["gemini-4-argon-high"].quota).toMatchObject({
      source: "antigravityQuotaSummary", sharedAcrossModels: true, poolId: "gemini-argon", status: "available", remainingFraction: 0.9,
      windows: [{ kind: "weekly", minutes: 10080, bucketId: "gemini-argon-wtu-weekly", remainingFraction: 0.9, resetsAt: Date.parse(tArgon) }],
    });
    expect(byId["gemini-partial"].quota).toMatchObject({
      source: "antigravityQuotaSummary", sharedAcrossModels: true, poolId: "gemini", status: "unknown", missingWindows: ["weekly"],
    });
    expect(byId["gemini-partial"].quota).not.toHaveProperty("remainingFraction");
  });

  it("treats Gemini quota.reached exhaustion as limited instead of available", () => {
    const q = { ...antigravityModelQuotas([geminiModel("gemini-3.1-pro-high", 0.8)], now - 1000), "gemini:gemini-3.1-pro-high": { limitId: "gemini:gemini-3.1-pro-high", primary: { usedPercent: 20, windowDurationMins: 300, resetsAt: now + hour }, secondary: null, observedAt: now - 500, reached: true } };
    const [limited] = providerModelCatalog("gemini", [{
      account: account("a", "gemini", q), quotas: q, models: [geminiModel("gemini-3.1-pro-high", 0.8)], fresh: true, observedAt: now - 1000,
    }], now);
    expect(limited).toMatchObject({ availability: "limited", remainingFraction: 0 });
    expect(limited.quota).toMatchObject({ status: "limited", remainingFraction: 0, quotaUsableAccounts: 0 });
  });

  it("distinguishes Gemini zero from unknown and counts accounts per model", () => {
    const models = providerModelCatalog("gemini", [
      geminiInput("a", [geminiModel("zero", 0, now + hour), geminiModel("unknown"), geminiModel("shared", 0.4)]),
      geminiInput("b", [geminiModel("shared", 0.4)]),
    ], now);
    const byName = Object.fromEntries(models.map(model => [model.model, model]));
    expect(byName.zero.quota).toMatchObject({ status: "limited", remainingFraction: 0, resetsAt: now + hour, supportingAccounts: 1, quotaUsableAccounts: 0 });
    expect(byName.unknown.quota).toMatchObject({ status: "unknown", supportingAccounts: 1, quotaUsableAccounts: 0 });
    expect(byName.unknown.quota).not.toHaveProperty("remainingFraction");
    expect(byName.unknown.quota).not.toHaveProperty("resetsAt");
    expect(byName.shared.quota).toMatchObject({ status: "available", supportingAccounts: 2, quotaUsableAccounts: 2 });
  });

  it("prefers usable accounts over higher but blocked quota evidence", () => {
    const blocked = geminiInput("a", [geminiModel("m", 0.99)]);
    blocked.account.blockedUntil = now + hour;
    const [model] = providerModelCatalog("gemini", [blocked, geminiInput("b", [geminiModel("m", 0.3)])], now);
    expect(model.remainingFraction).toBe(0.3);
    expect(model.quota).toMatchObject({ remainingFraction: 0.3, supportingAccounts: 2, quotaUsableAccounts: 1 });
  });

  it("prefers first usable Gemini account even when uninspected recently, falling back to fresh B only when A is unusable", () => {
    const snapshotAt = now - 60_000;
    const snapshotModel = geminiModel("m", 0.9);
    const usableStale = geminiInput("stale", [snapshotModel], { fresh: false, observedAt: snapshotAt });
    const [only] = providerModelCatalog("gemini", [usableStale], now);
    expect(only.quota).toMatchObject({ stale: true, remainingFraction: 0.9, observedAt: now - 1000 });
    // Because A's quota is still within the eligibility window, fixed priority picks A before B.
    const [firstUsable] = providerModelCatalog("gemini", [usableStale, geminiInput("fresh", [geminiModel("m", 0.4)])], now);
    expect(firstUsable.quota).toMatchObject({ stale: true, remainingFraction: 0.9, supportingAccounts: 2 });
    // When A's quota is expired (not usable), fixed priority falls back to fresh usable B.
    const expiredQuotas = antigravityModelQuotas([snapshotModel], now - 130_000);
    const unusableStale: ProviderCatalogInput = {
      account: account("stale", "gemini", expiredQuotas),
      quotas: expiredQuotas,
      models: [snapshotModel],
      fresh: false,
      observedAt: now - 130_000,
    };
    const [fresh] = providerModelCatalog("gemini", [unusableStale, geminiInput("fresh", [geminiModel("m", 0.4)])], now);
    expect(fresh.quota).not.toHaveProperty("stale");
    expect(fresh.remainingFraction).toBe(0.4);
    expect(fresh.quota).toMatchObject({ supportingAccounts: 2, quotaUsableAccounts: 1 });
    // An old snapshot is not trusted as a model source.
    expect(providerModelCatalog("gemini", [{ ...usableStale, observedAt: now - 7 * 3_600_000 }], now)).toEqual([]);
  });

  it("counts failed Codex accounts from fresh model access without borrowing their catalog or quota", () => {
    const busy: ProviderCatalogInput = {
      account: account("busy", "codex", { codex: quota([0, 300]) }, { modelAccess: { ids: ["gpt-codex"], observedAt: now - 1000, complete: true } }),
      quotas: { codex: quota([0, 300]) }, fresh: false,
    };
    const [model] = providerModelCatalog("codex", [codexInput("a", quota([70, 300])), busy], now);
    expect(model.quota).toMatchObject({ supportingAccounts: 2, quotaUsableAccounts: 2 });
    expect(model.quota!.windows![0].remainingFraction).toBeCloseTo(0.3);
    expect(providerModelCatalog("codex", [busy], now)).toEqual([]);
  });

  it("keeps tiny positive remaining quota positive", () => {
    const [window] = codexQuotaWindows({ limitMode: "auto" }, quota([99.99999, 300]));
    expect(window.remainingFraction).toBeGreaterThan(0);
    const [model] = providerModelCatalog("codex", [codexInput("a", quota([99.99999, 300]))], now);
    expect(model.quota).toMatchObject({ status: "available", quotaUsableAccounts: 1 });
  });

  it("treats a reached flag without windows as limited, and aligns flat availability with the effective status", () => {
    const reached = quota(null, null, { reached: true });
    const [limited] = providerModelCatalog("codex", [codexInput("a", reached)], now);
    expect(limited.quota).toMatchObject({ status: "limited", windows: [], quotaUsableAccounts: 0 });
    expect(limited.availability).toBe("limited");
    // A conflicting raw availability never overrides the account evidence.
    const [unknown] = providerModelCatalog("codex", [{ ...codexInput("b", undefined), models: [codexModel("gpt-codex", { availability: "available", remainingFraction: 1 })] }], now);
    expect(unknown.availability).toBe("unknown");
    expect(unknown).not.toHaveProperty("remainingFraction");
  });

  it("prefers a quota-usable stale account over an exhausted fresh one", () => {
    const exhausted = codexInput("fresh", quota([100, 300], [100, 10080], { reached: true }));
    const stale: ProviderCatalogInput = { ...codexInput("stale", quota([40, 300], [10, 10080])), fresh: false };
    const [model] = providerModelCatalog("codex", [exhausted, stale], now);
    expect(model.quota).toMatchObject({ stale: true, status: "available", quotaUsableAccounts: 1, supportingAccounts: 2 });
    expect(model.quota!.windows![0].remainingFraction).toBeCloseTo(0.6);
    expect(model.availability).toBe("available");
  });

  it("derives Gemini evidence from the same account's exact per-model quota when the model has no fraction", () => {
    const quotas = antigravityModelQuotas([geminiModel("m", 0.25, now + hour)], now - 1000);
    const bare = { ...geminiModel("m"), resetsAt: null };
    const [model] = providerModelCatalog("gemini", [{ account: account("a", "gemini", quotas), quotas, models: [bare], fresh: true, observedAt: now - 1000 }], now);
    expect(model).toMatchObject({ availability: "available", resetsAt: now + hour });
    expect(model.remainingFraction).toBeCloseTo(0.25);
    expect(model.quota).toMatchObject({ status: "available", observedAt: now - 1000, resetsAt: now + hour });
  });

  it("is bounded and contains no account identifiers or credentials", () => {
    const models = providerModelCatalog("codex", [codexInput("private-account-id", quota([1, 300], [2, 10080]))], now);
    const text = JSON.stringify(models);
    expect(text).not.toMatch(/private-account-id|secret-identity|example\.test|Label /);
    expect(models[0].quota!.windows!.length).toBeLessThanOrEqual(2);
    expect(Object.keys(models[0].quota!).sort()).toEqual(["observedAt", "quotaUsableAccounts", "scope", "sharedAcrossModels", "source", "status", "supportingAccounts", "windows"]);
  });
});

describe("Scheduler.providerModels", () => {
  it("keeps first usable stale snapshot when inspection fails, or falls back to fresh B once A's quota expires", async () => {
    const a = account("a", "gemini", antigravityModelQuotas([geminiModel("m", 0.9)], Date.now() - 1000), { gemini: { models: [geminiModel("m", 0.9)], observedAt: Date.now() - 1000 } });
    const b = account("b", "gemini", {});
    const fresh = antigravityModelQuotas([geminiModel("m", 0.2)], Date.now());
    const inspect = vi.fn(async (id: string) => {
      if (id === "a") throw new Error("busy");
      return { auth: {} as any, quotas: fresh, models: [geminiModel("m", 0.2)] };
    });
    const scheduler = Object.create(Scheduler.prototype) as any;
    Object.assign(scheduler, { store: { data: { accounts: [a, b] } }, accounts: { inspect }, log: vi.fn(), catalogSnapshots: new Map() });
    const [firstModel] = await scheduler.providerModels("gemini");
    expect(inspect).toHaveBeenCalledTimes(2);
    expect(firstModel.remainingFraction).toBe(0.9);
    expect(firstModel.quota).toMatchObject({ stale: true, remainingFraction: 0.9, supportingAccounts: 2, quotaUsableAccounts: 2 });

    // Once A's cached quota ages out beyond eligibility TTL, B becomes the first usable account.
    a.quotas = antigravityModelQuotas([geminiModel("m", 0.9)], Date.now() - 130_000);
    const [fallbackModel] = await scheduler.providerModels("gemini");
    expect(fallbackModel.remainingFraction).toBe(0.2);
    expect(fallbackModel.quota).toMatchObject({ remainingFraction: 0.2, supportingAccounts: 2, quotaUsableAccounts: 1 });
    expect(fallbackModel.quota).not.toHaveProperty("stale");
  });

  it("clears stale catalog snapshot when inspection returns an empty model catalog", async () => {
    let empty = false;
    const a = account("a", "gemini", {});
    const inspect = vi.fn(async () => {
      if (empty) return { auth: {} as any, quotas: {}, models: [] };
      return { auth: {} as any, quotas: antigravityModelQuotas([geminiModel("m", 0.9)], Date.now()), models: [geminiModel("m", 0.9)] };
    });
    const scheduler = Object.create(Scheduler.prototype) as any;
    Object.assign(scheduler, { store: { data: { accounts: [a] } }, accounts: { inspect }, log: vi.fn(), catalogSnapshots: new Map() });
    expect(await scheduler.providerModels("gemini")).toHaveLength(1);
    empty = true;
    expect(await scheduler.providerModels("gemini")).toEqual([]);
    expect(scheduler.catalogSnapshots.has("a")).toBe(false);
  });

  it("preserves newer local exhaustion when falling back to an older Gemini snapshot", async () => {
    const t0 = Date.now() - 5000;
    const a = account("a", "gemini", antigravityModelQuotas([geminiModel("gemini-3.1-pro-high", 0.8)], t0));
    let fail = false;
    const inspect = vi.fn(async () => {
      if (fail) throw new Error("transient inspection failure");
      return { auth: {} as any, quotas: antigravityModelQuotas([geminiModel("gemini-3.1-pro-high", 0.8)], t0), models: [geminiModel("gemini-3.1-pro-high", 0.8)] };
    });
    const scheduler = Object.create(Scheduler.prototype) as any;
    Object.assign(scheduler, { store: { data: { accounts: [a] } }, accounts: { inspect }, log: vi.fn(), catalogSnapshots: new Map() });
    expect((await scheduler.providerModels("gemini"))[0].availability).toBe("available");
    // Simulate runtime exhaustion recorded after the snapshot was captured.
    a.quotas["gemini:gemini-3.1-pro-high"] = {
      limitId: "gemini:gemini-3.1-pro-high", primary: null, secondary: null, observedAt: Date.now(), reached: true,
    };
    fail = true;
    const [staleLimited] = await scheduler.providerModels("gemini");
    expect(staleLimited).toMatchObject({ availability: "limited", remainingFraction: 0 });
    expect(staleLimited.quota).toMatchObject({ stale: true, status: "limited", quotaUsableAccounts: 0 });
  });
});

describe("Scheduler private catalog snapshots", () => {
  it("keeps a sole busy Codex account's last real catalog with honest stale quota, and never exposes auth", async () => {
    const q = quota([30, 300], [10, 10080], { observedAt: Date.now() - 5000 });
    const a = account("a", "codex", { codex: q }, { modelAccess: { ids: ["gpt-codex"], observedAt: Date.now(), complete: true } });
    let busy = false;
    const inspect = vi.fn(async () => {
      if (busy) throw new Error("client is using this account");
      return { auth: { access_token: "secret-token" } as any, quotas: { codex: q }, models: [codexModel("gpt-codex", { description: "real", supportedReasoningEfforts: [{ reasoningEffort: "high", description: "high" }] })] };
    });
    const scheduler = Object.create(Scheduler.prototype) as any;
    Object.assign(scheduler, { store: { data: { accounts: [a] } }, accounts: { inspect }, log: vi.fn(), catalogSnapshots: new Map() });
    expect(await scheduler.providerModels("codex")).toHaveLength(1);
    busy = true;
    const [model] = await scheduler.providerModels("codex");
    expect(model).toMatchObject({ description: "real", supportedReasoningEfforts: [{ reasoningEffort: "high" }] });
    expect(model.quota).toMatchObject({ stale: true, observedAt: q.observedAt, supportingAccounts: 1 });
    expect(JSON.stringify(model)).not.toMatch(/secret-token|example\.test/);
  });
});