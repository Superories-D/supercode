import type { Job } from "../shared/types";
import type { TeamAssignment } from "../shared/team-execution";
import type { SubagentPolicy } from "../shared/subagents";
import { providerOf, type Provider, type ProviderModel } from "../shared/providers";

/** One resolution policy for structured and free-text children. No model substitution. */
export function resolveTeamAssignment(root: Job, policy: SubagentPolicy, input: TeamAssignment,
  catalog: ProviderModel[]): { provider: Provider; model: string; effort: string; name?: string } {
  const rootProvider = providerOf(root), provider = policy.provider || input.provider || rootProvider;
  if (policy.provider && input.provider && input.provider !== policy.provider) throw Error("用户已固定子代理平台");
  const pinnedProvider = policy.provider || rootProvider;
  const modelPin = provider === pinnedProvider ? policy.model : undefined;
  const effortPin = provider === pinnedProvider ? policy.effort : undefined;
  if (modelPin && input.model && input.model !== modelPin) throw Error("用户已固定子代理模型");
  if (effortPin && input.effort && input.effort !== effortPin) throw Error("用户已固定子代理推理强度");
  const inherit = provider === rootProvider && !modelPin && !input.model;
  const requested = modelPin || input.model || (inherit ? root.model : undefined);
  const available = catalog.filter(entry => entry.availability !== "limited" && entry.quota?.quotaUsableAccounts !== 0);
  const entry = requested ? catalog.find(row => row.id === requested || row.model === requested)
    : available.find(row => row.isDefault) || available[0];
  if (!entry) throw Error(requested ? `模型 ${requested} 尚无可核实的目录记录` : "目标平台暂未观测到可用模型，请刷新模型目录");
  const supports = entry.supportedReasoningEfforts || [];
  const effort = effortPin || input.effort || (provider === "codex" && inherit ? root.effort : supports.length ? entry.defaultReasoningEffort : "") || "";
  if (provider === "gemini" && !supports.length && effort) throw Error("所选 Gemini 模型不支持独立推理强度设置");
  if (effort && supports.length && !supports.some(level => level.reasoningEffort === effort)) throw Error("所选模型不支持此推理强度");
  return { provider, model: entry.model || entry.id, effort, name: input.name };
}
