import type { Provider, ProviderModel } from "./providers";

/** A view of a model family. Only variants contain authoritative execution/quota records. */
export interface ModelGroup extends ProviderModel {
  variants: ProviderModel[];
}

const effortOrder = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
const effortSuffix = /-(low|medium|high|xhigh|max)$/;

function efforts(model: ProviderModel): ProviderModel["supportedReasoningEfforts"] {
  if (model.supportedReasoningEfforts.length) return model.supportedReasoningEfforts;
  return model.defaultReasoningEffort
    ? [{ reasoningEffort: model.defaultReasoningEffort, description: model.defaultReasoningEffort }]
    : [];
}

function supports(model: ProviderModel, effort: string): boolean {
  return efforts(model).some(value => value.reasoningEffort === effort);
}

function variantSuffix(model: ProviderModel): RegExpExecArray | null {
  const suffix = effortSuffix.exec(model.model);
  return suffix && supports(model, suffix[1]) ? suffix : null;
}

function familyName(model: ProviderModel): string {
  const suffix = variantSuffix(model);
  if (!suffix) return model.displayName;
  // Catalogs use both "Argon (Medium)" and "Argon medium", or the raw ID.
  const name = model.displayName.replace(
    /(?:\s*\(\s*(?:low|medium|high|xhigh|max)\s*\)|[\s-]+(?:low|medium|high|xhigh|max))$/i,
    "",
  ).trim();
  return name || model.displayName;
}

function buildGroup(variants: ProviderModel[]): ModelGroup {
  const representative = variants.find(model => model.isDefault)
    ?? variants.find(model => variantSuffix(model)?.[1] === "medium")
    ?? variants.find(model => supports(model, "medium"))
    ?? variants[0];
  const supported = new Map<string, ProviderModel["supportedReasoningEfforts"][number]>();
  for (const variant of variants) {
    for (const effort of efforts(variant)) {
      if (!supported.has(effort.reasoningEffort)) supported.set(effort.reasoningEffort, effort);
    }
  }
  const supportedReasoningEfforts = [...supported.values()].sort((left, right) => {
    const rank = (effort: string) => {
      const index = effortOrder.indexOf(effort);
      return index < 0 ? effortOrder.length : index;
    };
    return rank(left.reasoningEffort) - rank(right.reasoningEffort);
  });
  const defaultReasoningEffort = supports(representative, representative.defaultReasoningEffort)
    ? representative.defaultReasoningEffort
    : supported.has("medium") ? "medium" : supportedReasoningEfforts[0]?.reasoningEffort ?? "";
  const group: ModelGroup = {
    ...representative,
    displayName: familyName(representative),
    variants,
    supportedReasoningEfforts,
    defaultReasoningEffort,
    hidden: variants.every(model => model.hidden === true),
    isDefault: variants.some(model => model.isDefault === true),
  };
  // A representative's quota must not masquerade as a family's shared quota.
  // Keep this tuple only when all variants report the same values. Consumers
  // needing a selected effort's quota should look up its resolved concrete ID.
  const quotaFields = ["availability", "remainingFraction", "resetsAt"] as const;
  if (!variants.every(model => quotaFields.every(key => Object.is(model[key], representative[key])))) {
    for (const key of quotaFields) delete group[key];
  }
  return group;
}

/** Group Gemini families for display without changing catalog or executable IDs. */
export function groupProviderModels(models: ProviderModel[], provider?: Provider): ModelGroup[] {
  const groups: (ModelGroup | ProviderModel[])[] = [];
  const families = new Map<string, ProviderModel[]>();
  for (const model of models) {
    if ((model.provider ?? provider ?? "codex") !== "gemini") {
      groups.push({ ...model, variants: [model] });
      continue;
    }
    const suffix = variantSuffix(model);
    const family = suffix ? model.model.slice(0, suffix.index) : model.model;
    const existing = families.get(family);
    if (existing) existing.push(model);
    else {
      const variants = [model];
      families.set(family, variants);
      groups.push(variants);
    }
  }
  return groups.map(group => Array.isArray(group) ? buildGroup(group) : group);
}

/** Resolve only to a reported variant and effort; unsupported input uses a supported default. */
export function resolveModelVariant(group: ModelGroup, effort: string): { model: string; effort: string } {
  const variants = group.variants.length ? group.variants : [group];
  const supported = (value: string) => variants.some(model => supports(model, value));
  const selectedEffort = supported(effort) ? effort
    : supported(group.defaultReasoningEffort) ? group.defaultReasoningEffort
    : variants.flatMap(efforts)[0]?.reasoningEffort ?? "";
  const model = variants.find(model => supports(model, selectedEffort) && variantSuffix(model)?.[1] === selectedEffort)
    ?? variants.find(model => model.model === group.model && supports(model, selectedEffort))
    ?? variants.find(model => supports(model, selectedEffort))
    ?? variants.find(model => model.model === group.model)
    ?? variants[0];
  return { model: model.model, effort: selectedEffort };
}

/** Find a family from a persisted representative ID or any concrete variant ID. */
export function findModelGroup(groups: ModelGroup[], model: string): ModelGroup | undefined {
  return groups.find(group => group.id === model || group.model === model
    || group.variants.some(variant => variant.id === model || variant.model === model));
}
