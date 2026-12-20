import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SubagentWorker } from "../src/core/subagent-worker";
import type { WorkerContext, Outcome } from "../src/core/worker";
import type { Job } from "../src/shared/types";
import type { ManagedSubagent, SubagentMessage } from "../src/shared/subagents";
import { subagentTools } from "../src/core/subagent-tools";

const auth = { accessToken: "test-token", chatgptAccountId: "same-account", chatgptPlanType: "plus" };
class FakeWorker extends EventEmitter {
  settle!: (outcome: Outcome) => void;
  done = new Promise<Outcome>(resolve => { this.settle = resolve; });
  start = vi.fn(async (_auth: typeof auth) => { await this.ctx.checkpoint(this.ctx.job.threadId || randomUUID(), randomUUID()); });
  close = vi.fn(async () => {});
  stop = vi.fn(async () => { this.settle({ kind: "interrupted" }); });
  respond = vi.fn();
  steer = vi.fn(async () => {});
  quota = vi.fn(async () => ({}));
  operation = vi.fn(async (method: string, _params: unknown): Promise<any> => method === "model/list"
    ? { data: [{ id: "main-model", model: "main-model", defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }] }] } : {});
  constructor(readonly ctx: WorkerContext) { super(); }
}
let home: string, job: Job, group: SubagentWorker, workers: FakeWorker[], ctx: WorkerContext;
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 400; i++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
  throw Error("Condition not reached");
};
const tool = (name: string, args: unknown = {}, actor = "root") => group.tool(actor, name, args) as Promise<any>;
const BIG_PROMPT = "P".repeat(5000), BIG_REPORT = "R".repeat(8000);
function seedAgent(status: ManagedSubagent["status"], tag: string, error?: string) {
  const id = randomUUID();
  const agent: ManagedSubagent = {
    id, requestId: `seed-${tag}`, fingerprint: "seed", name: tag, status, resume: false, message: BIG_REPORT, error,
    job: { ...job, id, title: tag, prompt: `${BIG_PROMPT}-${tag}`, threadId: randomUUID(), turnId: randomUUID(), multiAgent: false },
  };
  job.subagentTeam!.agents.push(agent);
  return agent;
}
function seedMessage(agent: ManagedSubagent, text: string, delivered = true) {
  const team = job.subagentTeam!;
  const message: SubagentMessage = { id: ++team.sequence, agentId: agent.id, name: agent.name, kind: "result", text, at: Date.now(), ...(delivered ? { deliveredAt: Date.now() } : {}) };
  team.messages.push(message);
  return message;
}
// A long-lived team: 30 terminated agents plus completed agents that still hold slots.
function seedHistory() {
  const shutdown = Array.from({ length: 30 }, (_, i) => seedAgent("shutdown", `old-${i}`, `E${i}`.repeat(1)));
  const completed = Array.from({ length: 3 }, (_, i) => seedAgent("completed", `done-${i}`));
  const failed = seedAgent("errored", "failed-0", "X".repeat(4000));
  for (const agent of [...shutdown, ...completed, failed]) seedMessage(agent, BIG_REPORT);
  return { shutdown, completed, failed };
}
beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "relay-subagent-output-"));
  job = { id: randomUUID(), title: "Team", prompt: "Coordinate", cwd: home, mode: "cli", model: "main-model", effort: "high", bucket: "codex", state: "running", multiAgent: true, approvalPolicy: "on-request", sandbox: "workspaceWrite", accountId: "account-a", rotations: 0, createdAt: Date.now(), updatedAt: Date.now() };
  ctx = { job, home, cli: "test", resumePrompt: "resume", checkpoint: async (threadId, turnId) => { job.threadId = threadId; job.turnId = turnId; }, shouldStart: () => true, refresh: async () => auth, persist: vi.fn(async () => {}) };
  workers = [];
  group = new SubagentWorker(ctx, context => { const worker = new FakeWorker(context); workers.push(worker); return worker; });
  await group.start(auth);
});
afterEach(async () => { await group.stop().catch(() => {}); await group.close().catch(() => {}); await fs.rm(home, { recursive: true, force: true }); });

it("lists only open agents by default with bounded management fields and no full task or report", async () => {
  const { completed } = seedHistory();
  const listed = await tool("list_agents");
  expect(Array.isArray(listed)).toBe(true);
  expect(listed.map((agent: any) => agent.agentId)).toEqual(expect.arrayContaining(completed.map(agent => agent.id)));
  expect(listed).toHaveLength(4);
  expect(listed.some((agent: any) => agent.status === "shutdown")).toBe(false);
  for (const agent of listed) {
    expect(Object.keys(agent)).toEqual(expect.arrayContaining(["agentId", "requestId", "name", "provider", "model", "effort", "status", "hasActiveProcess"]));
    for (const heavy of ["prompt", "message", "nativeThreadId", "turnId", "parentThreadId"]) expect(agent).not.toHaveProperty(heavy);
    expect(agent.threadId).toBe(agent.agentId);
  }
  const text = JSON.stringify(listed);
  expect(text).not.toContain("PPPPP");
  expect(text).not.toContain("RRRRR");
  expect(text.length).toBeLessThan(4000);
  const failed = listed.find((agent: any) => agent.name === "failed-0");
  expect(failed.error.length).toBeLessThanOrEqual(300);
  expect(failed.errorTruncated).toBe(true);
});

