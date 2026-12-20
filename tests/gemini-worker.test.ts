import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const transport = vi.hoisted(() => ({ rpc: undefined as any, openArgs: [] as any[] }));
const homes: string[] = [];
const workers: GeminiWorker[] = [];
const sharedAuth = {
  provider: "gemini", gemini: { runtime: "antigravity", authSource: "cockpit", access_token: "" },
  accessToken: "", chatgptAccountId: "cockpit:antigravity", chatgptPlanType: "Antigravity CLI",
} as const;
vi.mock("../src/core/gemini-rpc", () => ({ GeminiRpc: { assertHomeIdle: vi.fn(async () => {}), open: vi.fn(async (...args: any[]) => { transport.openArgs = args; return transport.rpc; }) } }));
import { classifyGeminiError, GeminiWorker } from "../src/core/gemini-worker";

describe("Gemini ACP worker", () => {
  async function isolatedHome() { const home = await mkdtemp(path.join(os.tmpdir(), "relay-gemini-test-")); homes.push(home); return home; }
  afterEach(async () => { for (const worker of workers.splice(0)) await worker.close(); vi.useRealTimers(); for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true }); });
  beforeEach(() => {
    const rpc = Object.assign(new EventEmitter(), {
      calls: [] as any[],
      async call(method: string, params: any) {
        this.calls.push([method, params]);
        if (method === "initialize") return { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
        if (method === "session/new") return { sessionId: "session-1",models:{availableModels:[{modelId:"gemini-test"}]} };
        if (method === "session/load") return {};
        if (method === "session/prompt") return { stopReason: "end_turn" };
        return {};
      }, notify: vi.fn(), respond: vi.fn(), reject: vi.fn(), close: vi.fn(async () => {}),
    });
    transport.rpc = rpc;
  });

  async function permissionWorker(job: Record<string, unknown> = {}) {
    const original = transport.rpc.call.bind(transport.rpc);
    let finish!: (value: any) => void;
    transport.rpc.call = vi.fn(async (method: string, params: any) => {
      if (method === "session/new") return { sessionId: "session-1", modes: { availableModes: [{ id: "plan" }] } };
      if (method === "session/prompt") {
        if (params.prompt[0]?.text?.startsWith("Parent instructions:")) return { stopReason: "end_turn" };
        return new Promise(resolve => { finish = resolve; });
      }
      return original(method, params);
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "work", sandbox: "workspaceWrite", approvalPolicy: "on-request", ...job }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    const chat = vi.fn();
    worker.on("chat", chat);
    await worker.start(sharedAuth);
    return { worker, finish, chat };
  }

  function permissionFrame(id = 7, kinds = ["allow_once", "reject_once"]) {
    return { id, method: "session/request_permission", params: {
      sessionId: "session-1", toolCall: { toolCallId: `command-${id}`, name: "run_command", title: "Run run_command", kind: "execute", rawInput: { CommandLine: "echo fixture", Cwd: "C:/work", SafeToAutoRun: false } },
      options: kinds.map(kind => ({ kind, optionId: kind, name: kind })),
    } };
  }

  it.each([
    { policy: "on-request", kinds: ["allow_once", "allow_always"], selected: "allow_once" },
    { policy: "never", kinds: ["allow_once", "reject_once"], selected: "allow_once" },
    { policy: "on-request", kinds: ["allow_always", "reject_once"], selected: "allow_always" },
    { policy: "never", kinds: ["allow_always", "reject_once"], selected: "allow_always" },
  ])("automatically allows a full-access native command with $policy using $selected", async ({ policy, kinds, selected }) => {
    const { worker, chat } = await permissionWorker({ sandbox: "dangerFullAccess", approvalPolicy: policy });
    const approval = vi.fn(); worker.on("approval", approval);
    transport.rpc.emit("request", permissionFrame(7, kinds));
    expect(transport.rpc.respond).toHaveBeenCalledWith(7, { outcome: { outcome: "selected", optionId: selected } });
    const turnId = chat.mock.calls.find(([method]) => method === "turn/started")![1].turn.id;
    expect(chat.mock.calls.filter(([method]) => method === "item/completed")).toEqual([
      ["item/completed", { threadId: "session-1", turnId, item: {
        type: "relayAutoApproval", id: expect.stringMatching(/^relayAutoApproval:/), text: "已选择自动允许", status: "completed",
      } }],
    ]);
    expect(approval).not.toHaveBeenCalled();
    expect((worker as any).requests.size).toBe(0);
    expect((worker as any).requestOptions.size).toBe(0);
  });

  it("keeps tool titles and kinds across interleaved partial ACP updates", async () => {
    const { worker, chat } = await permissionWorker();
    const stage = vi.fn();
    worker.on("stage", stage);
    const update = (frame: object) => transport.rpc.emit("session/update", { sessionId: "session-1", update: frame });
    update({ sessionUpdate: "tool_call", toolCallId: "a", title: "Read project", kind: "read" });
    update({ sessionUpdate: "tool_call", toolCall: { toolCallId: "b", title: "Run tests", kind: "execute" } });
    update({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "in_progress" });
    expect(chat).toHaveBeenLastCalledWith("item/updated", expect.objectContaining({
      item: expect.objectContaining({ id: "a", tool: "Read project", kind: "read" }),
    }));
    update({ sessionUpdate: "tool_call_update", toolCall: { toolCallId: "b", title: " ", status: "failed" } });
    update({ sessionUpdate: "tool_call_update", toolCallId: "a", status: "completed" });
    expect(chat.mock.calls.filter(([method]) => method === "item/completed").map(([, params]) => params.item)).toMatchObject([
      { id: "b", type: "mcpToolCall", tool: "Run tests", kind: "execute", status: "failed" },
      { id: "a", type: "mcpToolCall", tool: "Read project", kind: "read", status: "completed" },
    ]);
    expect(stage).toHaveBeenLastCalledWith("Read project");
  });

  it("does not report automatic approval for manual replies or a failed write", async () => {
    const { worker, chat } = await permissionWorker();
    transport.rpc.emit("request", permissionFrame(7));
    worker.respond("7", { decision: "accept" });
    const relay = permissionFrame(8);
    relay.params.toolCall.name = "mcp_relay_subagents_report";
    transport.rpc.respond.mockImplementationOnce(() => { throw Error("response stream closed"); });
    transport.rpc.emit("request", relay);
    await expect(worker.done).resolves.toMatchObject({ kind: "error" });
    expect(chat.mock.calls.some(([, params]) => params.item?.type === "relayAutoApproval")).toBe(false);
  });

  it("omits the automatic approval record when no allow option exists", async () => {
    const { chat } = await permissionWorker({ sandbox: "dangerFullAccess" });
    transport.rpc.emit("request", permissionFrame(7, ["reject_once"]));
    expect(transport.rpc.respond).toHaveBeenCalledWith(7, { outcome: { outcome: "cancelled" } });
    expect(chat.mock.calls.some(([, params]) => params.item?.type === "relayAutoApproval")).toBe(false);
  });

  it.each([
    { sandbox: "readOnly", approvalPolicy: "on-request" },
    { sandbox: "dangerFullAccess", planMode: true, approvalPolicy: "never" },
  ])("keeps native command restrictions for $sandbox plan=$planMode", async job => {
    const { worker, chat } = await permissionWorker(job);
    const approval = vi.fn(); worker.on("approval", approval);
    transport.rpc.emit("request", permissionFrame());
    expect(transport.rpc.respond).toHaveBeenCalledWith(7, { outcome: { outcome: "cancelled" } });
    expect(approval).not.toHaveBeenCalled();
    expect(chat.mock.calls.some(([, params]) => params.item?.type === "relayAutoApproval")).toBe(false);
  });

  it.each(["finish", "close", "disconnected", "respond failure"])("clears pending permission cards on %s", async action => {
    const { worker, finish } = await permissionWorker();
    const resolved: string[] = []; worker.on("approvalResolved", id => resolved.push(id));
    transport.rpc.emit("request", permissionFrame(7));
    transport.rpc.emit("request", permissionFrame(8));
    if (action === "finish") { finish({ stopReason: "end_turn" }); await worker.done; }
    else if (action === "close") await worker.close();
    else if (action === "disconnected") { transport.rpc.emit("disconnected", Error("connection closed")); await worker.done; }
    else {
      transport.rpc.respond = vi.fn(() => { throw Error("response stream closed"); });
      expect(() => worker.respond("7", { decision: "accept" })).toThrow("response stream closed");
    }
    expect((worker as any).requests.size).toBe(0);
    expect((worker as any).requestOptions.size).toBe(0);
    expect(resolved.sort()).toEqual(["7", "8"]);
  });

  it("rejects steering while approval is pending and allows it after the answer", async () => {
    const { worker, finish } = await permissionWorker();
    transport.rpc.emit("request", permissionFrame());
    await expect(worker.steer("continue")).rejects.toThrow(/先答复.*interrupt/);
    expect(transport.rpc.call.mock.calls.filter(([method]: any[]) => method === "session/prompt")).toHaveLength(1);
    expect(transport.rpc.notify).not.toHaveBeenCalledWith("session/cancel", expect.anything());
    expect(transport.rpc.close).not.toHaveBeenCalled();
    expect((worker as any).active).toBe(true);
    worker.respond("7", { decision: "accept" });
    await expect(worker.steer("continue")).resolves.toBeUndefined();
    finish({ stopReason: "end_turn" });
    await expect(worker.done).resolves.toMatchObject({ kind: "completed" });
  });

  it("rejects legacy credentials before preparing a profile or opening a transport", async () => {
    const home = await isolatedHome();
    const worker = new GeminiWorker({ home, cli: "agy", job: { id: "job" } } as any);
    workers.push(worker);
    transport.openArgs = [];
    await expect(worker.start({ ...sharedAuth, gemini: { access_token: "fixture" } })).rejects.toMatchObject({kind:"auth"});
    expect(transport.openArgs).toHaveLength(0);
    await expect((await import("node:fs/promises")).readdir(home)).resolves.toEqual([]);
  });

  it("initializes, creates session, sets requested model and streams prompt", async () => {
    const ctx: any = {
      home: await isolatedHome(), cli: "gemini", job: { id: "job", cwd: "C:/work", model: "gemini-test", pendingMessage: "hello", prompt: "hello", sandbox: "workspaceWrite" },
      resumePrompt: "", shouldStart: () => true, checkpoint: vi.fn(async () => {}),
      providerModels: async () => [{ id: "gemini-test", model: "gemini-test" }],
    };
    const worker = new GeminiWorker(ctx);
    workers.push(worker);
    await worker.start(sharedAuth);
    const rpc = transport.rpc;
    expect(rpc.calls.map((call: any[]) => call[0])).toEqual(["initialize", "session/new", "session/set_model", "session/prompt"]);
    expect(rpc.calls[0][1].clientInfo).toMatchObject({name: "codex-relay", title: "Supercode"});
    expect(rpc.calls[1][1]).toEqual({ cwd: "C:/work", mcpServers: [] });
    expect(rpc.calls[3][1].prompt).toEqual([{ type: "text", text: "User task:\nhello" }]);
    expect(transport.openArgs).toHaveLength(3);
    expect(transport.openArgs[2]).toEqual(expect.arrayContaining(["acp", "--disable-telemetry", "--add-dir","C:/work"]));
    rpc.emit("session/update", { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } } });
    await expect(worker.done).resolves.toMatchObject({ kind: "completed", model: "gemini-test" });
  });

  it.each([
    ["native generic failure banner", "⚠ Agent execution terminated due to error.", "recoverable"],
    ["quota", "⚠ Error 429, Message: Individual quota reached (RESOURCE_EXHAUSTED)", "quota"],
    ["authentication", "⚠ Authentication required", "recoverable"],
    ["unsupported model", "⚠ Error 404, Message: model gemini-test not found", "modelUnavailable"],
    ["transient backend", "⚠ Error 502, Message: Bad Gateway: Failed to connect to backend API", "recoverable"],
    ["transient route", "⚠ Error 404, Message: NOT_FOUND: Requested entity was not found.", "recoverable"],
  ] as const)("classifies a native %s diagnostic even when ACP returns end_turn", async (_label, diagnostic, expected) => {
    let finish!: (value: any) => void;
    const original = transport.rpc.call.bind(transport.rpc);
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any) {
      if (method === "session/prompt") return new Promise(resolve => finish = resolve);
      return original(method, params);
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "do work", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    const queued=worker.operation("turn/start",{input:[],toolOutput:{name:"relay_subagents",output:"Durable child report"}});
    const rejectedReport=expect(queued).rejects.toThrow();
    transport.rpc.emit("session/update", { sessionId: "session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: diagnostic } } });
    finish({ stopReason: "end_turn" });
    const outcome=await worker.done;
    expect(outcome).toMatchObject({kind:expected});
    if(_label==="authentication")expect(outcome.error).toMatchObject({kind:"auth"});
    await rejectedReport;
  });

  it.each(["initial", "steer"])("treats the exact native terminal network banner as recoverable on %s end_turn", async source => {
    const finishes: ((value: any) => void)[] = [];
    const original = transport.rpc.call.bind(transport.rpc);
    transport.rpc.call = vi.fn(async (method: string, params: any) => {
      if (method === "session/prompt") return new Promise(resolve => finishes.push(resolve));
      return original(method, params);
    });
    const job = { id: "job", cwd: "C:/work", prompt: "preserve this task", pendingMessage: "continue this task", sandbox: "workspaceWrite" };
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    const chats: any[] = [];
    worker.on("chat", (method, params) => chats.push([method, params]));
    await worker.start(sharedAuth);
    if (source === "steer") await worker.steer("continue");
    transport.rpc.emit("session/update", { sessionId: "session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ There was a network issue connecting to the server, please try again.\n" } } });
    finishes[source === "steer" ? 1 : 0]({ stopReason: "end_turn" });
    await expect(worker.done).resolves.toMatchObject({ kind: "recoverable", error: expect.objectContaining({ message: "There was a network issue connecting to the server, please try again." }) });
    expect(job.prompt).toBe("preserve this task");
    expect(chats.filter(([method]) => method === "turn/completed").map(([, params]) => params.turn.status)).toEqual(["interrupted"]);
    if (source === "steer") finishes[0]({ stopReason: "end_turn" });
  });

  it.each([
    ["ordinary network prose", "There was a network issue connecting to the server, please try again."],
    ["inline discussion", "The CLI said ⚠ There was a network issue connecting to the server, please try again. Here is an explanation."],
    ["quoted banner", "> ⚠ There was a network issue connecting to the server, please try again."],
    ["code block", "```text\n⚠ There was a network issue connecting to the server, please try again.\n```"],
    ["indented code", "    ⚠ There was a network issue connecting to the server, please try again."],
    ["discussion containing a banner line", "Example diagnostic:\n⚠ There was a network issue connecting to the server, please try again.\nThis is documentation."],
    ["native retry success", "⚠ API error (attempt 1): request failed: Post https://example.invalid: EOF\n⚠ API error (attempt 2): request failed: Post https://example.invalid: EOF\nCROSS_PROVIDER_LIVE_OK"],
  ])("keeps %s completed", async (_label, text) => {
    let finish!: (value: any) => void;
    const original = transport.rpc.call.bind(transport.rpc);
    transport.rpc.call = vi.fn(async (method: string, params: any) => {
      if (method === "session/prompt") return new Promise(resolve => finish = resolve);
      return original(method, params);
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "answer", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    transport.rpc.emit("session/update", { sessionId: "session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } });
    finish({ stopReason: "end_turn" });
    await expect(worker.done).resolves.toMatchObject({ kind: "completed" });
  });

  it("does not mistake a failed tool call for a failed turn when the agent answers successfully", async () => {
    let finish!: (value: any) => void;
    const original = transport.rpc.call.bind(transport.rpc);
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any) {
      if (method === "session/prompt") return new Promise(resolve => finish = resolve);
      return original(method, params);
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "answer", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    transport.rpc.emit("session/update", { sessionId: "session-1", update: { sessionUpdate: "tool_call_update", toolCall: { toolCallId: "tool-1", status: "failed", content: [{ type: "text", text: "Error 429: quota exceeded" }] } } });
    transport.rpc.emit("session/update", { sessionId: "session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "The tool failed, but here is the valid answer." } } });
    finish({ stopReason: "end_turn" });
    await expect(worker.done).resolves.toMatchObject({ kind: "completed" });
  });

  it("leaves ordinary assistant discussion of quotas and model errors as a successful answer", async () => {
    let finish!: (value: any) => void;
    const original = transport.rpc.call.bind(transport.rpc);
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any) {
      if (method === "session/prompt") return new Promise(resolve => finish = resolve);
      return original(method, params);
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "explain", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    transport.rpc.emit("session/update", { sessionId: "session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "An HTTP 429 quota error or a missing model would be a problem, but this is a normal explanation." } } });
    finish({ stopReason: "end_turn" });
    await expect(worker.done).resolves.toMatchObject({ kind: "completed" });
  });

  it("sends parent steering as a concurrent native session prompt", async () => {
    let finish!: (value: any) => void;
    let promptCalls = 0;
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any, timeout?: number) {
      this.calls.push([method, params, timeout]);
      if (method === "initialize") return { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
      if (method === "session/new") return { sessionId: "session-1" };
      if (method === "session/prompt") { promptCalls++; return promptCalls === 1 ? new Promise(resolve => finish = resolve) : Promise.resolve({ stopReason: "end_turn" }); }
      return {};
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "go", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    await expect(worker.steer("prioritize the tests")).resolves.toBeUndefined();
    expect(transport.rpc.calls.filter((call: any[]) => call[0] === "session/prompt")[1][1].prompt).toEqual([{ type: "text", text: "Parent instructions:\nprioritize the tests" }]);
    expect(transport.rpc.calls.filter((call: any[]) => call[0] === "session/prompt")[1][2]).toBe(15 * 60 * 1000);
    finish({ stopReason: "end_turn" });
    await worker.done;
  });

  it("keeps the turn open when the initial prompt ends before an accepted steer", async () => {
    let finishInitial!: (value: any) => void;
    let finishSteer!: (value: any) => void;
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any, timeout?: number) {
      this.calls.push([method, params, timeout]);
      if (method === "initialize") return { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
      if (method === "session/new") return { sessionId: "session-1" };
      if (method === "session/prompt") return new Promise(resolve => {
        if (params.prompt[0]?.text === "Parent instructions:\ncontinue the report") finishSteer = resolve;
        else finishInitial = resolve;
      });
      return {};
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "go", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    const chats: any[] = [];
    worker.on("chat", (method, params) => chats.push([method, params]));
    const outcomes: any[] = [];
    worker.done.then(outcome => outcomes.push(outcome));
    await worker.start(sharedAuth);

    const steering = worker.steer("continue the report");
    await expect(steering).resolves.toBeUndefined();
    finishInitial({ stopReason: "end_turn" });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(outcomes).toHaveLength(0);
    transport.rpc.emit("session/update", { sessionId: "session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "late steer report" } } });
    finishSteer({ stopReason: "end_turn" });

    await expect(steering).resolves.toBeUndefined();
    await expect(worker.done).resolves.toMatchObject({ kind: "completed" });
    expect(chats.find(([method, params]) => method === "item/completed" && params.item?.type === "agentMessage")?.[1].item.text).toContain("late steer report");
  });

  it("waits for every in-flight steer before sending a queued tool report", async () => {
    const finishes: Array<(value: any) => void> = [];
    let queuedPromptStarted!: () => void;
    const queuedPrompt = new Promise<void>(resolve => { queuedPromptStarted = resolve; });
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any) {
      this.calls.push([method, params]);
      if (method === "initialize") return { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
      if (method === "session/new") return { sessionId: "session-1" };
      if (method === "session/prompt") return new Promise(resolve => { finishes.push(resolve); if (finishes.length === 5) queuedPromptStarted(); });
      return {};
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "go", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    const firstSteer = worker.steer("first correction");
    const secondSteer = worker.steer("second correction");
    const report = worker.operation("turn/start", { input: [], toolOutput: { name: "relay_subagents", output: "Durable child report" } });
    const reportOutcome = report.then(value => ({ value }), error => ({ error }));
    await Promise.all([firstSteer, secondSteer]);
    finishes[0]({ stopReason: "end_turn" });
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(finishes).toHaveLength(3);
    finishes[2]({ stopReason: "end_turn" });
    const duringDrainSteer = worker.steer("arrived while draining");
    await expect(duringDrainSteer).resolves.toBeUndefined();
    expect(finishes).toHaveLength(4);
    await Promise.resolve(); await Promise.resolve();
    expect(finishes).toHaveLength(4);
    finishes[1]({ stopReason: "end_turn" });
    await Promise.resolve(); await Promise.resolve();
    expect(finishes).toHaveLength(4);
    finishes[3]({ stopReason: "end_turn" });
    await queuedPrompt;
    expect(finishes).toHaveLength(5);
    expect(transport.rpc.calls[6][1].prompt).toEqual([{ type: "text", text: "Tool output (relay_subagents):\nDurable child report" }]);
    finishes[4]({ stopReason: "end_turn" });
    await Promise.all([firstSteer, secondSteer, duringDrainSteer]);
    expect(await reportOutcome).toEqual({ value: undefined });
    await expect(worker.done).resolves.toMatchObject({ kind: "completed" });
  });

  it.each([
    ["quota", 429, "RESOURCE_EXHAUSTED: quota exceeded", "quota"],
    ["auth", 401, "UNAUTHENTICATED: authentication required", "recoverable"],
    ["model", 404, "MODEL_NOT_FOUND: model gemini-test not found", "modelUnavailable"],
  ] as const)("settles the worker after a queued prompt RPC rejects with %s", async (label, status, message, kind) => {
    let finishInitial!: (value: any) => void;
    let promptCalls = 0;
    const nativeFailure = Object.assign(Error(message), { status });
    const original = transport.rpc.call.bind(transport.rpc);
    transport.rpc.call = vi.fn(function(this: any, method: string, params: any) {
      if (method !== "session/prompt") return original(method, params);
      this.calls.push([method, params]);
      promptCalls++;
      return promptCalls === 1 ? new Promise(resolve => { finishInitial = resolve; }) : Promise.reject(nativeFailure);
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", model: "gemini-test", prompt: "go", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [{ id: "gemini-test", model: "gemini-test" }] } as any);
    workers.push(worker);
    const completions: any[] = [];
    worker.on("chat", (method, params) => { if (method === "turn/completed") completions.push(params.turn); });
    const outcomes: any[] = [];
    void worker.done.then(outcome => outcomes.push(outcome));
    await worker.start(sharedAuth);
    const report = worker.operation("turn/start", { input: [], toolOutput: { name: "relay_subagents", output: "Durable child report" } });
    const rejectedReport = expect(report).rejects.toBe(nativeFailure);
    expect(promptCalls).toBe(1);
    finishInitial({ stopReason: "end_turn" });
    await rejectedReport;
    expect(promptCalls).toBe(2);
    expect(transport.rpc.calls.filter(([method]: any[]) => method === "session/prompt")[1][1].prompt).toEqual([{ type: "text", text: "Tool output (relay_subagents):\nDurable child report" }]);
    await vi.waitFor(() => expect(outcomes).toHaveLength(1), { timeout: 250, interval: 5 });
    expect(outcomes[0]).toMatchObject({ kind, model: "gemini-test" });
    if (label === "auth") expect(outcomes[0].error).toMatchObject({ kind: "auth", cause: nativeFailure });
    else expect(outcomes[0].error).toBe(nativeFailure);
    expect(completions.map(turn => turn.status)).toEqual(["completed", "interrupted"]);
    expect(new Set(completions.map(turn => turn.id)).size).toBe(2);
    expect((worker as any).active).toBe(false);
    expect((worker as any).heartbeat).toBeUndefined();
    expect((worker as any).pendingSteers.size).toBe(0);
    expect((worker as any).queuedTurns).toHaveLength(0);
    expect((worker as any).activeQueuedTurns.size).toBe(0);
    await worker.close();
    expect(transport.rpc.close).toHaveBeenCalledOnce();
  });

  it("retries a missing native account catalog without sending or acknowledging the task",async()=>{
    const original=transport.rpc.call;
    transport.rpc.call=async function(method:string,params:any){
      if(method==="session/new")return {sessionId:"unauthenticated-session"};
      return original.call(this,method,params);
    };
    const checkpoint=vi.fn(async(_threadId:string,_turnId?:string,_submitted?:boolean)=>{});
    const worker=new GeminiWorker({home:await isolatedHome(),cli:"agy",job:{id:"job",model:"gemini-test",prompt:"task",pendingMessage:"task",sandbox:"workspaceWrite"},shouldStart:()=>true,checkpoint,providerModels:async()=>[{id:"gemini-test",model:"gemini-test"}]} as any);
    workers.push(worker);
    await expect(worker.start(sharedAuth)).rejects.toMatchObject({kind:"recoverable"});
    await expect(worker.done).resolves.toMatchObject({kind:"recoverable"});
    expect(transport.rpc.calls.some(([method]:string[])=>method==="session/prompt")).toBe(false);
    expect(checkpoint.mock.calls.every(call=>call[2]!==true)).toBe(true);
  });

  it("loads the persisted ACP session on recovery", async () => {
    const ctx: any = {
      home: await isolatedHome(), cli: "gemini", job: { id: "job", cwd: "C:/work", model: "", threadId: "session-old", pendingMessage: "continue", prompt: "continue", sandbox: "workspaceWrite" },
      resumePrompt: "", shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [],
    };
    const worker = new GeminiWorker(ctx);
    workers.push(worker);
    await worker.start(sharedAuth);
    expect(transport.rpc.calls.map((call: any[]) => call[0])).toEqual(["initialize", "session/load", "session/prompt"]);
    expect(transport.rpc.calls[1][1]).toMatchObject({ sessionId: "session-old", cwd: "C:/work" });
  });

  it("selects a grouped native model and its requested thinking level through ACP configuration options",async()=>{
    let options:any[]=[{id:"model",category:"model",type:"select",currentValue:"other-model",options:[{group:"coding",name:"Coding",options:[{value:"gemini-4-argon",name:"Argon"},{value:"other-model",name:"Other"}]}]},
      {id:"thought_level",category:"thought_level",type:"select",currentValue:"low",options:[{value:"low",name:"Low"},{value:"high",name:"High"}]}];
    transport.rpc.call=vi.fn(async(method:string,params:any)=>{
      transport.rpc.calls.push([method,params]);
      if(method==="initialize")return {authMethods:[{id:"oauth-personal"}]};
      if(method==="session/new")return {sessionId:"config-session",configOptions:options};
      if(method==="session/set_config_option") {options=options.map(option=>option.id===params.configId?{...option,currentValue:params.value}:option);return {configOptions:options};}
      return {stopReason:"end_turn"};
    });
    const worker=new GeminiWorker({home:await isolatedHome(),cli:"agy",job:{id:"job",model:"gemini-4-argon-high",effort:"high",prompt:"Inspect the task",sandbox:"workspaceWrite"},shouldStart:()=>true,checkpoint:vi.fn(async()=>{}),providerModels:async()=>[{id:"gemini-4-argon-high",model:"gemini-4-argon-high"}]} as any);
    workers.push(worker);await worker.start(sharedAuth);
    expect(transport.rpc.calls.filter(([method]:any[])=>method==="session/set_config_option")).toEqual([
      ["session/set_config_option",{sessionId:"config-session",configId:"model",value:"gemini-4-argon"}],
      ["session/set_config_option",{sessionId:"config-session",configId:"thought_level",value:"high"}],
    ]);
    expect(transport.rpc.calls.some(([method]:any[])=>method==="session/set_model")).toBe(false);
    await expect(worker.done).resolves.toMatchObject({kind:"completed",model:"gemini-4-argon-high"});
  });

  it.each(["unsupported effort","unconfirmed selection"])("does not send a task when the native config has %s",async(reason)=>{
    let options:any[]=[{id:"model",type:"select",currentValue:"other",options:[{value:"gemini-4-argon",name:"Argon"}]},
      {id:"thought_level",type:"select",currentValue:"low",options:[{value:"low",name:"Low"}]}];
    transport.rpc.call=vi.fn(async(method:string,params:any)=>{
      transport.rpc.calls.push([method,params]);
      if(method==="initialize")return {authMethods:[{id:"oauth-personal"}]};
      if(method==="session/new")return {sessionId:"config-session",configOptions:options};
      if(method==="session/set_config_option") {if(reason!=="unconfirmed selection")options=options.map(option=>option.id===params.configId?{...option,currentValue:params.value}:option);return {configOptions:options};}
      return {};
    });
    const worker=new GeminiWorker({home:await isolatedHome(),cli:"agy",job:{id:"job",model:"gemini-4-argon",effort:"high",prompt:"Preserve input",sandbox:"workspaceWrite"},shouldStart:()=>true,checkpoint:vi.fn(async()=>{}),providerModels:async()=>[{id:"gemini-4-argon",model:"gemini-4-argon"}]} as any);
    workers.push(worker);await expect(worker.start(sharedAuth)).rejects.toMatchObject({kind:"modelUnavailable"});
    expect(transport.rpc.calls.some(([method]:any[])=>method==="session/prompt")).toBe(false);
  });

  it("installs Relay instructions with the native system-prompt extension when advertised",async()=>{
    const original=transport.rpc.call.bind(transport.rpc);
    transport.rpc.call=vi.fn(async(method:string,params:any)=>{
      if(method==="initialize")return {agentCapabilities:{_meta:{antigravity:{systemPrompt:{append:true}}}},authMethods:[{id:"oauth-personal"}]};
      return original(method,params);
    });
    const worker=new GeminiWorker({home:await isolatedHome(),cli:"agy",job:{id:"job",cwd:"C:/work",prompt:"Review the implementation",sandbox:"workspaceWrite"},instructions:"You are the only Relay main agent; use Relay tools for delegation.",shouldStart:()=>true,checkpoint:vi.fn(async()=>{}),providerModels:async()=>[]} as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    expect(transport.rpc.calls.find(([method]:any[])=>method==="session/new")[1]).toMatchObject({_meta:{antigravity:{systemPrompt:{append:"You are the only Relay main agent; use Relay tools for delegation."}}}});
    expect(transport.rpc.calls.find(([method]:any[])=>method==="session/prompt")[1].prompt).toEqual([{type:"text",text:"User task:\nReview the implementation"}]);
  });

  it("uses flat relay MCP config and acknowledges an ACP prompt before it finishes", async () => {
    let finish!: (value: any) => void;
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any) {
      this.calls.push([method, params]);
      if (method === "initialize") return { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
      if (method === "session/new") return { sessionId: "session-1" };
      if (method === "session/prompt") return new Promise(resolve => finish = resolve);
      return {};
    });
    const ctx: any = {
      home: await isolatedHome(), cli: "gemini", config: { "mcp_servers.relay_subagents": { url: "http://127.0.0.1/mcp", headers: { Authorization: "test" } } },
      job: { id: "job", cwd: "C:/work", model: "", prompt: "initial", sandbox: "workspaceWrite", approvalPolicy: "on-request" },
      resumePrompt: "resume", shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [],
    };
    const worker = new GeminiWorker(ctx);
    workers.push(worker);
    await worker.start(sharedAuth);
    expect(transport.rpc.calls[1][1].mcpServers).toEqual([{ type: "http", name: "relay_subagents", url: "http://127.0.0.1/mcp", headers: [{ name: "Authorization", value: "test" }] }]);
    expect(transport.rpc.calls[2][1].prompt).toEqual([{ type: "text", text: "User task:\ninitial" }]);
    expect(ctx.checkpoint).toHaveBeenCalledWith("session-1", expect.any(String), false);
    expect(ctx.job.submissionUncertain).toBe(true);
    finish({ stopReason: "end_turn" });
    await worker.done;
    expect(ctx.checkpoint).toHaveBeenCalledWith("session-1", expect.any(String), true);
    expect(ctx.job.submissionUncertain).toBe(false);
  });

  it("passes native profile arguments and denies delegation and write tools in read-only mode", async () => {
    const home = await isolatedHome();
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any) {
      this.calls.push([method, params]);
      if (method === "initialize") return { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
      if (method === "session/new") return { sessionId: "session-1", modes: { availableModes: [{ id: "plan" }] } };
      return {};
    });
    const ctx: any = { home, cli: "gemini", job: { id: "job", cwd: home, prompt: "look", sandbox: "readOnly" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] };
    const worker = new GeminiWorker(ctx); workers.push(worker);
    await worker.start(sharedAuth);
    expect(transport.openArgs[2]).toEqual(expect.arrayContaining(["acp", "--gemini-dir", path.join(home, ".gemini"), "--add-dir",home,"--sandbox"]));
    const hooks=JSON.parse(await (await import("node:fs/promises")).readFile(path.join(home,".gemini","config","hooks.json"),"utf8"));
    const matcher=new RegExp(hooks["relay-worker-policy"].PreToolUse[0].matcher);
    for(const name of ["invoke_subagent","run_command","write_to_file"])expect(matcher.test(name)).toBe(true);
    expect(matcher.test("mcp__relay_subagents__report")).toBe(false);
  });

  it("keeps ordinary read-only jobs out of native plan mode while denying write permission", async () => {
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any) {
      this.calls.push([method, params]);
      if (method === "initialize") return { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
      if (method === "session/new") return { sessionId: "readonly-session" };
      if (method === "session/prompt") return new Promise(() => {});
      return {};
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "inspect", sandbox: "readOnly", approvalPolicy: "never" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    expect(transport.rpc.calls.some(([method]: any[]) => method === "session/set_mode" || method === "session/set_config_option")).toBe(false);
    transport.rpc.emit("request", { id: 91, method: "session/request_permission", params: { toolCall: { title: "write_to_file", kind: "execute" }, options: [{ kind: "allow_once", optionId: "allow" }, { kind: "reject_once", optionId: "deny" }] } });
    expect(transport.rpc.respond).toHaveBeenCalledWith(91, { outcome: { outcome: "cancelled" } });
  });

  it("moves a restored read-only session out of stale plan mode using its declared config", async () => {
    let mode = "plan";
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any) {
      this.calls.push([method, params]);
      if (method === "initialize") return { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
      if (method === "session/load") return { configOptions: [{ id: "mode", category: "mode", type: "select", currentValue: mode, options: [{ value: "default" }, { value: "accept-edits" }, { value: "plan" }] }] };
      if (method === "session/set_config_option") { mode = params.value; return { configOptions: [{ id: "mode", category: "mode", type: "select", currentValue: mode, options: [{ value: "default" }, { value: "accept-edits" }, { value: "plan" }] }] }; }
      if (method === "session/prompt") return new Promise(() => {});
      return {};
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", threadId: "old-session", cwd: "C:/work", prompt: "inspect", sandbox: "readOnly" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    expect(transport.rpc.calls).toContainEqual(["session/set_config_option", { sessionId: "old-session", configId: "mode", value: "accept-edits" }]);
    expect(mode).toBe("accept-edits");
  });

  it("still requires and enforces native plan mode for explicit planMode jobs", async () => {
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any) {
      this.calls.push([method, params]);
      if (method === "initialize") return { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
      if (method === "session/new") return { sessionId: "plan-session", modes: { availableModes: [{ id: "plan" }] } };
      if (method === "session/prompt") return new Promise(() => {});
      return {};
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "plan", sandbox: "workspaceWrite", planMode: true }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    expect(transport.rpc.calls).toContainEqual(["session/set_mode", { sessionId: "plan-session", modeId: "plan" }]);
    transport.rpc.emit("session/update", { sessionId: "plan-session", update: { sessionUpdate: "current_mode_update", currentModeId: "default" } });
    await expect(worker.done).resolves.toMatchObject({ kind: "error" });
  });

  it.each(["structured", "diagnostic"])("propagates a %s steer failure to the worker outcome", async kind => {
    let finishInitial!: (value: any) => void;
    let finishControl!: (value: any) => void;
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "go", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any) {
      this.calls.push([method, params]);
      if (method === "initialize") return { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
      if (method === "session/new") return { sessionId: "session-1" };
      if (method === "session/prompt") return new Promise(resolve => {
        if (params.prompt[0]?.text?.startsWith("Parent instructions:")) finishControl = resolve;
        else finishInitial = resolve;
      });
      return {};
    });
    await worker.start(sharedAuth);
    await expect(worker.steer("continue")).resolves.toBeUndefined();
    if (kind === "diagnostic") transport.rpc.emit("session/update", { sessionId: "session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "⚠ Error 503, Message: UNAVAILABLE" } } });
    finishControl(kind === "structured" ? { stopReason: "error", error: { status: 429, message: "RESOURCE_EXHAUSTED: quota exceeded" } } : { stopReason: "end_turn" });
    await expect(worker.done).resolves.toMatchObject({ kind: kind === "structured" ? "quota" : "recoverable" });
    finishInitial({ stopReason: "end_turn" });
  });

  it("surfaces a synchronous steer dispatch failure instead of acknowledging it", async () => {
    const original = transport.rpc.call.bind(transport.rpc);
    transport.rpc.call = vi.fn(function(this: any, method: string, params: any, timeout?: number) {
      if (method === "session/prompt" && params.prompt[0]?.text?.startsWith("Parent instructions:")) throw Error("RPC dispatch failed");
      return original(method, params, timeout);
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "go", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    await expect(worker.steer("fail now")).rejects.toThrow("RPC dispatch failed");
    expect((worker as any).pendingSteers.size).toBe(0);
    await worker.stop();
  });

  it("propagates an RPC rejection when cancellation notification also throws", async () => {
    const original = transport.rpc.call.bind(transport.rpc);
    let finishInitial!: (value: any) => void;
    let rejectSteer!: (error: Error) => void;
    transport.rpc.call = vi.fn(function(this: any, method: string, params: any, timeout?: number) {
      if (method === "session/prompt" && params.prompt[0]?.text?.startsWith("Parent instructions:")) return new Promise((_resolve, reject) => { rejectSteer = reject; });
      if (method === "session/prompt") return new Promise(resolve => { finishInitial = resolve; });
      return original(method, params, timeout);
    });
    transport.rpc.notify = vi.fn((method: string) => { if (method === "session/cancel") throw Error("cancel notify failed"); });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "go", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    await expect(worker.steer("will reject")).resolves.toBeUndefined();
    rejectSteer(Error("native RPC rejected steering"));
    await expect(worker.done).resolves.toMatchObject({ kind: "error", error: expect.objectContaining({ message: "native RPC rejected steering" }) });
    finishInitial({ stopReason: "end_turn" });
  });

  it("rejects the steering call when its native RPC rejects before dispatch acknowledgement", async () => {
    const original = transport.rpc.call.bind(transport.rpc);
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "go", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    transport.rpc.call = vi.fn(function(this: any, method: string, params: any, timeout?: number) {
      if (method === "session/prompt" && params.prompt[0]?.text?.startsWith("Parent instructions:")) return Promise.reject(Error("immediate native rejection"));
      return original(method, params, timeout);
    });
    await worker.start(sharedAuth);
    await expect(worker.steer("reject immediately")).rejects.toThrow("immediate native rejection");
    await expect(worker.done).resolves.toMatchObject({ kind: "error" });
  });

  it.each(["stop", "close"])("cancels pending steers and queued reports immediately on %s", async action => {
    const finishes: Array<(value: any) => void> = [];
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any) {
      this.calls.push([method, params]);
      if (method === "initialize") return { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
      if (method === "session/new") return { sessionId: "session-1" };
      if (method === "session/prompt") return new Promise(resolve => finishes.push(resolve));
      return {};
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "go", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    const chats: any[] = [];
    worker.on("chat", (...event) => chats.push(event));
    transport.rpc.notify = vi.fn((method: string) => { if (method === "session/cancel") throw Error("cancel notify failed"); });
    await worker.start(sharedAuth);
    await Promise.all([worker.steer("one"), worker.steer("two")]);
    const report = worker.operation("turn/start", { input: [], toolOutput: { name: "relay_subagents", output: "report" } });
    const rejectedReport = expect(report).rejects.toThrow();
    if (action === "stop") { await worker.stop(); await worker.close(); } else await worker.close();
    await expect(worker.done).resolves.toMatchObject({ kind: "interrupted" });
    await rejectedReport;
    expect(transport.rpc.close).toHaveBeenCalled();
    const chatCount = chats.length;
    for (const finish of finishes) finish({ stopReason: "end_turn" });
    transport.rpc.emit("session/update", { sessionId: "session-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "late" } } });
    await Promise.resolve(); await Promise.resolve();
    expect(chats).toHaveLength(chatCount);
    expect(transport.rpc.notify).toHaveBeenCalledWith("session/cancel", { sessionId: "session-1" });
  });

  it("rejects a queued turn already shifted into its active prompt when stopped", async () => {
    const finishes: Array<(value: any) => void> = [];
    let queuedPromptStarted!: () => void;
    const queuedPrompt = new Promise<void>(resolve => { queuedPromptStarted = resolve; });
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any) {
      this.calls.push([method, params]);
      if (method === "initialize") return { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
      if (method === "session/new") return { sessionId: "session-1" };
      if (method === "session/prompt") return new Promise(resolve => { finishes.push(resolve); if (finishes.length === 2) queuedPromptStarted(); });
      return {};
    });
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "go", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    const report = worker.operation("turn/start", { input: [], toolOutput: { name: "relay_subagents", output: "report" } });
    const rejectedReport = expect(report).rejects.toThrow();
    finishes[0]({ stopReason: "end_turn" });
    await queuedPrompt;
    await worker.stop();
    await expect(worker.done).resolves.toMatchObject({ kind: "interrupted" });
    await rejectedReport;
    finishes[1]({ stopReason: "end_turn" });
  });

  it("stops and clears pending approvals even when their response stream has closed", async () => {
    const original = transport.rpc.call.bind(transport.rpc);
    transport.rpc.call = vi.fn((method: string, params: any) => method === "session/prompt" ? new Promise(() => {}) : original(method, params));
    const home = await isolatedHome();
    const worker = new GeminiWorker({ home, cli: "agy", job: { id: "job", cwd: home, prompt: "inspect", sandbox: "workspaceWrite", approvalPolicy: "on-request" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    const resolved: string[] = [];
    worker.on("approvalResolved", id => resolved.push(id));
    await worker.start(sharedAuth);
    transport.rpc.emit("request", { id: 7, method: "session/request_permission", params: { toolCall: { title: "run_command", kind: "execute" }, options: [{ kind: "allow_once", optionId: "allow" }] } });
    transport.rpc.respond = vi.fn(() => { throw Error("closed response stream"); });
    await expect(worker.stop()).resolves.toBeUndefined();
    await expect(worker.done).resolves.toMatchObject({ kind: "interrupted" });
    expect(resolved).toEqual(["7"]);
    await worker.close();
    expect(transport.rpc.close).toHaveBeenCalled();
    await expect((await import("node:fs/promises")).access(path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"))).rejects.toThrow();
  });

  it("routes native permission requests through approval without writing credentials", async () => {
    const home = await isolatedHome();
    const worker = new GeminiWorker({ home, cli: "agy", job: { id: "job", cwd: home, prompt: "inspect", sandbox: "workspaceWrite", approvalPolicy: "on-request" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [] } as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    const approvals: any[] = [];
    worker.on("approval", value => approvals.push(value));
    transport.rpc.emit("request", { id: 7, method: "session/request_permission", params: { toolCall: { title: "run_command", kind: "execute" }, options: [{ kind: "allow_once", optionId: "allow" }, { kind: "reject_once", optionId: "deny" }] } });
    expect(approvals).toHaveLength(1);
    worker.respond(approvals[0].id, { decision: "accept" });
    expect(transport.rpc.respond).toHaveBeenCalledWith(7, { outcome: { outcome: "selected", optionId: "allow" } });
    const tokenFile = path.join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token");
    await expect((await import("node:fs/promises")).access(tokenFile)).rejects.toMatchObject({code:"ENOENT"});
    await worker.close();
    await expect((await import("node:fs/promises")).access(tokenFile)).rejects.toThrow();
  });

  it.each(["relay_subagents", "other_server"])("respects explicit MCP server identity for %s even with a Relay-like title", async server => {
    const original=transport.rpc.call.bind(transport.rpc);
    let finish!: (value:unknown)=>void;
    transport.rpc.call=async(method:string,params:any)=>method==="session/prompt"
      ? new Promise(resolve=>{finish=resolve;}) : original(method,params);
    const home=await isolatedHome();
    const worker=new GeminiWorker({home,cli:"agy",job:{id:"job",cwd:home,prompt:"inspect",sandbox:"workspaceWrite",approvalPolicy:"never"},shouldStart:()=>true,checkpoint:vi.fn(async()=>{}),providerModels:async()=>[]} as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    transport.rpc.emit("request",{id:9,method:"session/request_permission",params:{
      toolCall:{title:"relay_subagents_report",kind:"other",_meta:{mcp:{serverName:server}}},
      options:[{kind:"allow_once",optionId:"allow"},{kind:"reject_once",optionId:"deny"}],
    }});
    finish({stopReason:"end_turn"});
    await worker.done;
    expect(transport.rpc.respond).toHaveBeenCalledWith(9,{outcome:server==="relay_subagents"
      ? {outcome:"selected",optionId:"allow"} : {outcome:"cancelled"}});
  });

  it.each([
    {label:"native eager tool name",tool:{name:"mcp_relay_subagents_list_models",title:"Run mcp_relay_subagents_list_models",rawInput:{toolSummary:"Read available models"}},allowed:true},
    {label:"native lazy Relay call",tool:{name:"call_mcp_tool",title:"Run call_mcp_tool",rawInput:{ServerName:"relay_subagents",ToolName:"read_messages",Arguments:{after:0}}},allowed:true},
    {label:"native lazy foreign server",tool:{name:"mcp_relay_subagents_report",title:"Run mcp_relay_subagents_report",rawInput:{ServerName:"other_server",ToolName:"report",Arguments:{text:"foreign"}}},allowed:false},
  ])("handles $label without prompting for unrelated permissions",async({tool,allowed})=>{
    const original=transport.rpc.call.bind(transport.rpc);
    let finish!: (value:unknown)=>void;
    transport.rpc.call=async(method:string,params:any)=>method==="session/prompt"
      ? new Promise(resolve=>{finish=resolve;}) : original(method,params);
    const home=await isolatedHome();
    const worker=new GeminiWorker({home,cli:"agy",job:{id:"job",cwd:home,prompt:"inspect",sandbox:"workspaceWrite",approvalPolicy:"never"},shouldStart:()=>true,checkpoint:vi.fn(async()=>{}),providerModels:async()=>[]} as any);
    workers.push(worker);
    await worker.start(sharedAuth);
    transport.rpc.emit("request",{id:10,method:"session/request_permission",params:{
      toolCall:{...tool,kind:"other"},options:[{kind:"allow_once",optionId:"allow"},{kind:"reject_once",optionId:"deny"}],
    }});
    finish({stopReason:"end_turn"});
    await worker.done;
    expect(transport.rpc.respond).toHaveBeenCalledWith(10,{outcome:allowed
      ? {outcome:"selected",optionId:"allow"} : {outcome:"cancelled"}});
  });

  it("leaves renewal to agy during a shared session", async () => {
    vi.useFakeTimers();
    transport.rpc.call = vi.fn(async function(this: any, method: string, params: any) {
      this.calls.push([method, params]);
      if (method === "initialize") return { agentInfo: { name: "Antigravity ACP Server" }, authMethods: [{ id: "oauth-personal" }] };
      if (method === "session/new") return { sessionId: "session-1" };
      if (method === "session/prompt") return new Promise(() => {});
      return {};
    });
    const refresh = vi.fn(async () => {});
    const worker = new GeminiWorker({ home: await isolatedHome(), cli: "agy", job: { id: "job", cwd: "C:/work", prompt: "work", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn(async () => {}), providerModels: async () => [], refresh } as any);
    workers.push(worker);
    await worker.start({ ...sharedAuth, gemini: { ...sharedAuth.gemini, expiry_date: Date.now() + 1_000 } });
    await expect(worker.steer("pending control during renewal")).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(refresh).not.toHaveBeenCalled();
    expect(transport.rpc.notify).not.toHaveBeenCalledWith("session/cancel", expect.anything());
  });

  it("settles once and releases active state when the submission checkpoint fails", async () => {
    const ctx: any = { home: await isolatedHome(), cli: "gemini", job: { id: "job", cwd: "C:/work", prompt: "hello", sandbox: "workspaceWrite" }, shouldStart: () => true, checkpoint: vi.fn().mockRejectedValue(Error("checkpoint failed")), providerModels: async () => [] };
    const worker = new GeminiWorker(ctx); workers.push(worker);
    const outcomes: any[] = []; worker.done.then(outcome => outcomes.push(outcome));
    await expect(worker.start(sharedAuth)).rejects.toThrow("checkpoint failed");
    await Promise.resolve();
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].kind).toBe("error");
    expect((worker as any).active).toBe(false);
    await worker.stop();
    expect(outcomes).toHaveLength(1);
  });

  it.each([
    [{ detail: { status: 429, error: { status: "RESOURCE_EXHAUSTED" } } }, "quota"],
    [{ detail: { status: 404, error: { status: "MODEL_NOT_FOUND" } } }, "modelUnavailable"],
    [{ detail: { status: 403, error: { status: "MODEL_ACCESS_DENIED" } } }, "modelUnavailable"],
    [{ detail: { status: 401, error: { status: "UNAUTHENTICATED" } } }, "auth"],
    [{ detail: { status: 503, error: { status: "UNAVAILABLE" } } }, "recoverable"],
    [{ detail: { status: 404, error: { status: "NOT_FOUND", message: "Requested entity was not found." } } }, "recoverable"],
  ] as const)("classifies Gemini RPC detail fixture %#", (fixture, expected) => {
    expect(classifyGeminiError(fixture)).toBe(expected);
  });

  it("retains unacknowledged user input across an RPC failure and ties final reports to the current turn", async()=>{
    let rejectPrompt!:(error:unknown)=>void;
    const originalCall=transport.rpc.call.bind(transport.rpc);
    transport.rpc.call=vi.fn(async(method:string,params:any)=>method==="session/prompt"?new Promise((_,reject)=>{rejectPrompt=reject;}):originalCall(method,params));
    const job:any={id:"job",cwd:"C:/work",prompt:"original task",pendingMessage:"original task",sandbox:"workspaceWrite"};
    const checkpoint=vi.fn(async(threadId:string,turnId?:string,submitted?:boolean)=>{job.threadId=threadId;if(turnId)job.turnId=turnId;if(submitted)job.pendingMessage=undefined;});
    const worker=new GeminiWorker({home:await isolatedHome(),cli:"gemini",job,checkpoint,shouldStart:()=>true,providerModels:async()=>[],resumePrompt:"resume",refresh:vi.fn()} as any);workers.push(worker);
    const chats:any[]=[];worker.on("chat",(method,params)=>chats.push([method,params]));
    await worker.start(sharedAuth);
    expect(job.pendingMessage).toBe("original task");expect(job.submissionUncertain).toBe(true);
    rejectPrompt({detail:{status:503,error:{status:"UNAVAILABLE"}}});
    expect((await worker.done).kind).toBe("recoverable");expect(job.pendingMessage).toBe("original task");expect(job.submissionUncertain).toBe(true);
    expect(checkpoint.mock.calls.some(call=>call[2]===true)).toBe(false);
    expect(chats.find(([method])=>method==="item/completed")?.[1]).toMatchObject({turnId:job.turnId,item:{status:"interrupted"}});
  });
});
