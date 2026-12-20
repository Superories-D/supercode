import { describe, expect, it } from "vitest";
import { antigravityModelQuotas, antigravityModels, antigravityQuotaSummary } from "../src/core/antigravity-models";

describe("Antigravity model response parsing", () => {
  it("preserves exact official model IDs, names, quotas, and supported effort suffixes", () => {
    const models = antigravityModels({ models: {
      "gemini-4-carbon": { displayName: "Gemini 4 Carbon", quotaInfo: { remainingFraction: 0.75, resetTime: "2027-03-04T05:06:07Z" } },
      "gemini-4-argon-low": { displayName: "Gemini 4 Argon Low", quotaInfo: { remainingFraction: 0 } },
      "gemini-4-hydrogen-xhigh": { displayName: "Gemini 4 Hydrogen XHigh", quotaInfo: { remainingFraction: 1 } },
      "vendor-new-model-medium": { displayName: "Future Model", quotaInfo: { remainingFraction: 0.5 } },
    } });

    expect(models.map(model => model.id)).toEqual([
      "gemini-4-carbon", "gemini-4-argon-low", "gemini-4-hydrogen-xhigh", "vendor-new-model-medium",
    ]);
    expect(models[0]).toMatchObject({
      model: "gemini-4-carbon", displayName: "Gemini 4 Carbon", provider: "gemini",
      availability: "available", remainingFraction: 0.75, resetsAt: Date.parse("2027-03-04T05:06:07Z"),
      defaultReasoningEffort: "", supportedReasoningEfforts: [],
    });
    expect(models[1]).toMatchObject({
      id: "gemini-4-argon-low", availability: "limited", defaultReasoningEffort: "low",
      supportedReasoningEfforts: [{ reasoningEffort: "low", description: "low" }],
    });
    expect(models[2]).toMatchObject({ defaultReasoningEffort: "xhigh", supportedReasoningEfforts: [{ reasoningEffort: "xhigh" }] });
    expect(models[3]).toMatchObject({ id: "vendor-new-model-medium", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }] });
  });

  it("uses only each response's account-specific catalog and skips explicit unavailable records", () => {
    const first = antigravityModels({ models: { "account-one-only": {}, "disabled-model": { disabled: true } } });
    const second = antigravityModels({ models: { "account-two-only": {}, "unavailable-model": { availability: "unavailable" } } });
    expect(first.map(model => model.id)).toEqual(["account-one-only"]);
    expect(second.map(model => model.id)).toEqual(["account-two-only"]);
    expect(first[0].availability).toBe("unknown");
    expect(second[0].availability).toBe("unknown");
  });

  it("treats malformed quota values as unknown rather than exhausted", () => {
    const models = antigravityModels({ models: {
      "string-fraction": { quotaInfo: { remainingFraction: "0" } },
      "nan-fraction": { quotaInfo: { remainingFraction: Number.NaN } },
      "out-of-range": { quotaInfo: { remainingFraction: 2 } },
      "actual-zero": { quotaInfo: { remainingFraction: 0, resetTime: "not a date" } },
    } });
    expect(models.slice(0, 3).map(model => model.availability)).toEqual(["unknown", "unknown", "unknown"]);
    expect(models.slice(0, 3).every(model => model.remainingFraction === undefined)).toBe(true);
    expect(models[3]).toMatchObject({ availability: "limited", remainingFraction: 0, resetsAt: null });

    const quotas = antigravityModelQuotas(models, 1234);
    expect(quotas["gemini:string-fraction"]).toBeUndefined();
    expect(quotas["gemini:nan-fraction"]).toBeUndefined();
    expect(quotas["gemini:out-of-range"]).toBeUndefined();
    expect(quotas["gemini:actual-zero"]).toMatchObject({
      limitId: "gemini:actual-zero", observedAt: 1234, reached: true,
      primary: { usedPercent: 100, windowDurationMins: null, resetsAt: null }, secondary: null,
    });
    expect(quotas.gemini).toMatchObject({ limitId: "gemini", primary: null, reached: false });
  });

  it("builds independent model quotas and claims aggregate exhaustion only when all fractions are known zero", () => {
    const observedAt = 4567;
    const knownZero = antigravityModelQuotas(antigravityModels({ models: {
      "gemini-4-argon": { quotaInfo: { remainingFraction: 0 } },
      "gemini-4-hydrogen": { quotaInfo: { remainingFraction: 0 } },
    } }), observedAt);
    expect(knownZero["gemini:gemini-4-argon"]).toMatchObject({ reached: true, observedAt });
    expect(knownZero["gemini:gemini-4-hydrogen"]).toMatchObject({ reached: true, observedAt });
    expect(knownZero.gemini).toMatchObject({ primary: null, reached: true });

    const oneAvailable = antigravityModelQuotas(antigravityModels({ models: {
      "gemini-4-argon": { quotaInfo: { remainingFraction: 0 } },
      "gemini-4-hydrogen": { quotaInfo: { remainingFraction: 0.2 } },
    } }), observedAt);
    expect(oneAvailable["gemini:gemini-4-hydrogen"]).toMatchObject({
      primary: { usedPercent: 80, windowDurationMins: null }, reached: false,
    });
    expect(oneAvailable.gemini).toMatchObject({ primary: null, reached: false });
  });

  it("returns no models for malformed top-level response shapes", () => {
    expect(antigravityModels(null)).toEqual([]);
    expect(antigravityModels({ models: [] })).toEqual([]);
    expect(antigravityModels({ models: { broken: null } })).toEqual([]);
  });

  it("respects the server's agent catalog and default rather than offering image-only service models",()=>{
    const models=antigravityModels({defaultAgentModelId:"gemini-4-argon",agentModelSorts:[{groups:[{modelIds:["gemini-4-argon","gemini-4-hydrogen"]}]}],models:{
      "gemini-4-argon":{description:"Account's default coding model",quotaInfo:{remainingFraction:1}},
      "gemini-4-hydrogen":{quotaInfo:{remainingFraction:0.5}},
      "image-service-only":{quotaInfo:{remainingFraction:1}},
    }});
    expect(models.map(model=>model.id)).toEqual(["gemini-4-argon","gemini-4-hydrogen"]);
    expect(models[0]).toMatchObject({isDefault:true,description:"Account's default coding model"});
  });

  it("keeps a small positive balance eligible instead of rounding it to exhaustion", () => {
    const models=antigravityModels({models:{"gemini-4-argon-high":{quotaInfo:{remainingFraction:0.000001}}}});
    const quota=antigravityModelQuotas(models,123)["gemini:gemini-4-argon-high"];
    expect(quota.reached).toBe(false);
    expect(quota.primary!.usedPercent).toBeLessThan(100);
  });

  it("parses retrieveUserQuotaSummary pool windows, isolates Argon, and merges partial groups", () => {
    const t5h = "2027-03-04T05:00:00Z";
    const tWeekly = "2027-03-10T00:00:00Z";
    const tClaudeWeekly = "2027-03-11T00:00:00Z";
    const tArgonWeekly = "2027-03-12T00:00:00Z";
    const summaryResponse = {
      groups: [
        { displayName: "Claude/GPT", buckets: [
          { bucketId: "3p-5h", window: "5h", remainingFraction: 0.6, resetTime: t5h },
        ] },
        { displayName: "Gemini", buckets: [
          { bucketId: "gemini-5h", window: "5h", remainingFraction: 0.9, resetTime: t5h },
          { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0.4, resetTime: tWeekly },
        ] },
        { displayName: "Third Party Weekly", buckets: [
          { bucketId: "3p-weekly", window: "weekly", remainingFraction: 0, resetTime: tClaudeWeekly },
        ] },
        { displayName: "Argon", buckets: [
          { bucketId: "gemini-argon-wtu-weekly", window: "weekly", remainingFraction: 0.85, resetTime: tArgonWeekly },
        ] },
      ],
    };

    const parsed = antigravityQuotaSummary(summaryResponse);
    expect(parsed.gemini).toMatchObject({ poolId: "gemini", status: "available", remainingFraction: 0.4, resetsAt: Date.parse(tWeekly) });
    expect(parsed["claude-gpt"]).toMatchObject({ poolId: "claude-gpt", status: "limited", remainingFraction: 0, resetsAt: Date.parse(tClaudeWeekly) });
    expect(parsed["gemini-argon"]).toMatchObject({ poolId: "gemini-argon", status: "available", remainingFraction: 0.85, resetsAt: Date.parse(tArgonWeekly) });
    expect(parsed["gemini-argon"]?.windows).toEqual([
      { kind: "weekly", minutes: 10080, bucketId: "gemini-argon-wtu-weekly", remainingFraction: 0.85, resetsAt: Date.parse(tArgonWeekly) },
    ]);

    const models = antigravityModels({ models: {
      "gemini-3.1-pro-high": { quotaInfo: { remainingFraction: 1 } },
      "claude-sonnet-4-6": { quotaInfo: { remainingFraction: 1 } },
      "gemini-4-argon-high": { quotaInfo: { remainingFraction: 0.2 } },
    } }, summaryResponse);
    const byId = Object.fromEntries(models.map(m => [m.id, m]));
    expect(byId["gemini-3.1-pro-high"]).toMatchObject({ availability: "available", remainingFraction: 0.4 });
    expect(byId["gemini-3.1-pro-high"].quota).toMatchObject({ source: "antigravityQuotaSummary", sharedAcrossModels: true, poolId: "gemini" });
    expect(byId["claude-sonnet-4-6"]).toMatchObject({ availability: "limited", remainingFraction: 0, resetsAt: Date.parse(tClaudeWeekly) });
    expect(byId["claude-sonnet-4-6"].quota).toMatchObject({ source: "antigravityQuotaSummary", sharedAcrossModels: true, poolId: "claude-gpt", status: "limited" });
    expect(byId["gemini-4-argon-high"]).toMatchObject({ availability: "available", remainingFraction: 0.85, resetsAt: Date.parse(tArgonWeekly) });
    expect(byId["gemini-4-argon-high"].quota).toMatchObject({ source: "antigravityQuotaSummary", sharedAcrossModels: true, poolId: "gemini-argon" });
  });

  it("keeps missing, disabled, or unfractioned windows unknown rather than claiming available or limited", () => {
    const t5h = "2027-03-04T05:00:00Z";
    const parsed = antigravityQuotaSummary({
      groups: [
        { buckets: [
          { bucketId: "gemini-5h", window: "5h", remainingFraction: 0.8, resetTime: t5h },
          { bucketId: "gemini-weekly", window: "weekly", remainingFraction: 0, disabled: true, resetTime: "2027-03-10T00:00:00Z" },
        ] },
        { buckets: [
          { bucketId: "3p-5h", window: "weekly", remainingFraction: 0.5, resetTime: t5h },
          { bucketId: "3p-weekly", window: "weekly", remainingAmount: "120", resetTime: "2027-03-11T00:00:00Z" },
        ] },
      ],
    });
    expect(parsed.gemini).toMatchObject({
      poolId: "gemini", status: "unknown", missingWindows: ["weekly"],
      windows: [{ kind: "fiveHour", minutes: 300, bucketId: "gemini-5h", remainingFraction: 0.8, resetsAt: Date.parse(t5h) }],
    });
    expect(parsed.gemini?.remainingFraction).toBeUndefined();
    // Wrong-window 3p-5h is rejected; remainingAmount-only 3p-weekly keeps remainingFraction unknown.
    expect(parsed["claude-gpt"]).toMatchObject({
      poolId: "claude-gpt", status: "unknown", missingWindows: ["fiveHour", "weekly"],
      windows: [{ kind: "weekly", minutes: 10080, bucketId: "3p-weekly", resetsAt: Date.parse("2027-03-11T00:00:00Z") }],
    });
    expect(parsed["claude-gpt"]?.windows[0]).not.toHaveProperty("remainingFraction");
  });

  it("does not let partial summary override raw model zero exhaustion", () => {
    const tRaw = "2027-03-04T06:00:00Z";
    const summaryResponse = { groups: [{ buckets: [{ bucketId: "gemini-5h", window: "5h", remainingFraction: 0.8, resetTime: "2027-03-04T05:00:00Z" }] }] };
    const models = antigravityModels({ models: {
      "gemini-3.1-pro-high": { quotaInfo: { remainingFraction: 0, resetTime: tRaw } },
    } }, summaryResponse);
    expect(models[0]).toMatchObject({ availability: "limited", remainingFraction: 0 });
    expect(models[0].quota).toMatchObject({ status: "limited", quotaUsableAccounts: 0, remainingFraction: 0, missingWindows: ["weekly"] });
    const quotas = antigravityModelQuotas(models, 999, summaryResponse);
    expect(quotas["gemini:gemini-3.1-pro-high"]).toMatchObject({ reached: true });
  });
});