it("pages terminated history on demand and rejects unbounded pages", async () => {
  const { shutdown } = seedHistory();
  const everything: any[] = [];
  let offset = 0;
  for (;;) {
    const page = await tool("list_agents", { includeTerminated: true, offset, limit: 10 });
    expect(page.length).toBeLessThanOrEqual(10);
    expect(JSON.stringify(page).length).toBeLessThan(9000);
    everything.push(...page);
    if (page.length < 10) break;
    offset += page.length;
  }
  expect(everything).toHaveLength(34);
  expect(new Set(everything.map(agent => agent.agentId)).size).toBe(34);
  expect(everything.filter(agent => agent.status === "shutdown").map(agent => agent.agentId).sort()).toEqual(shutdown.map(agent => agent.id).sort());
  expect(await tool("list_agents", { limit: 50 })).toHaveLength(4);
  await expect(tool("list_agents", { limit: 51 })).rejects.toThrow();
  await expect(tool("list_agents", { offset: -1 })).rejects.toThrow();
  expect(await tool("list_agents", {})).toHaveLength(4);
});

it("get_agent returns the original full detail so no task or report is lost", async () => {
  const { shutdown, failed } = seedHistory();
  const old = await tool("get_agent", { agentId: shutdown[0].id });
  expect(old).toMatchObject({ agentId: shutdown[0].id, threadId: shutdown[0].id, status: "shutdown", hasActiveProcess: false, prompt: `${BIG_PROMPT}-old-0`, message: BIG_REPORT });
  expect(old.nativeThreadId).toBe(shutdown[0].job.threadId);
  const bad = await tool("get_agent", { agentId: failed.id });
  expect(bad.message).toBe(BIG_REPORT);
  expect(bad.error).toBe("X".repeat(4000));
  await expect(tool("get_agent", { agentId: randomUUID() })).rejects.toMatchObject({ code: "AGENT_NOT_FOUND" });
  expect(subagentTools("root").map(item => item.name)).toContain("get_agent");
  expect(subagentTools("child").map(item => item.name)).not.toContain("get_agent");
  // Persisted state is untouched by the compact view.
  expect(job.subagentTeam!.agents.find(agent => agent.id === shutdown[0].id)!.job.prompt).toBe(`${BIG_PROMPT}-old-0`);
});

it("wait_agents returns compact agents and bounded report previews while read_messages stays lossless", async () => {
  const { completed } = seedHistory();
  const wait = await tool("wait_agents", { agentIds: [completed[0].id], after: 0, timeoutMs: 100, limit: 50 });
  expect(wait.agents).toHaveLength(1);
  expect(wait.agents[0]).toMatchObject({ agentId: completed[0].id, status: "completed" });
  expect(wait.agents[0]).not.toHaveProperty("prompt");
  expect(wait.agents[0]).not.toHaveProperty("message");
  const serialized = JSON.stringify(wait);
  expect(serialized).not.toContain("PPPPP");
  expect(serialized.length).toBeLessThan(12000);
  expect(wait.messages.length).toBeGreaterThan(0);
  for (const message of wait.messages) {
    expect(message.text.length).toBeLessThanOrEqual(1500);
    expect(message.truncated).toBe(true);
    expect(message.readFull).toEqual({ after: message.id - 1, limit: 1 });
  }
  expect(wait.fullReportsTool).toBe("read_messages");
  expect(wait.hasMore).toBe(true);
  // The durable cursor still reads every report completely.
  const full = await tool("read_messages", { after: wait.messages[0].id - 1, limit: 1 });
  expect(full.messages[0].text).toBe(BIG_REPORT);
  const all: SubagentMessage[] = [];
  for (let after = 0;;) {
    const page = await tool("read_messages", { after, limit: 50 });
    all.push(...page.messages); after = page.lastMessageId;
    if (!page.hasMore) break;
  }
  expect(all).toHaveLength(34);
  expect(all.every(message => message.text === BIG_REPORT)).toBe(true);
  // Following wait's own cursor also reaches every message.
  const seen: number[] = [];
  for (let after = 0, rounds = 0; rounds < 60; rounds++) {
    const page = await tool("wait_agents", { after, limit: 50, timeoutMs: 100 });
    seen.push(...page.messages.map((message: any) => message.id)); after = page.lastMessageId;
    if (!page.hasMore) break;
  }
  expect(seen).toHaveLength(34);
});

