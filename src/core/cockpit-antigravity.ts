import { promises as fs } from "node:fs";
import type { Job } from "../shared/types";
import type { ProviderModel } from "../shared/providers";
import { modelDescription } from "../shared/model-guidance";
import { clearAntigravityCredentials, prepareAntigravityProfile } from "./antigravity-profile";
import { initializeAntigravity } from "./gemini-api";
import { GeminiRpc } from "./gemini-rpc";

type OptionValue = { value: string; name?: string };

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() && value.length <= 200 && !/[\r\n\0]/.test(value)
    ? value.trim()
    : undefined;
}

function optionValues(values: unknown, depth = 0): OptionValue[] {
  if (!Array.isArray(values) || depth > 4) return [];
  const found: OptionValue[] = [];
  for (const value of values) {
    const item = object(value);
    if (!item) continue;
    const id = text(item.value);
    if (id) found.push({ value: id, ...(text(item.name) ? { name: text(item.name) } : {}) });
    found.push(...optionValues(item.options, depth + 1));
  }
  return found;
}

function configOption(session: Record<string, unknown>, category: string) {
  const options = Array.isArray(session.configOptions) ? session.configOptions : [];
  return options.map(object).find(option => option?.type === "select" && (option.id === category || option.category === category));
}

function effortSuffix(model: string) {
  return /-(low|medium|high|xhigh|max)$/.exec(model)?.[1] ?? "";
}

/**
 * Convert only native ACP metadata into Relay's public model catalog. The
 * conversion intentionally has no quota, user identity, or token fields.
 */
export function cockpitAntigravityModels(sessionResult: unknown): ProviderModel[] {
  const session = object(sessionResult) ?? {};
  const selector = configOption(session, "model");
  const thought = configOption(session, "thought_level");
  const selectorValues = optionValues(selector?.options);
  const effortValues = [...new Set(optionValues(thought?.options).map(option => option.value))];
  const currentModel = text(object(session.models)?.currentModelId) ?? text(selector?.currentValue);
  const currentEffort = text(thought?.currentValue);
  const discovered = new Map<string, { displayName?: string }>();
  const rawModels = object(session.models)?.availableModels;
  if (Array.isArray(rawModels)) {
    for (const raw of rawModels) {
      const item = object(raw);
      const id = text(item?.modelId) ?? text(item?.id) ?? text(item?.model);
      if (id) discovered.set(id, { displayName: text(item?.displayName) ?? text(item?.name) });
    }
  }
  for (const option of selectorValues) if (!discovered.has(option.value)) discovered.set(option.value, { displayName: option.name });

  const models: ProviderModel[] = [];
  for (const [id, metadata] of discovered) {
    const suffix = effortSuffix(id);
    const supportedReasoningEfforts = suffix
      ? [{ reasoningEffort: suffix, description: suffix }]
      : effortValues.map(reasoningEffort => ({ reasoningEffort, description: reasoningEffort }));
    const defaultReasoningEffort = suffix || (currentEffort && effortValues.includes(currentEffort) ? currentEffort : supportedReasoningEfforts[0]?.reasoningEffort ?? "");
    models.push({
      id,
      model: id,
      displayName: metadata.displayName || id,
      description: modelDescription(id, "Reported by the active native Antigravity CLI sign-in."),
      provider: "gemini",
      ...(id === currentModel ? { isDefault: true } : {}),
      defaultReasoningEffort,
      supportedReasoningEfforts,
      availability: "unknown",
    });
  }
  return models;
}

/**
 * Query the local agy session under a private Supercode profile. The native
 * credential stays in the native system store. No credential file is read,
 * copied, or written by this operation.
 */
export async function probeCockpitAntigravity(cli: string, home: string): Promise<ProviderModel[]> {
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  const probeJob = { id: "cockpit-antigravity-probe", cwd: home, sandbox: "readOnly", approvalPolicy: "never" } as Job;
  const args = await prepareAntigravityProfile(home, probeJob);
  let rpc: GeminiRpc | undefined;
  try {
    rpc = await GeminiRpc.open(cli, home, args);
    await initializeAntigravity(rpc);
    const session = await rpc.call("session/new", { cwd: home, mcpServers: [] });
    const models = cockpitAntigravityModels(session);
    if (!models.length)
      throw Object.assign(Error("Antigravity CLI 未返回当前登录可用的模型目录"), { kind: "auth" });
    return models;
  } finally {
    try { await rpc?.close(); }
    finally { await clearAntigravityCredentials(home).catch(() => {}); }
  }
}
