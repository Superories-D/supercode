import { z } from "zod";
import type { Job } from "./types";
import {providerOf, providerSchema} from "./providers";

export const subagentPolicySchema = z.object({
  maxAgents: z.number().int().min(1).max(10).default(10),
  provider: providerSchema.optional(),
  model: z.string().trim().min(1).max(200).optional(),
  effort: z.string().max(20).regex(/^[a-z][a-z0-9_-]*$/).optional(),
}).strict();
export type SubagentPolicy = z.infer<typeof subagentPolicySchema>;
export interface ManagedSubagent {
  id: string;
  requestId: string;
  fingerprint: string;
  name: string;
  status: "pendingInit" | "running" | "completed" | "interrupted" | "errored" | "shutdown" | "interrupting";
  resume: boolean;
  job: Job;
  message?: string;
  error?: string;
  commands?: { id: string; fingerprint: string }[];
  teamTask?: { taskId: string; revision: number; attemptId: string };
}
export interface SubagentMessage {
  id: number;
  agentId: string;
  name: string;
  kind: "progress" | "question" | "result" | "error";
  text: string;
  at: number;
  deliveredAt?: number;
}
export interface SubagentTeam {
  version: 1;
  sequence: number;
  /** Stable team process-home owner; main-platform changes do not move children. */
  runtimeHomeId?: string;
  agents: ManagedSubagent[];
  messages: SubagentMessage[];
}
export function parseSubagentCommand(argument: string): {
  action: "on" | "off" | "status";
  policy: SubagentPolicy;
} {
  const tokens = argument.trim().split(/\s+/).filter(Boolean);
  const action = tokens[0] && ["on", "off", "status"].includes(tokens[0]) ? tokens.shift()! : "on";
  const policy: Record<string, unknown> = {};
  while (tokens.length) {
    const key = tokens.shift(), value = tokens.shift();
    if (!value || !["--max", "--model", "--effort", "--provider"].includes(key!))
      throw Error("用法：/subagent [on|off|status] [--max 1-10] [--provider codex|gemini] [--model 模型] [--effort 推理强度]");
    const field = key === "--max" ? "maxAgents" : key === "--model" ? "model" : key === "--provider" ? "provider" : "effort";
    if (Object.hasOwn(policy, field)) throw Error("子代理选项不能重复");
    policy[field] = field === "maxAgents" ? Number(value) : value;
  }
  if (action !== "on" && Object.keys(policy).length) throw Error("仅启用子代理时可以指定选项");
  return { action: action as "on" | "off" | "status", policy: subagentPolicySchema.parse(policy) };
}

export function subagentModels(job: Job) {
  return [...new Set([
    job.model,
    ...(job.multiAgent ? [(!job.subagentPolicy?.provider || job.subagentPolicy.provider === providerOf(job)) ? job.subagentPolicy?.model : undefined, ...(job.subagentTeam?.agents || [])
      .filter(agent => agent.resume && providerOf(agent.job) === providerOf(job)).map(agent => agent.job.model)] : []),
  ].filter((model): model is string => !!model))];
}