it("spawn, send and terminate receipts are compact and never echo the task", async () => {
  const task = `Do this ${BIG_PROMPT}`;
  const spawned = await tool("spawn_agent", { task, name: "worker" });
  expect(spawned).toMatchObject({ agentId: expect.any(String), requestId: expect.any(String), name: "worker", status: expect.any(String), hasActiveProcess: expect.any(Boolean) });
  expect(spawned.threadId).toBe(spawned.agentId);
  expect(JSON.stringify(spawned)).not.toContain("PPPPP");
  expect(await tool("spawn_agent", { task, name: "worker", requestId: spawned.requestId })).toMatchObject({ agentId: spawned.agentId });
  await until(() => workers.length === 2 && !!workers[1].ctx.job.threadId);
  const sent = await tool("send_message", { agentId: spawned.agentId, text: `Follow ${BIG_PROMPT}` });
  expect(JSON.stringify(sent)).not.toContain("PPPPP");
  expect(sent).toMatchObject({ agentId: spawned.agentId, hasActiveProcess: true });
  const ended = await tool("terminate_agent", { agentId: spawned.agentId });
  expect(JSON.stringify(ended)).not.toContain("PPPPP");
  expect(ended).toMatchObject({ agentId: spawned.agentId, status: "shutdown", hasActiveProcess: false });
  expect((await tool("get_agent", { agentId: spawned.agentId })).prompt).toBe(task);
  expect((await tool("list_agents")).map((agent: any) => agent.agentId)).not.toContain(spawned.agentId);
  expect((await tool("list_agents", { includeTerminated: true })).map((agent: any) => agent.agentId)).toContain(spawned.agentId);
});

it("automatic notifications carry only involved compact agents in bounded batches and never drop queued reports", async () => {
  seedHistory();
  const a = await tool("spawn_agent", { task: "Task A", name: "involved" });
  const b = await tool("spawn_agent", { task: "Task B", name: "bystander" });
  await until(() => workers.length === 3 && workers.slice(1).every(worker => !!worker.ctx.job.threadId));
  const original = workers[0].operation.getMockImplementation()!;
  const outputs: any[] = [];
  let open!: () => void; const gate = new Promise<void>(resolve => { open = resolve; });
  workers[0].operation.mockImplementation(async (method: string, params: any) => {
    if (method !== "turn/start") return original(method, params);
    outputs.push(JSON.parse(params.toolOutput.output)); await gate; return {};
  });
  const long = (index: number) => `report-${index} ${"Z".repeat(3000)}`;
  await tool("report", { requestId: "r0", text: long(0) }, a.agentId);
  await until(() => outputs.length === 1);
  for (let i = 1; i < 8; i++) await tool("report", { requestId: `r${i}`, text: long(i) }, a.agentId);
  open();
  await until(() => outputs.reduce((total, output) => total + output.messages.length, 0) === 8);
  const ids = outputs.flatMap(output => output.messages.map((message: any) => message.id));
  expect(new Set(ids).size).toBe(8);
  expect(ids).toEqual([...ids].sort((x, y) => x - y));
  expect(outputs.length).toBeGreaterThanOrEqual(2);
  for (const output of outputs) {
    expect(output.type).toBe("subagent_messages");
    expect(output.messages.length).toBeLessThanOrEqual(5);
    expect(JSON.stringify(output).length).toBeLessThan(10000);
    expect(output.fullReportsTool).toBe("read_messages");
    expect(output.agents.map((agent: any) => agent.agentId)).toEqual([a.agentId]);
    expect(JSON.stringify(output)).not.toContain(b.agentId);
    expect(JSON.stringify(output)).not.toContain("PPPPP");
    for (const message of output.messages) {
      expect(message.text.length).toBeLessThanOrEqual(1500);
      expect(message.truncated).toBe(true);
      expect(message.readFull).toEqual({ after: message.id - 1, limit: 1 });
    }
  }
  expect(outputs.some(output => output.remainingMessages > 0)).toBe(true);
  expect(outputs.at(-1).remainingMessages).toBe(0);
  console.info("Compact notification fixture:", JSON.stringify({
    reports: ids.length, batches: outputs.length,
    maxPayloadChars: Math.max(...outputs.map(output => JSON.stringify(output).length)),
  }));
  await until(() => job.subagentTeam!.messages.filter(message => message.agentId === a.agentId).every(message => message.deliveredAt));
  // Preview truncation is not data loss: every full report is still readable by cursor.
  for (const id of ids) {
    const page = await tool("read_messages", { after: id - 1, limit: 1 });
    expect(page.messages[0]).toMatchObject({ id });
    expect(page.messages[0].text).toMatch(/^report-\d Z{3000}$/);
  }
});

