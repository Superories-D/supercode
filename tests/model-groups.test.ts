import { describe, expect, it } from "vitest";
import { antigravityModels } from "../src/core/antigravity-models";
import { findModelGroup, groupProviderModels, resolveModelVariant } from "../src/shared/model-groups";
import type { ProviderModel } from "../src/shared/providers";

function variant(effort: string, overrides: Partial<ProviderModel> = {}): ProviderModel {
  return {
    id: `gemini-4-argon-${effort}`,
    model: `gemini-4-argon-${effort}`,
    displayName: `Gemini 4 Argon (${effort[0].toUpperCase()}${effort.slice(1)})`,
    description: "Reported model",
    provider: "gemini",
    defaultReasoningEffort: effort,
    supportedReasoningEfforts: [{ reasoningEffort: effort, description: `${effort} effort` }],
    ...overrides,
  };
}

describe("view-only model families", () => {
  it("groups and orders only reported efforts and dispatches each exact executable ID", () => {
    const models = [variant("high"), variant("low"), variant("xhigh"), variant("medium")];
    const before = structuredClone(models);
    const groups = groupProviderModels(models);
    expect(groups).toHaveLength(1);
    const [group] = groups;
    expect(group).toMatchObject({
      id: "gemini-4-argon-medium", model: "gemini-4-argon-medium",
      displayName: "Gemini 4 Argon", defaultReasoningEffort: "medium",
      hidden: false, isDefault: false,
    });
    expect(group.supportedReasoningEfforts.map(value => value.reasoningEffort)).toEqual(["low", "medium", "high", "xhigh"]);
    expect(group.variants).toEqual(models);
    for (const effort of ["low", "medium", "high", "xhigh"]) {
      expect(resolveModelVariant(group, effort)).toEqual({ model: `gemini-4-argon-${effort}`, effort });
    }
    expect(models).toEqual(before);
  });

  it("uses the actual default variant, preserves unknown metadata and aggregates visibility", () => {
    const low = { ...variant("low", { isDefault: true, hidden: true }), futureMetadata: { tokenLimit: 123 } };
    const medium = variant("medium");
    const [group] = groupProviderModels([medium, low]);
    expect(group).toMatchObject({
      id: low.id, model: low.model, isDefault: true, hidden: false,
      defaultReasoningEffort: "low", futureMetadata: { tokenLimit: 123 },
    });
    expect(group.variants[1]).toBe(low);
    expect(resolveModelVariant(group, "unsupported")).toEqual({ model: low.model, effort: "low" });
    expect(groupProviderModels([variant("low", { hidden: true }), variant("high", { hidden: true })])[0].hidden).toBe(true);
  });

  it("keeps Codex entries isolated even when their IDs and effort metadata resemble variants", () => {
    const models = [variant("low", { provider: "codex" }), variant("medium", { provider: "codex" })];
    const groups = groupProviderModels(models, "gemini");
    expect(groups).toEqual(models.map(model => ({ ...model, variants: [model] })));
    expect(resolveModelVariant(groups[0], "medium")).toEqual({ model: models[0].model, effort: "low" });
    expect(groupProviderModels(models.map(model => ({ ...model, provider: undefined })))).toHaveLength(2);
  });

  it("uses an explicit provider for records that lack one and isolates different families", () => {
    const models = [variant("low", { provider: undefined }), variant("medium", { provider: undefined }),
      variant("xhigh", { id: "gemini-4-hydrogen-xhigh", model: "gemini-4-hydrogen-xhigh", displayName: "Gemini 4 Hydrogen xhigh", provider: undefined })];
    const groups = groupProviderModels(models, "gemini");
    expect(groups.map(group => group.displayName)).toEqual(["Gemini 4 Argon", "Gemini 4 Hydrogen"]);
    expect(groups.map(group => group.variants.length)).toEqual([2, 1]);
    expect(resolveModelVariant(groups[1], "medium")).toEqual({ model: "gemini-4-hydrogen-xhigh", effort: "xhigh" });
  });

  it("never invents medium or an absent variant when efforts are unsupported", () => {
    const [group] = groupProviderModels([variant("low"), variant("high")]);
    expect(group.defaultReasoningEffort).toBe("low");
    expect(group.supportedReasoningEfforts.map(value => value.reasoningEffort)).toEqual(["low", "high"]);
    expect(resolveModelVariant(group, "medium")).toEqual({ model: "gemini-4-argon-low", effort: "low" });
    const [invalidDefault] = groupProviderModels([variant("high", { defaultReasoningEffort: "medium" })]);
    expect(resolveModelVariant(invalidDefault, "medium")).toEqual({ model: "gemini-4-argon-high", effort: "high" });
  });

  it("does not infer effort suffixes from arbitrary names without supporting metadata", () => {
    const models = [variant("high", { defaultReasoningEffort: "", supportedReasoningEfforts: [] }),
      variant("low", { defaultReasoningEffort: "", supportedReasoningEfforts: [] })];
    const groups = groupProviderModels(models);
    expect(groups).toHaveLength(2);
    expect(groups[0].displayName).toBe(models[0].displayName);
    expect(groups[0].supportedReasoningEfforts).toEqual([]);
    expect(resolveModelVariant(groups[0], "high")).toEqual({ model: models[0].model, effort: "" });
  });

  it("accepts a reported default as suffix evidence when the supported list is empty", () => {
    const [group] = groupProviderModels([variant("low", { supportedReasoningEfforts: [] }), variant("medium")]);
    expect(group.variants).toHaveLength(2);
    expect(resolveModelVariant(group, "low")).toEqual({ model: "gemini-4-argon-low", effort: "low" });
  });

  it("preserves a multi-effort executable ID and its effort descriptions", () => {
    const model = variant("medium", {
      id: "catalog-alias", model: "gemini-4-argon", displayName: "Gemini 4 Argon",
      supportedReasoningEfforts: [
        { reasoningEffort: "low", description: "Fast" }, { reasoningEffort: "medium", description: "Balanced" },
        { reasoningEffort: "high", description: "Thorough" },
      ],
    });
    const [group] = groupProviderModels([model]);
    expect(group.supportedReasoningEfforts).toEqual(model.supportedReasoningEfforts);
    expect(resolveModelVariant(group, "high")).toEqual({ model: model.model, effort: "high" });
    expect(findModelGroup([group], "catalog-alias")).toBe(group);
    expect(findModelGroup([group], model.model)).toBe(group);
  });

  it("finds a group from each original ID or executable model and leaves missing IDs absent", () => {
    const models = [variant("low", { id: "alias-low" }), variant("medium")];
    const groups = groupProviderModels(models);
    for (const model of models) {
      expect(findModelGroup(groups, model.id)).toBe(groups[0]);
      expect(findModelGroup(groups, model.model)).toBe(groups[0]);
    }
    expect(findModelGroup(groups, "gemini-4-argon")).toBeUndefined();
    expect(groupProviderModels([])).toEqual([]);
  });

  it("omits heterogeneous group quotas while preserving every variant's availability and quota", () => {
    const models = [
      variant("low", { availability: "limited", remainingFraction: 0, resetsAt: 100 }),
      variant("medium", { availability: "available", remainingFraction: 0.8, resetsAt: 200 }),
    ];
    const [group] = groupProviderModels(models);
    for (const key of ["availability", "remainingFraction", "resetsAt"]) expect(group).not.toHaveProperty(key);
    expect(group.variants).toEqual(models);
    expect(group.variants.find(model => model.model === resolveModelVariant(group, "low").model)).toMatchObject({
      availability: "limited", remainingFraction: 0, resetsAt: 100,
    });
  });

  it("retains only identical quota tuples, including explicit zero and null", () => {
    const quota = { availability: "limited", remainingFraction: 0, resetsAt: null } as const;
    expect(groupProviderModels([variant("low", quota), variant("high", quota)])[0]).toMatchObject(quota);
    const [partial] = groupProviderModels([variant("low", quota), variant("high", { availability: "unknown" })]);
    expect(partial).not.toHaveProperty("remainingFraction");
    const [differentReset] = groupProviderModels([variant("low", quota), variant("high", { ...quota, resetsAt: 100 })]);
    expect(differentReset).not.toHaveProperty("availability");
  });

  it("groups actual Antigravity catalog output and plain labels without altering quota keys", () => {
    const models = antigravityModels({ models: {
      "gemini-4-argon-low": { displayName: "Gemini 4 Argon Low", quotaInfo: { remainingFraction: 0 } },
      "gemini-4-argon-medium": { displayName: "Gemini 4 Argon (Medium)", quotaInfo: { remainingFraction: 1 } },
      "gemini-4-hydrogen-medium": { displayName: "Gemini 4 Hydrogen medium" },
      "gemini-4-hydrogen-xhigh": { displayName: "Gemini 4 Hydrogen XHigh" },
    } });
    const groups = groupProviderModels(models);
    expect(groups.map(group => group.displayName)).toEqual(["Gemini 4 Argon", "Gemini 4 Hydrogen"]);
    expect(resolveModelVariant(groups[0], "low")).toEqual({ model: "gemini-4-argon-low", effort: "low" });
    expect(resolveModelVariant(groups[1], "xhigh")).toEqual({ model: "gemini-4-hydrogen-xhigh", effort: "xhigh" });
    expect(groups.flatMap(group => group.variants).map(model => `gemini:${model.model}`)).toEqual(models.map(model => `gemini:${model.model}`));
  });
});
