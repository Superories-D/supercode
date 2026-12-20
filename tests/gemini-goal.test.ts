import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const transport = vi.hoisted(() => ({ rpc: undefined as any }));
const homes: string[] = [];
const workers: GeminiWorker[] = [];

vi.mock("../src/core/gemini-rpc", () => ({
  GeminiRpc: {
    assertHomeIdle: vi.fn(async () => {}),
    open: vi.fn(async () => transport.rpc),
  },
}));

import {
  GEMINI_GOAL_BLOCKED_MARKER,
  GEMINI_GOAL_COMPLETE_MARKER,
  applyGeminiGoalCommand,
  buildGeminiGoalPrompt,
  extractGeminiUsageTokens,
  inspectGeminiGoalResponse,
} from "../src/core/gemini-goal";
import { GeminiWorker } from "../src/core/gemini-worker";
import type { Job, ThreadGoal } from "../src/shared/types";

function makeGoal(overrides: Partial<ThreadGoal> = {}): ThreadGoal {
  return {
    threadId: "thread-0",
    objective: "Implement feature X and run tests",
    status: "active",
    tokenBudget: null,
    tokensUsed: 0,
    timeUsedSeconds: 0,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

function makeJob(overrides: Partial<Job> = {}): Job {
  return {
    id: "job-1",
    provider: "gemini",
    cwd: "C:/work",
    prompt: "Implement feature X",
    sandbox: "workspaceWrite",
    approvalPolicy: "on-request",
    status: "running",
    createdAt: 1000,
    ...overrides,
  } as Job;
}

describe("gemini-goal helpers", () => {
  it("applies thread/goal/get, set, and clear commands", () => {
    const job = makeJob({ threadId: "session-42" });

    expect(applyGeminiGoalCommand(job, "thread/goal/get")).toEqual({ goal: null });

    const created = applyGeminiGoalCommand(
      job,
      "thread/goal/set",
      { objective: "Finish task", tokenBudget: 5000, status: "active" },
      2000,
    );
    expect(created.goal).toMatchObject({
      threadId: "session-42",
      objective: "Finish task",
      tokenBudget: 5000,
      status: "active",
      tokensUsed: 0,
      timeUsedSeconds: 0,
      createdAt: 2000,
      updatedAt: 2000,
    });

    job.goal!.tokensUsed = 1200;
    job.goal!.timeUsedSeconds = 15;
    const paused = applyGeminiGoalCommand(
      job,
      "thread/goal/set",
      { status: "paused", tokenBudget: null },
      3000,
    );
    expect(paused.goal).toMatchObject({
      status: "paused",
      tokenBudget: null,
      tokensUsed: 1200,
      timeUsedSeconds: 15,
      updatedAt: 3000,
    });

    const changed = applyGeminiGoalCommand(
      job,
      "thread/goal/set",
      { objective: "New objective" },
      4000,
    );
    expect(changed.goal).toMatchObject({
      objective: "New objective",
      tokensUsed: 0,
      timeUsedSeconds: 0,
      updatedAt: 4000,
    });

    expect(() => applyGeminiGoalCommand(job, "thread/goal/set", { objective: "   " })).toThrow();
    expect(() => applyGeminiGoalCommand(job, "thread/goal/set", { tokenBudget: -10 })).toThrow();

    expect(() => applyGeminiGoalCommand(job, "thread/goal/set", { status: "broken" })).toThrow();
    expect(job.goal?.status).toBe("paused");
    expect(applyGeminiGoalCommand(job, "thread/goal/clear")).toEqual({ goal: null });
    expect(job.goal).toBeNull();
  });

  it("builds initial, planMode, userMessage, resumeUncertain, and continuation prompts", () => {
    const goal = makeGoal();

    const initial = buildGeminiGoalPrompt(goal);
    expect(initial).toContain(`/goal ${goal.objective}`);
    expect(initial).toContain(GEMINI_GOAL_COMPLETE_MARKER);
    expect(initial).toContain(GEMINI_GOAL_BLOCKED_MARKER);

    const withPlan = buildGeminiGoalPrompt(goal, { planMode: true, userMessage: "check logs" });
    expect(withPlan).toContain("规划模式");
    expect(withPlan).toContain("用户补充指令：\ncheck logs");
    expect(withPlan).toContain(`/goal ${goal.objective}`);

    const uncertain = buildGeminiGoalPrompt(goal, { resumeUncertain: true });
    expect(uncertain).toContain("上一轮执行状态未完全确认");

    const cont = buildGeminiGoalPrompt(goal, { continuation: true });
    expect(cont).toContain("继续推进");
    expect(cont).toContain(goal.objective);
  });

  it("inspects goal response markers accurately", () => {
    expect(
      inspectGeminiGoalResponse(`All tests pass.\n${GEMINI_GOAL_COMPLETE_MARKER}`),
    ).toEqual({
      status: "complete",
      displayText: "All tests pass.",
    });

    expect(inspectGeminiGoalResponse(GEMINI_GOAL_COMPLETE_MARKER)).toEqual({
      status: "complete",
      displayText: "持续目标已完成并通过验证。",
    });

    expect(
      inspectGeminiGoalResponse(`Need API key.\n\n${GEMINI_GOAL_BLOCKED_MARKER}\n`),
    ).toEqual({
      status: "blocked",
      displayText: "Need API key.",
    });

    expect(inspectGeminiGoalResponse("Working on step 2...")).toEqual({
      status: "continue",
      displayText: "Working on step 2...",
    });
  });

  it("extracts usage tokens from ACP payloads", () => {
    expect(extractGeminiUsageTokens(null)).toBeUndefined();
    expect(extractGeminiUsageTokens({ usage: { totalTokens: 320 } })).toBe(320);
    expect(extractGeminiUsageTokens({ tokenUsage: { total_tokens: 450 } })).toBe(450);
    expect(extractGeminiUsageTokens({ _meta: { usage: { inputTokens: 100, outputTokens: 55 } } })).toBe(155);
    expect(extractGeminiUsageTokens({ result: { usage: { promptTokens: 20, completionTokens: 10 } } })).toBe(30);
  });
});

describe("GeminiWorker /goal integration", () => {
  const auth = {
    provider: "gemini" as const,
    gemini: { authSource: "cockpit" as const, access_token: "" },
    accessToken: "",
    chatgptAccountId: "",
    chatgptPlanType: "",
  };

  async function isolatedHome() {
    const home = await mkdtemp(path.join(os.tmpdir(), "relay-gemini-goal-test-"));
    homes.push(home);
    return home;
  }

  beforeEach(() => {
    const rpc = Object.assign(new EventEmitter(), {
      calls: [] as Array<[string, any]>,
      async call(method: string, params: any) {
        this.calls.push([method, params]);
        if (method === "initialize") {
          return {
            agentInfo: { name: "Antigravity ACP Server" },
            authMethods: [{ id: "oauth-personal" }],
          };
        }
        if (method === "session/new") return { sessionId: "session-goal-1" };
        if (method === "session/load") return {};
        if (method === "session/prompt") return { stopReason: "end_turn" };
        return {};
      },
      notify: vi.fn(),
      respond: vi.fn(),
      reject: vi.fn(),
      close: vi.fn(async () => {}),
    });
    transport.rpc = rpc;
  });

  afterEach(async () => {
    for (const worker of workers.splice(0)) await worker.close();
    for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it("sends initial /goal prompt, syncs threadId, continues across turns, avoids double-counting usage, and completes", async () => {
    let now = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    let promptIndex = 0;
    const promptFinishes: Array<(value: any) => void> = [];
    const originalCall = transport.rpc.call.bind(transport.rpc);
    transport.rpc.call = vi.fn(async (method: string, params: any) => {
      if (method === "session/prompt") {
        transport.rpc.calls.push([method, params]);
        return new Promise((resolve) => {
          promptFinishes.push(resolve);
        });
      }
      return originalCall(method, params);
    });

    const job = makeJob({
      goal: makeGoal({ threadId: "pending-thread", objective: "Build and verify" }),
      goalStartRequested: true,
    });
    const worker = new GeminiWorker({
      home: await isolatedHome(),
      cli: "agy",
      job,
      resumePrompt: "",
      shouldStart: () => true,
      checkpoint: vi.fn(async () => {}),
      providerModels: async () => [],
    } as any);
    workers.push(worker);

    const goals: Array<ThreadGoal | null> = [];
    const stages: string[] = [];
    const chats: Array<[string, any]> = [];
    worker.on("goal", (g) => goals.push(g));
    worker.on("stage", (s) => stages.push(s));
    worker.on("chat", (m, p) => chats.push([m, p]));

    await worker.start(auth);

    const promptCalls = () =>
      transport.rpc.calls.filter(([method]: [string, any]) => method === "session/prompt");

    expect(promptCalls()).toHaveLength(1);
    expect(promptCalls()[0][1].prompt[0].text).toContain("/goal Build and verify");
    expect(goals[0]?.threadId).toBe("session-goal-1");

    // Turn 1: partial progress without completion marker + usage in both update & result
    transport.rpc.emit("session/update", {
      sessionId: "session-goal-1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Step 1 done." },
        usage: { totalTokens: 120 },
      },
    });
    now += 1500;
    promptFinishes[promptIndex++]({ stopReason: "end_turn", usage: { totalTokens: 120 } });

    await vi.waitFor(() => {
      expect(promptCalls()).toHaveLength(2);
    });
    expect(stages).toContain("Antigravity 正在持续推进目标");
    expect(promptCalls()[1][1].prompt[0].text).toContain("继续推进");

    // Turn 2: complete marker
    transport.rpc.emit("session/update", {
      sessionId: "session-goal-1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `All verified.\n${GEMINI_GOAL_COMPLETE_MARKER}` },
      },
    });
    now += 2500;
    promptFinishes[promptIndex++]({ stopReason: "end_turn", usage: { totalTokens: 80 } });

    const outcome = await worker.done;
    expect(outcome).toMatchObject({ kind: "completed" });
    const finalGoal = goals.at(-1);
    expect(finalGoal?.status).toBe("complete");
    // 120 (not 240) + 80 = 200
    expect(finalGoal?.tokensUsed).toBe(200);
    expect(finalGoal?.timeUsedSeconds).toBe(4);

    const completedMessages = chats
      .filter(([m, p]) => m === "item/completed" && p.item?.type === "agentMessage")
      .map(([, p]) => p.item.text);
    expect(completedMessages.at(-1)).toBe("All verified.");
  });

  it("stops with goalStopped and blocked status on [[RELAY_GOAL_BLOCKED]]", async () => {
    let finish!: (value: any) => void;
    const originalCall = transport.rpc.call.bind(transport.rpc);
    transport.rpc.call = vi.fn(async (method: string, params: any) => {
      if (method === "session/prompt") {
        return new Promise((resolve) => {
          finish = resolve;
        });
      }
      return originalCall(method, params);
    });

    const job = makeJob({
      goal: makeGoal({ objective: "Deploy app" }),
    });
    const worker = new GeminiWorker({
      home: await isolatedHome(),
      cli: "agy",
      job,
      resumePrompt: "",
      shouldStart: () => true,
      checkpoint: vi.fn(async () => {}),
      providerModels: async () => [],
    } as any);
    workers.push(worker);

    const goals: Array<ThreadGoal | null> = [];
    worker.on("goal", (g) => goals.push(g));

    await worker.start(auth);
    transport.rpc.emit("session/update", {
      sessionId: "session-goal-1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `Missing credentials.\n${GEMINI_GOAL_BLOCKED_MARKER}` },
      },
    });
    finish({ stopReason: "end_turn" });

    await expect(worker.done).resolves.toMatchObject({ kind: "goalStopped" });
    expect(goals.at(-1)?.status).toBe("blocked");
  });

  it("transitions to budgetLimited when tokenBudget is reached", async () => {
    let finish!: (value: any) => void;
    const originalCall = transport.rpc.call.bind(transport.rpc);
    transport.rpc.call = vi.fn(async (method: string, params: any) => {
      if (method === "session/prompt") {
        return new Promise((resolve) => {
          finish = resolve;
        });
      }
      return originalCall(method, params);
    });

    const job = makeJob({
      goal: makeGoal({ tokenBudget: 500, tokensUsed: 200 }),
    });
    const worker = new GeminiWorker({
      home: await isolatedHome(),
      cli: "agy",
      job,
      resumePrompt: "",
      shouldStart: () => true,
      checkpoint: vi.fn(async () => {}),
      providerModels: async () => [],
    } as any);
    workers.push(worker);

    const goals: Array<ThreadGoal | null> = [];
    worker.on("goal", (g) => goals.push(g));

    await worker.start(auth);
    transport.rpc.emit("session/update", {
      sessionId: "session-goal-1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Still working..." },
      },
    });
    finish({ stopReason: "end_turn", usage: { totalTokens: 350 } });

    await expect(worker.done).resolves.toMatchObject({ kind: "goalStopped" });
    expect(goals.at(-1)).toMatchObject({
      status: "budgetLimited",
      tokensUsed: 550,
    });
  });

  it("sets goalResumeAfterQuota and usageLimited on quota failure, then resumes on next start", async () => {
    let finish!: (value: any) => void;
    const originalCall = transport.rpc.call.bind(transport.rpc);
    transport.rpc.call = vi.fn(async (method: string, params: any) => {
      if (method === "session/prompt") {
        return new Promise((resolve) => {
          finish = resolve;
        });
      }
      return originalCall(method, params);
    });

    const job = makeJob({
      goal: makeGoal({ objective: "Long task" }),
    });
    const worker = new GeminiWorker({
      home: await isolatedHome(),
      cli: "agy",
      job,
      resumePrompt: "",
      shouldStart: () => true,
      checkpoint: vi.fn(async () => {}),
      providerModels: async () => [],
    } as any);
    workers.push(worker);

    const goals1: Array<ThreadGoal | null> = [];
    worker.on("goal", (g) => goals1.push(g));

    await worker.start(auth);
    transport.rpc.emit("session/update", {
      sessionId: "session-goal-1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "⚠ Error 429, Message: Quota exceeded (RESOURCE_EXHAUSTED)" },
      },
    });
    finish({ stopReason: "end_turn" });

    await expect(worker.done).resolves.toMatchObject({ kind: "quota" });
    expect(job.goalResumeAfterQuota).toBe(true);
    expect(goals1.at(-1)?.status).toBe("usageLimited");

    // Resume in a fresh worker
    transport.rpc.call = originalCall;
    job.threadId = "session-goal-1";
    job.goal = goals1.at(-1)!;

    const worker2 = new GeminiWorker({
      home: await isolatedHome(),
      cli: "agy",
      job,
      resumePrompt: "resume",
      shouldStart: () => true,
      checkpoint: vi.fn(async () => {}),
      providerModels: async () => [],
    } as any);
    workers.push(worker2);

    const goals2: Array<ThreadGoal | null> = [];
    worker2.on("goal", (g) => goals2.push(g));
    await worker2.start(auth);

    expect(job.goalResumeAfterQuota).toBe(false);
    expect(goals2[0]?.status).toBe("active");
  });

  it("supports live operation thread/goal/set pause, edit, and clear", async () => {
    let finish!: (value: any) => void;
    const originalCall = transport.rpc.call.bind(transport.rpc);
    transport.rpc.call = vi.fn(async (method: string, params: any) => {
      if (method === "session/prompt") {
        return new Promise((resolve) => {
          finish = resolve;
        });
      }
      return originalCall(method, params);
    });

    const job = makeJob({
      goal: makeGoal({ objective: "Initial objective" }),
    });
    const worker = new GeminiWorker({
      home: await isolatedHome(),
      cli: "agy",
      job,
      resumePrompt: "",
      shouldStart: () => true,
      checkpoint: vi.fn(async () => {}),
      providerModels: async () => [],
    } as any);
    workers.push(worker);

    const goals: Array<ThreadGoal | null> = [];
    worker.on("goal", (g) => goals.push(g));

    await worker.start(auth);

    // Edit objective & budget live
    const edited = await worker.operation("thread/goal/set", {
      objective: "Updated objective",
      tokenBudget: 9000,
      status: "active",
    });
    expect(edited.goal).toMatchObject({
      objective: "Updated objective",
      tokenBudget: 9000,
      status: "active",
    });

    // Pause live mid-turn
    const paused = await worker.operation("thread/goal/set", { status: "paused" });
    expect(paused.goal?.status).toBe("paused");

    transport.rpc.emit("session/update", {
      sessionId: "session-goal-1",
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Partial work before pause." },
      },
    });
    finish({ stopReason: "end_turn" });

    await expect(worker.done).resolves.toMatchObject({ kind: "goalStopped" });

    // Clear goal
    const cleared = await worker.operation("thread/goal/clear", {});
    expect(cleared).toEqual({ goal: null });
    expect(goals.at(-1)).toBeNull();
  });
});