it("reconnect drains pending overflow with stable IDs and acknowledges only accepted batches", async () => {
  const agent = seedAgent("completed", "reconnect");
  const original = Array.from({ length: 13 }, (_, i) => seedMessage(agent, `pending-${i} ${BIG_REPORT}`, false));
  await group.stop(); await group.close();
  const outputs: any[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  group = new SubagentWorker(ctx, context => {
    const worker = new FakeWorker(context); workers.push(worker);
    worker.start.mockImplementation(async () => {
      if (context.toolOutput) outputs.push(JSON.parse(context.toolOutput.output));
      await gate;
    });
    worker.operation.mockImplementation(async (method: string, params: any) => {
      if (method === "turn/start") outputs.push(JSON.parse(params.toolOutput.output));
      return {};
    });
    return worker;
  });
  const starting = group.start(auth);
  await until(() => outputs.length === 1);
  expect(outputs[0].messages.length).toBeLessThanOrEqual(5);
  expect(original.every(message => !message.deliveredAt)).toBe(true);
  release(); await starting;
  await until(() => original.every(message => !!message.deliveredAt));
  const ids = outputs.flatMap(output => output.messages.map((message: any) => message.id));
  expect(ids).toEqual(original.map(message => message.id));
  expect(new Set(ids).size).toBe(13);
  for (const output of outputs) {
    expect(output.messages.length).toBeLessThanOrEqual(5);
    expect(output.messages.every((message: any) => message.text.length <= 1500)).toBe(true);
    expect(output.agents.map((agent: any) => agent.agentId)).toEqual([agent.id]);
  }
  expect((await tool("read_messages", { limit: 1 })).messages[0].text).toBe(original[0].text);
});

it("a rejected notification keeps its entire batch pending for retry", async () => {
  const agent = seedAgent("completed", "delivery-failure");
  const messages = Array.from({ length: 8 }, () => seedMessage(agent, BIG_REPORT, false));
  const root = workers[0];
  root.operation.mockRejectedValueOnce(new Error("turn unavailable"));
  (group as any).schedule();
  await until(() => root.operation.mock.calls.some(([method]) => method === "turn/start"));
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(messages.every(message => !message.deliveredAt)).toBe(true);
  (group as any).schedule();
  await until(() => messages.every(message => !!message.deliveredAt));
  const accepted = root.operation.mock.calls.filter(([method]) => method === "turn/start").slice(1);
  expect(accepted.flatMap(([, params]: any) => JSON.parse(params.toolOutput.output).messages.map((message: any) => message.id))).toEqual(messages.map(message => message.id));
});

it("reconnect with a pending user submission does not inject an acknowledged replay", async () => {
  const agent = seedAgent("completed", "pending-user");
  const message = seedMessage(agent, BIG_REPORT, true);
  const deliveredAt = message.deliveredAt;
  await group.stop(); await group.close();
  job.pendingMessage = "Continue with my correction";
  group = new SubagentWorker(ctx, context => {
    const worker = new FakeWorker(context); workers.push(worker); return worker;
  });
  await group.start(auth);
  expect(workers.at(-1)!.ctx.toolOutput).toBeUndefined();
  expect(message.deliveredAt).toBe(deliveredAt);
});

it("advertises compact defaults and retrieves full details through the real MCP server", async () => {
  const { shutdown } = seedHistory();
  const url = (workers[0].ctx.config!["mcp_servers.relay_subagents"] as any).url;
  const rpc = async (method: string, params: unknown = {}) => (await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: randomUUID(), method, params }),
  })).json();
  const catalog = await rpc("tools/list");
  const list = catalog.result.tools.find((tool: any) => tool.name === "list_agents");
  expect(list.inputSchema.properties.limit.default).toBe(10);
  expect(list.inputSchema.properties.includeTerminated.default).toBe(false);
  expect(catalog.result.tools.some((tool: any) => tool.name === "get_agent")).toBe(true);
  const compact = await rpc("tools/call", { name: "list_agents", arguments: {} });
  expect(JSON.parse(compact.result.content[0].text)).toHaveLength(4);
  expect(JSON.stringify(compact)).not.toContain(BIG_PROMPT);
  const detail = await rpc("tools/call", { name: "get_agent", arguments: { agentId: shutdown[0].id } });
  expect(JSON.parse(detail.result.content[0].text).prompt).toBe(shutdown[0].job.prompt);
});

it("truncates previews without splitting a Unicode surrogate pair", async () => {
  const agent = seedAgent("completed", "unicode");
  const original = "a".repeat(1499) + "😀中文";
  seedMessage(agent, original);
  const page = await tool("wait_agents", { after: 0 });
  expect(page.messages[0].text).toBe("a".repeat(1499));
  expect(page.messages[0].truncated).toBe(true);
  expect((await tool("read_messages", { after: 0 })).messages[0].text).toBe(original);
});
