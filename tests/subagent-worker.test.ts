import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SubagentWorker } from "../src/core/subagent-worker";
import type { WorkerContext, Outcome } from "../src/core/worker";
import type { Job, AgentState } from "../src/shared/types";
import { ProcessSafetyError } from "../src/core/process-safety-error";
import { parseSubagentCommand } from "../src/shared/subagents";
import { subagentTools } from "../src/core/subagent-tools";

const auth = { accessToken: "test-token", chatgptAccountId: "same-account", chatgptPlanType: "plus" };
class FakeWorker extends EventEmitter {
  submittedText?: string;
  settle!: (outcome: Outcome) => void;
  done = new Promise<Outcome>(resolve => { this.settle = resolve; });
  start = vi.fn(async (_auth: typeof auth) => {
    this.submittedText = this.ctx.job.pendingMessage;
    await this.ctx.checkpoint(this.ctx.job.threadId || randomUUID(), randomUUID());
  });
  close = vi.fn(async () => {});
  stop = vi.fn(async () => { this.settle({ kind: "interrupted" }); });
  respond = vi.fn();
  steer = vi.fn(async () => {});
  quota = vi.fn(async () => ({}));
  operation = vi.fn(async (method: string, _params: unknown): Promise<any> => method === "model/list"
    ? { data: ["main-model", "small-model"].map(model => ({ id: model, model, defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }] })) } : {});
  constructor(readonly ctx: WorkerContext) { super(); }
}
let home: string, job: Job, ctx: WorkerContext, group: SubagentWorker, workers: FakeWorker[];
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200; i++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw Error("Condition not reached");
};
const spawn = (requestId = randomUUID(), more: Record<string, unknown> = {}) => group.tool("root", "spawn_agent", { requestId, name: "reviewer", task: "Inspect a distinct component", ...more }) as Promise<AgentState>;
beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "relay-subagent-test-"));
  job = { id: randomUUID(), title: "Team", prompt: "Coordinate", cwd: home, mode: "cli", model: "main-model", effort: "high", bucket: "codex", state: "running", multiAgent: true, approvalPolicy: "on-request", sandbox: "workspaceWrite", accountId: "account-a", rotations: 0, createdAt: Date.now(), updatedAt: Date.now() };
  ctx = { job, home, cli: "test", resumePrompt: "resume", checkpoint: async (threadId, turnId) => { job.threadId = threadId; job.turnId = turnId; }, shouldStart: () => true, refresh: async () => auth, persist: vi.fn(async () => {}) };
  workers = [];
  group = new SubagentWorker(ctx, context => { const worker = new FakeWorker(context); workers.push(worker); return worker; });
  await group.start(auth);
});
afterEach(async () => { await group.stop().catch(() => {}); await group.close().catch(() => {}); await fs.rm(home, { recursive: true, force: true }); });

it("omits the transport entirely when delegation and the context reader are off", async () => {
  const isolated = { ...job, multiAgent: false, subagentTeam: undefined };
  const plain = new SubagentWorker({ ...ctx, job: isolated }, context => {
    const worker = new FakeWorker(context);
    workers.push(worker);
    return worker;
  });
  try {
    await plain.start(auth);
    const config = workers.at(-1)!.ctx.config!;
    expect(config).toMatchObject({ "features.multi_agent": false, "agents.enabled": false });
    expect(Object.keys(config).some(key => key.startsWith("mcp_servers.relay_subagents"))).toBe(false);
    await expect(plain.tool("root", "list_agents", {})).rejects.toThrow("/subagent");
  } finally {
    await plain.stop();
    await plain.close();
  }
});

