import { GOAL_OBJECTIVE_MAX_LENGTH, goalBudgetState, isGoalStatus } from "../shared/goal";
import type { Job, ThreadGoal } from "../shared/types";

export const GEMINI_GOAL_COMPLETE_MARKER = "[[RELAY_GOAL_COMPLETE]]";
export const GEMINI_GOAL_BLOCKED_MARKER = "[[RELAY_GOAL_BLOCKED]]";
export const GEMINI_GOAL_MAX_CONTINUATION_STEPS = 16;

function lastNonEmptyLine(text: string): { line: string; index: number; lines: string[] } {
  const lines = text.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const trimmed = lines[index].trim();
    if (trimmed) return { line: trimmed, index, lines };
  }
  return { line: "", index: -1, lines };
}

export function applyGeminiGoalCommand(
  job: Job,
  method: "thread/goal/get" | "thread/goal/set" | "thread/goal/clear",
  params: Record<string, unknown> = {},
  now = Date.now(),
): { goal: ThreadGoal | null } {
  if (method === "thread/goal/get") {
    if (job.goal && job.threadId && job.goal.threadId !== job.threadId) {
      job.goal.threadId = job.threadId;
    }
    return { goal: job.goal ? structuredClone(job.goal) : null };
  }
  if (method === "thread/goal/clear") {
    job.goal = null;
    return { goal: null };
  }
  const rawObjective =
    typeof params.objective === "string" ? params.objective.trim() : undefined;
  if (rawObjective !== undefined && !rawObjective) {
    throw new Error("请填写目标");
  }
  if (rawObjective !== undefined && rawObjective.length > GOAL_OBJECTIVE_MAX_LENGTH) {
    throw new Error("目标最多支持 4000 个字符");
  }
  const hasBudget = Object.prototype.hasOwnProperty.call(params, "tokenBudget");
  const nextBudget = hasBudget
    ? params.tokenBudget === null
      ? null
      : Number(params.tokenBudget)
    : undefined;
  if (
    nextBudget !== undefined &&
    nextBudget !== null &&
    (!Number.isSafeInteger(nextBudget) || nextBudget <= 0)
  ) {
    throw new Error("请输入正整数预算，留空表示不限制");
  }
  const nextStatus = params.status;
  if (nextStatus !== undefined && !isGoalStatus(nextStatus))
    throw new Error("无效的目标状态");
  const threadId = job.threadId || job.goal?.threadId || job.id;
  if (!job.goal) {
    if (rawObjective === undefined) {
      throw new Error("会话尚未设置目标");
    }
    job.goal = {
      threadId,
      objective: rawObjective,
      status: nextStatus ?? "paused",
      tokenBudget: nextBudget ?? null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      createdAt: now,
      updatedAt: now,
    };
  } else {
    const objectiveChanged =
      rawObjective !== undefined && rawObjective !== job.goal.objective;
    job.goal = {
      ...job.goal,
      threadId,
      ...(rawObjective !== undefined ? { objective: rawObjective } : {}),
      ...(objectiveChanged ? { tokensUsed: 0, timeUsedSeconds: 0 } : {}),
      ...(nextBudget !== undefined ? { tokenBudget: nextBudget } : {}),
      ...(nextStatus !== undefined ? { status: nextStatus } : {}),
      updatedAt: now,
    };
  }
  return { goal: structuredClone(job.goal) };
}

function goalContractBlock(): string {
  return [
    "[Relay Antigravity 持续目标控制规范]",
    `- 仅当目标全部要求均已实现并通过真实检查（如构建/测试/运行验证）后，才在最终回复末尾独立一行输出标记：${GEMINI_GOAL_COMPLETE_MARKER}`,
    `- 若遇到无法自行解决的外部阻塞需要用户协助，请在最终回复末尾独立一行输出标记：${GEMINI_GOAL_BLOCKED_MARKER}`,
    "- 若仍有待办或待验证事项，请不要输出以上结束标记，系统将继续自动推进下一轮直到达成或达到预算上限。",
  ].join("\n");
}

export function buildGeminiGoalPrompt(
  goal: ThreadGoal,
  options: {
    continuation?: boolean;
    resumeUncertain?: boolean;
    userMessage?: string;
    planMode?: boolean;
  } = {},
): string {
  const parts: string[] = [];
  if (options.planMode) {
    parts.push(
      "当前为规划模式：只调查、分析并提出计划，允许只读工具。不要修改文件、执行写入或采取外部行动。需要用户选择时请求输入。",
    );
  }
  if (options.userMessage) {
    parts.push(`用户补充指令：\n${options.userMessage}`);
    parts.push(`/goal ${goal.objective}`);
    parts.push(goalContractBlock());
    return parts.join("\n\n");
  }
  if (options.continuation) {
    parts.push(
      `请对照当前 Antigravity 持续目标（/goal）继续推进：\n${goal.objective}\n\n请核查尚未完成、未修复或未实际验证的部分，继续完成并运行检查。`,
    );
    parts.push(goalContractBlock());
    return parts.join("\n\n");
  }
  parts.push(`/goal ${goal.objective}`);
  if (options.resumeUncertain) {
    parts.push(
      "注意：上一轮执行状态未完全确认，请先检查工作区与已有会话改动，避免重复已完成的操作，仅继续未完成部分。",
    );
  }
  parts.push(goalContractBlock());
  return parts.join("\n\n");
}

export function inspectGeminiGoalResponse(text: string): {
  status: "complete" | "blocked" | "continue";
  displayText: string;
} {
  const { line, index, lines } = lastNonEmptyLine(text);
  if (line === GEMINI_GOAL_COMPLETE_MARKER) {
    const remaining = lines.slice(0, index).join("\n").trimEnd();
    return {
      status: "complete",
      displayText: remaining || "持续目标已完成并通过验证。",
    };
  }
  if (line === GEMINI_GOAL_BLOCKED_MARKER) {
    const remaining = lines.slice(0, index).join("\n").trimEnd();
    return {
      status: "blocked",
      displayText: remaining || "持续目标遇到阻塞，请检查后继续。",
    };
  }
  return { status: "continue", displayText: text };
}

export function shouldPauseGeminiGoalOnBudget(goal?: ThreadGoal | null): boolean {
  return Boolean(goal && goalBudgetState(goal) !== "available");
}

export function extractGeminiUsageTokens(payload: unknown): number | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const record = payload as Record<string, any>;
  const candidates = [
    record.usage,
    record.tokenUsage,
    record.token_usage,
    record._meta?.usage,
    record._meta?.tokenUsage,
    record.result?.usage,
  ];
  for (const usage of candidates) {
    if (!usage || typeof usage !== "object") continue;
    const total = Number(usage.totalTokens ?? usage.total_tokens ?? usage.total);
    if (Number.isFinite(total) && total >= 0) return Math.round(total);
    const input = Number(usage.inputTokens ?? usage.input_tokens ?? usage.promptTokens ?? 0);
    const output = Number(
      usage.outputTokens ?? usage.output_tokens ?? usage.completionTokens ?? 0,
    );
    if (
      (Number.isFinite(input) && input > 0) ||
      (Number.isFinite(output) && output > 0)
    ) {
      return Math.max(0, Math.round((Number.isFinite(input) ? input : 0) + (Number.isFinite(output) ? output : 0)));
    }
  }
  return undefined;
}