it("creates independent same-account CLI homes and pins user model and reasoning", async () => {
  job.subagentPolicy = { maxAgents: 10, model: "small-model", effort: "medium" };
  const agent = await spawn(); await until(() => workers.length === 2 && workers[1].start.mock.calls.length === 1);
  expect(workers[1].ctx.home).toBe(path.join(home, "subagents", agent.threadId));
  expect(workers[1].ctx.job).toMatchObject({ model: "small-model", effort: "medium", accountId: "account-a", multiAgent: false });
  expect(workers[1].start).toHaveBeenCalledWith(auth);
  expect(workers[0].ctx.config).toMatchObject({ "features.multi_agent": false, "agents.enabled": false });
  expect(workers[1].ctx.config).toMatchObject({ "features.multi_agent": false, "agents.enabled": false });
  await expect(spawn(randomUUID(), { model: "main-model" })).rejects.toThrow("固定子代理模型");
  await expect(spawn(randomUUID(), { effort: "high" })).rejects.toThrow("固定子代理推理强度");
});
it("delegates with only a task and returns the same agentId required by follow-up tools", async () => {
  const task = "Review src/auth.ts read-only and report concrete defects";
  const agent = await group.tool("root", "spawn_agent", {task}) as any;
  expect(agent).toMatchObject({agentId: agent.threadId, name: "agent-1", model: "main-model", effort: "high"});
  expect(agent.requestId).toEqual(expect.any(String));
  expect(await group.tool("root", "spawn_agent", {task, requestId: agent.requestId})).toMatchObject({agentId: agent.agentId});
  expect(job.subagentTeam!.agents).toHaveLength(1);
  await until(() => workers.length === 2 && !!workers[1].ctx.job.threadId);
  const correction = await group.tool("root", "send_message", {agentId: agent.agentId, text: "Focus on expired sessions"}) as any;
  await group.tool("root", "send_message", {agentId: agent.agentId, text: "Focus on expired sessions", requestId: correction.requestId});
  expect(workers[1].steer).toHaveBeenCalledOnce();
  expect(await group.tool("root", "list_agents", {})).toContainEqual(expect.objectContaining({agentId: agent.agentId}));
  expect(await group.tool("root", "terminate_agent", {agentId: agent.agentId})).toMatchObject({agentId: agent.agentId, status: "shutdown", hasActiveProcess: false});
});
it("keeps schemas discoverable and gives the main agent a self-contained calling guide", () => {
  const tools = subagentTools("root"), spawn = tools.find(tool => tool.name === "spawn_agent")!;
  expect(spawn.inputSchema.anyOf).toEqual([{ required: ["task"] }, { required: ["contract"] }]);
  expect(tools.find(tool => tool.name === "send_message")!.inputSchema.required).toEqual(["agentId", "text"]);
  expect(tools.find(tool => tool.name === "wait_agents")!.inputSchema.required || []).toEqual([]);
  expect((tools.find(tool => tool.name === "list_models")!.inputSchema.properties as any).refresh.default).toBe(false);
  expect(tools.find(tool => tool.name === "list_models")!.description).toContain("Unknown quota is not full quota");
  expect(subagentTools("child")[0].inputSchema.required).toEqual(["text"]);
  expect((spawn.inputSchema.properties as any).task.description).toContain("does not inherit");
  expect((spawn.inputSchema.properties as any).requestId.description).toContain("identical arguments");
  expect(workers[0].ctx.instructions).toContain("ALL_TOOLS");
  expect(workers[0].ctx.instructions).toContain("lastMessageId");
  expect(workers[0].ctx.instructions).toContain("self-contained");
});
it("enforces ten open agents under concurrent spawn requests and deduplicates retries", async () => {
  const id = randomUUID(), first = await spawn(id);
  expect((await spawn(id)).threadId).toBe(first.threadId);
  await expect(spawn(id, { task: "different" })).rejects.toThrow("请求标识");
  const results = await Promise.allSettled(Array.from({ length: 12 }, () => spawn()));
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(9);
  expect(job.subagentTeam!.agents).toHaveLength(10);
  await until(() => workers.length === 11);
  await group.tool("root", "terminate_agent", { agentId: first.threadId });
  await spawn();
  expect(job.subagentTeam!.agents.filter(agent => agent.status !== "shutdown")).toHaveLength(10);
});
it("keeps child agents from spawning, impersonating the root or controlling peers", async () => {
  const agent = await spawn();
  for (const name of ["spawn_agent", "send_message", "terminate_agent", "list_agents"])
    await expect(group.tool(agent.threadId, name, {})).rejects.toThrow("只有主代理");
  await expect(group.tool("root", "terminate_agent", { agentId: randomUUID() })).rejects.toThrow("不属于");
});
it("validates model-specific reasoning effort and does not substitute an unavailable model", async () => {
  await expect(spawn(randomUUID(), { model: "small-model", effort: "max" })).rejects.toThrow("推理强度");
  await expect(spawn(randomUUID(), { model: "missing-model" })).rejects.toThrow("模型目录");
  expect(job.subagentTeam!.agents).toHaveLength(0);
});
it("returns model strengths and quota intact and refreshes cached quota on request", async () => {
  let remainingFraction = 0.5;
  ctx.subagentModelCatalog = vi.fn(async () => [{
    id:"gemini-4-hydrogen-high", model:"gemini-4-hydrogen-high", displayName:"Hydrogen",
    description:"", defaultReasoningEffort:"high", supportedReasoningEfforts:[{reasoningEffort:"high", description:"high"}],
    remainingFraction, resetsAt:123456,
  }]);
  const first = await group.tool("root", "list_models", {provider:"gemini"}) as any[];
  expect(first[0].description).toContain("parallel subagent");
  expect(first[0]).toMatchObject({remainingFraction:0.5, resetsAt:123456});
  remainingFraction = 0;
  const cached = await group.tool("root", "list_models", {provider:"gemini"}) as any[];
  expect(cached[0].remainingFraction).toBe(0.5);
  const refreshed = await group.tool("root", "list_models", {provider:"gemini", refresh:true}) as any[];
  expect(refreshed[0].remainingFraction).toBe(0);
  expect(ctx.subagentModelCatalog).toHaveBeenCalledTimes(2);
});
it("steers running children and waits for old process exit before redirecting", async () => {
  const agent = await spawn(); await until(() => workers.length === 2 && !!workers[1].ctx.job.threadId);
  const originalThread = workers[1].ctx.job.threadId;
  await group.tool("root", "send_message", { requestId: "correction", agentId: agent.threadId, text: "Focus on storage" });
  expect(workers[1].steer).toHaveBeenCalledWith("Focus on storage", []);
  await group.tool("root", "send_message", { requestId: "redirect", agentId: agent.threadId, text: "Start verification", interrupt: true });
  await until(() => workers.length === 3 && workers[2].start.mock.calls.length > 0);
  expect(workers[1].stop).toHaveBeenCalledOnce();
  expect(workers[1].close).toHaveBeenCalled();
  expect(workers[2].ctx.job.threadId).toBe(originalThread);
  expect(workers[2].submittedText).toBe("Start verification");
});
it("delivers progress and final reports to the active main agent as tool output", async () => {
  const agent = await spawn(); await until(() => workers.length === 2 && !!workers[1].ctx.job.threadId);
  await group.tool(agent.threadId, "report", { requestId: "report-1", text: "Found the failure", kind: "progress" });
  await until(() => workers[0].operation.mock.calls.some(([method]) => method === "turn/start"));
  const call = workers[0].operation.mock.calls.find(([method]) => method === "turn/start")!;
  expect(call[1]).toMatchObject({ input: [], toolOutput: { name: "relay_subagents", output: expect.stringContaining("Found the failure") } });
  workers[1].emit("chat", "item/completed", { item: { type: "agentMessage", text: "Verified report" } });
  workers[1].settle({ kind: "completed" });
  await until(() => job.subagentTeam!.messages.some(message => message.kind === "result"));
  expect(job.subagentTeam!.messages.find(message => message.kind === "result")?.text).toBe("Verified report");
});
it("returns acknowledged reports from durable cursors and waits only for the requested agents", async () => {
  const first = await spawn(), second = await spawn();
  await until(() => workers.length === 3 && !!workers[2].ctx.job.threadId);
  const firstWorker = workers.find(worker => worker.ctx.home === path.join(home,"subagents",first.threadId))!;
  await group.tool(first.threadId, "report", {text: "Report already sent to the active root"});
  await until(() => !!job.subagentTeam!.messages[0].deliveredAt);
  const received = await group.tool("root", "wait_agents", {agentIds: [first.threadId], after: 0, timeoutMs: 100}) as any;
  expect(received).toMatchObject({lastMessageId: 1, hasMore: false, allFinished: false, timedOut: false});
  expect(received.messages[0].text).toBe("Report already sent to the active root");
  const waiting = group.tool("root", "wait_agents", {agentIds: [first.threadId], after: received.lastMessageId, timeoutMs: 40});
  await group.tool(second.threadId, "report", {text: "An unrelated peer's progress"});
  const timed = await waiting as any;
  expect(timed).toMatchObject({lastMessageId: 2, allFinished: false, timedOut: true});
  expect(timed.messages.map((message: any) => message.text)).toEqual(["An unrelated peer's progress"]);
  firstWorker.emit("chat", "item/completed", {item: {type: "agentMessage", text: "Final result"}});
  firstWorker.settle({kind: "completed"});
  const finished = await group.tool("root", "wait_agents", {agentIds: [first.threadId], after: timed.lastMessageId, timeoutMs:1000}) as any;
  expect(finished).toMatchObject({allFinished: true, timedOut: false});
  expect(finished.messages.map((message: any) => message.text)).toEqual(["Final result"]);
});
it("bounds report pages without discarding full text or repeating reports after a cursor", async () => {
  const agent = await spawn(); await until(() => workers.length === 2 && !!workers[1].ctx.job.threadId);
  await group.tool(agent.threadId, "report", {text: "a".repeat(40000)});
  await group.tool(agent.threadId, "report", {text: "b".repeat(40000)});
  const first = await group.tool("root", "read_messages", {}) as any;
  expect(first).toMatchObject({lastMessageId: 1, hasMore: true});
  expect(first.messages).toHaveLength(1); expect(first.messages[0].text).toHaveLength(40000);
  const next = await group.tool("root", "read_messages", {after: first.lastMessageId}) as any;
  expect(next).toMatchObject({lastMessageId: 2, hasMore: false});
  expect(next.messages[0].text).toBe("b".repeat(40000));
  expect(await group.tool("root", "read_messages", {after: next.lastMessageId})).toMatchObject({messages: [], hasMore: false});
});
it("reuses a completed agent on its original thread with a minimal follow-up", async () => {
  const agent = await spawn(); await until(() => workers.length === 2 && !!workers[1].ctx.job.threadId);
  const originalThread = workers[1].ctx.job.threadId;
  workers[1].settle({kind: "completed"});
  await until(() => job.subagentTeam!.agents[0].status === "completed");
  await group.tool("root", "send_message", {agentId: agent.threadId, text: "Now check the boundary cases"});
  await until(() => workers.length === 3 && !!workers[2].ctx.job.turnId);
  expect(workers[2].ctx.job.threadId).toBe(originalThread);
  expect(workers[2].submittedText).toBe("Now check the boundary cases");
  expect(job.subagentTeam!.agents).toHaveLength(1);
});
it("exposes actionable tool errors and recovers from invalid arguments through real MCP HTTP", async () => {
  const url = (workers[0].ctx.config!["mcp_servers.relay_subagents"] as any).url;
  const call = async (name: string, args: unknown) => (await fetch(url, {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params: {name, arguments: args}})})).json();
  const invalid = await call("spawn_agent", {task: ""});
  expect(invalid.result).toMatchObject({isError: true, structuredContent: {error: {code: "INVALID_ARGUMENTS", fields: [{path: "task"}]}}});
  const created = await call("spawn_agent", {task: "Read-only review"}), agent = JSON.parse(created.result.content[0].text);
  expect(agent.agentId).toBe(agent.threadId);
  await until(() => workers.length === 2 && !!workers[1].ctx.job.threadId);
  const childUrl = (workers[1].ctx.config!["mcp_servers.relay_subagents"] as any).url;
  const forbidden = await (await fetch(childUrl, {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({jsonrpc: "2.0", id: "forbidden", method: "tools/call", params: {name: "spawn_agent", arguments: {task: "Recursive delegation"}}})})).json();
  expect(forbidden.result.structuredContent.error).toMatchObject({code: "TOOL_NOT_AVAILABLE", nextAction: expect.stringContaining("report")});
  expect(job.subagentTeam!.agents).toHaveLength(1);
  const missing = await call("send_message", {agentId: randomUUID(), text: "Correction"});
  expect(missing.result.structuredContent.error).toMatchObject({code: "AGENT_NOT_FOUND", nextAction: expect.stringContaining("list_agents")});
  await call("terminate_agent", {agentId: agent.agentId});
  const stopped = await call("send_message", {agentId: agent.agentId, text: "Correction"});
  expect(stopped.result.structuredContent.error.code).toBe("AGENT_TERMINATED");
});
it("resumes a completed root with tool output only after its old process exits", async () => {
  const agent = await spawn(); await until(() => workers.length === 2 && !!workers[1].ctx.job.threadId);
  let release!: () => void;
  workers[0].close.mockImplementation(() => new Promise(resolve => { release = resolve; }));
  workers[0].settle({ kind: "completed" });
  await until(() => !!release);
  workers[1].emit("chat", "item/completed", { item: { type: "agentMessage", text: "Done" } });
  workers[1].settle({ kind: "completed" });
  await until(() => job.subagentTeam!.messages.length > 0);
  expect(workers).toHaveLength(2);
  release();
  await until(() => workers.length === 3);
  expect(workers[2].ctx.toolOutput).toMatchObject({ name: "relay_subagents", output: expect.stringContaining("Done") });
  workers[2].settle({ kind: "completed" });
  expect(await group.done).toEqual({ kind: "completed" });
});
it("stops the shared-account team on a child quota limit and restores threads only on explicit restart", async () => {
  const agent = await spawn(); await until(() => workers.length === 2 && !!workers[1].ctx.job.threadId);
  const childThread = workers[1].ctx.job.threadId, parentThread = job.threadId;
  await group.tool(agent.threadId, "report", { requestId: "before-quota", text: "Durable progress before interruption" });
  await until(() => !!job.subagentTeam!.messages[0].deliveredAt);
  workers[1].settle({ kind: "quota" });
  expect((await group.done).kind).toBe("quota");
  expect(workers[0].stop).toHaveBeenCalled();
  expect(workers[0].close).toHaveBeenCalled(); expect(workers[1].close).toHaveBeenCalled();
  expect(job.subagentTeam!.agents[0].resume).toBe(true);
  await group.close();
  expect(workers).toHaveLength(2);
  job.accountId = "account-b";
  group = new SubagentWorker(ctx, context => { const worker = new FakeWorker(context); workers.push(worker); return worker; });
  const newAuth = { ...auth, chatgptAccountId: "new-account" };
  await group.start(newAuth); await until(() => workers.length === 4 && workers.every(worker => worker.start.mock.calls.length));
  const child = workers.slice(2).find(worker => worker.ctx.home.endsWith(agent.threadId))!;
  const parent = workers.slice(2).find(worker => worker.ctx.home === home)!;
  expect(child.ctx.job.threadId).toBe(childThread); expect(parent.ctx.job.threadId).toBe(parentThread);
  expect(child.ctx.job.accountId).toBe("account-b");
  expect(parent.ctx.toolOutput?.output).toContain("Durable progress before interruption");
  expect(JSON.parse(parent.ctx.toolOutput!.output)).toMatchObject({replayed: true});
  for (const worker of workers.slice(2)) expect(worker.start).toHaveBeenCalledWith(newAuth);
});
it("routes child approvals without confusing identical native request IDs", async () => {
  await spawn(); await until(() => workers.length === 2 && !!workers[1].ctx.job.threadId);
  const approvals: any[] = []; group.on("approval", approval => approvals.push(approval));
  for (const worker of workers) worker.emit("approval", { id: "1", jobId: worker.ctx.job.id, kind: "command" });
  expect(approvals[0].id).not.toBe(approvals[1].id);
  expect(approvals.every(approval => approval.jobId === job.id)).toBe(true);
  group.respond(approvals[1].id, { decision: "accept" });
  expect(workers[1].respond).toHaveBeenCalledWith("1", { decision: "accept" });
  expect(workers[0].respond).not.toHaveBeenCalled();
});
it("keeps a pending user submission authoritative over reconnect inbox replay", async () => {
  const agent = await spawn(); await until(() => workers.length === 2 && !!workers[1].ctx.job.threadId);
  await group.tool(agent.threadId, "report", {requestId: "retained-progress", text: "Existing progress"});
  await group.stop(); await group.close();
  job.pendingMessage = "A new user correction that must be submitted exactly once";
  const previous = workers.length;
  group = new SubagentWorker(ctx, context => { const worker = new FakeWorker(context); workers.push(worker); return worker; });
  await group.start(auth);
  const parent = workers.slice(previous).find(worker => worker.ctx.home === home)!;
  expect(parent.ctx.toolOutput).toBeUndefined();
  expect(parent.submittedText).toBe(job.pendingMessage);
});
it("refuses to restart a terminated child and preserves stop intent across recovery", async () => {
  const agent = await spawn();
  await group.tool("root", "terminate_agent", { agentId: agent.threadId });
  await expect(group.tool("root", "send_message", { agentId: agent.threadId, requestId: "late", text: "restart" })).rejects.toThrow("已终止");
  expect(job.subagentTeam!.agents[0]).toMatchObject({ resume: false, status: "shutdown" });
});
it("retains process ownership when a child cannot be confirmed stopped", async () => {
  await spawn(); await until(() => workers.length === 2 && !!workers[1].ctx.job.threadId);
  workers[1].close.mockRejectedValue(new ProcessSafetyError("Still alive", Error("unconfirmed")));
  await group.stop();
  expect((await group.done).kind).toBe("error");
  await expect(group.close()).rejects.toThrow("停止");
});
it("persists acceptance before launching a child and rolls back a failed write", async () => {
  vi.mocked(ctx.persist!).mockRejectedValueOnce(Error("disk full"));
  await expect(spawn()).rejects.toThrow("disk full");
  expect(workers).toHaveLength(1); expect(job.subagentTeam!.agents).toHaveLength(0);
});
it("restores a confirmed child completion receipt without starting the child again", async () => {
  const agent = await spawn(); await until(() => workers.length === 2 && !!workers[1].ctx.job.threadId);
  workers[1].emit("chat", "item/completed", { item: { type: "agentMessage", text: "Recovered completion report" } });
  workers[1].settle({ kind: "completed" });
  await until(() => job.subagentTeam!.agents[0].status === "completed");
  await group.stop();
  const saved = job.subagentTeam!.agents[0];
  saved.resume = true; saved.status = "running"; saved.job.completionPending = true;
  job.subagentTeam!.messages = [];
  const previousWorkers = workers.length;
  group = new SubagentWorker(ctx, context => { const worker = new FakeWorker(context); workers.push(worker); return worker; });
  await group.start(auth);
  expect(workers).toHaveLength(previousWorkers + 1);
  expect(saved).toMatchObject({ resume: false, status: "completed" });
  expect(job.subagentTeam!.messages).toContainEqual(expect.objectContaining({ agentId: agent.threadId, kind: "result", text: "Recovered completion report" }));
});
it("parses /subagent policy and rejects invalid limits and duplicate options", () => {
  expect(parseSubagentCommand("--max 4 --model small-model --effort medium")).toEqual({ action: "on", policy: { maxAgents: 4, model: "small-model", effort: "medium" } });
  expect(parseSubagentCommand("off").action).toBe("off");
  expect(() => parseSubagentCommand("on --max 11")).toThrow();
  expect(() => parseSubagentCommand("on --max 1 --max 2")).toThrow();
});
