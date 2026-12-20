import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SubagentWorker } from "../src/core/subagent-worker";
import type { WorkerContext, Outcome } from "../src/core/worker";
import type { Job } from "../src/shared/types";
import type { ProviderModel } from "../src/shared/providers";

const geminiTransport = vi.hoisted(() => ({rpc:undefined as any, resolveFirstPrompt:undefined as ((value:any)=>void)|undefined}));
vi.mock("../src/core/gemini-rpc", () => ({GeminiRpc:{open:vi.fn(async()=>geminiTransport.rpc),assertHomeIdle:vi.fn(async()=>{})}}));

const codexModels: ProviderModel[] = [{id:"codex-main", model:"codex-main", displayName:"Codex", description:"", provider:"codex", defaultReasoningEffort:"high", supportedReasoningEfforts:[{reasoningEffort:"high",description:""}]}];
const geminiModels: ProviderModel[] = [{id:"gemini-fast", model:"gemini-fast", displayName:"Gemini", description:"", provider:"gemini", isDefault:true, defaultReasoningEffort:"", supportedReasoningEfforts:[]}];
const codexAuth = {accessToken:"codex-token", chatgptAccountId:"codex-account", chatgptPlanType:"plus", provider:"codex" as const};
const geminiAuth = {accessToken:"", chatgptAccountId:"gemini-account", chatgptPlanType:"", provider:"gemini" as const, gemini:{authSource:"cockpit" as const,access_token:""}};

class SimulatedWorker extends EventEmitter {
  settle!: (outcome: Outcome) => void;
  done = new Promise<Outcome>(resolve => this.settle = resolve);
  start = vi.fn(async (auth: typeof codexAuth | typeof geminiAuth) => {
    expect(auth.provider).toBe(this.ctx.job.provider || "codex");
    await this.ctx.checkpoint(this.ctx.job.threadId || randomUUID(), randomUUID());
  });
  close = vi.fn(async () => {});
  stop = vi.fn(async () => this.settle({kind:"interrupted"}));
  respond = vi.fn();
  steer = vi.fn(async () => {});
  quota = vi.fn(async () => ({}));
  operation = vi.fn(async (method: string, params: any): Promise<any> => {
    if (method === "model/list") return {data: this.ctx.job.provider === "gemini" ? geminiModels : codexModels};
    if (method === "turn/start") { this.emit("chat", "item/completed", {item:{type:"agentMessage",text:"tool output received"}}); return {}; }
    return {};
  });
  constructor(readonly ctx: WorkerContext) { super(); }
}

let home: string, job: Job, ctx: WorkerContext, group: SubagentWorker, workers: SimulatedWorker[], releases: ReturnType<typeof vi.fn>[], runtimeCalls: number;
const until = async (condition: () => boolean) => {
  for (let i=0; i<200; i++) { if (condition()) return; await new Promise(resolve => setTimeout(resolve,5)); }
  throw Error("Condition not reached");
};
const factory = (context: WorkerContext) => { const worker = new SimulatedWorker(context); workers.push(worker); return worker; };

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "relay-cross-provider-test-"));
  job = {id:randomUUID(),title:"Root",prompt:"delegate",cwd:home,mode:"cli",provider:"codex",model:"codex-main",effort:"high",bucket:"codex",state:"running",multiAgent:true,approvalPolicy:"on-request",sandbox:"workspaceWrite",accountId:"codex-account",rotations:0,createdAt:Date.now(),updatedAt:Date.now()};
  runtimeCalls = 0; releases = []; workers = [];
  geminiTransport.resolveFirstPrompt = undefined;
  ctx = {
    job,home,cli:"codex-cli",geminiCli:"gemini-cli",resumePrompt:"resume",
    checkpoint:async (threadId,turnId) => { job.threadId=threadId; job.turnId=turnId; }, shouldStart:()=>true,
    refresh:async()=>codexAuth, persist:vi.fn(async()=>{}),
    providerModels:async provider => provider === "gemini" ? geminiModels : codexModels,
    childRuntime:async child => {
      runtimeCalls++;
      const isGemini = child.provider === "gemini";
      child.accountId = isGemini ? "gemini-account-id" : "codex-account-id";
      const release = vi.fn(async (_outcome?: Outcome) => {}); releases.push(release);
      const auth = isGemini ? geminiAuth : codexAuth;
      return {auth,cli:isGemini ? "gemini-cli" : "codex-cli",models:isGemini ? geminiModels : codexModels,refresh:async()=>auth,release};
    },
  };
  group = new SubagentWorker(ctx,factory); await group.start(codexAuth);
});
afterEach(async () => { await group.stop().catch(()=>{}); await group.close().catch(()=>{}); await fs.rm(home,{recursive:true,force:true}); });

it("lists provider-specific catalogs, starts a Gemini child with its own runtime, and persists its provider identity", async () => {
  expect(await group.tool("root","list_models",{provider:"gemini"})).toEqual(geminiModels);
  const state:any = await group.tool("root","spawn_agent",{task:"Inspect a separate area",provider:"gemini"});
  await until(()=>workers.length===2 && workers[1].start.mock.calls.length===1);
  const child = job.subagentTeam!.agents[0];
  expect(child.job).toMatchObject({provider:"gemini",model:"gemini-fast",effort:"",bucket:"gemini:gemini-fast",accountId:"gemini-account-id"});
  expect(state.provider).toBe("gemini");
  expect(workers[1].ctx.cli).toBe("gemini-cli");
  expect((workers[1].ctx.config as any)["mcp_servers.relay_subagents"].url).toMatch(/^http:\/\//);
  expect(workers[1].start).toHaveBeenCalledWith(geminiAuth);
  expect(await workers[1].operation("model/list",{})).toMatchObject({data:geminiModels});
  await group.tool(state.threadId,"report",{text:"Gemini child progress"});
  await until(()=>workers[0].operation.mock.calls.some(([method])=>method==="turn/start"));
  expect(workers[0].operation.mock.calls.find(([method])=>method==="turn/start")?.[1]).toMatchObject({input:[],toolOutput:{name:"relay_subagents",output:expect.stringContaining("Gemini child progress")}});
  workers[1].settle({kind:"completed"});
  await until(()=>releases.length===1 && releases[0].mock.calls.length===1);
  expect(releases[0]).toHaveBeenCalledWith({kind:"completed"});
  expect(workers[1].close).toHaveBeenCalledOnce();
});

it("uses a quota-eligible cross-provider default while preserving explicit model choices", async () => {
  ctx.subagentModelCatalog = async () => [
    {...geminiModels[0], availability:"limited", remainingFraction:0},
    {...geminiModels[0], id:"gemini-available", model:"gemini-available", isDefault:false, availability:"available", remainingFraction:0.5},
  ];
  const automatic:any = await group.tool("root", "spawn_agent", {provider:"gemini", task:"choose an available default"});
  expect(automatic.model).toBe("gemini-available");
  const explicit:any = await group.tool("root", "spawn_agent", {provider:"gemini", model:"gemini-fast", task:"respect explicit choice"});
  expect(explicit.model).toBe("gemini-fast");
});

it("does not allocate a child when every automatic cross-provider choice is quota-ineligible", async () => {
  ctx.subagentModelCatalog = async () => [{...geminiModels[0], availability:"limited", remainingFraction:0}];
  await expect(group.tool("root", "spawn_agent", {provider:"gemini", task:"no automatic quota"})).rejects.toMatchObject({code:"MODEL_QUOTA_UNAVAILABLE"});
  expect(job.subagentTeam!.agents).toHaveLength(0);
});

it("releases a quota-limited cross-provider child after close and resumes its thread only on follow-up", async () => {
  const state:any = await group.tool("root","spawn_agent",{task:"Check quota recovery",provider:"gemini"});
  await until(()=>workers.length===2 && !!workers[1].ctx.job.threadId);
  const threadId=workers[1].ctx.job.threadId;
  workers[1].settle({kind:"quota"});
  await until(()=>job.subagentTeam!.agents[0].status==="errored");
  expect(job.subagentTeam!.agents[0]).toMatchObject({resume:false,error:expect.stringContaining("quota")});
  expect(runtimeCalls).toBe(1);
  expect(releases[0]).toHaveBeenCalledWith({kind:"quota"});
  expect(workers[1].close).toHaveBeenCalledOnce();
  expect(workers[1].close.mock.invocationCallOrder[0]).toBeLessThan(releases[0].mock.invocationCallOrder[0]);
  await group.tool("root","send_message",{agentId:state.agentId,text:"Continue after quota review"});
  await until(()=>workers.length===3 && runtimeCalls===2 && workers[2].start.mock.calls.length===1);
  expect(workers[2].ctx.job.threadId).toBe(threadId);
  expect(job.accountId).toBe("codex-account");
  expect(workers[0].stop).not.toHaveBeenCalled();
  workers[2].settle({kind:"completed"});
  await until(()=>releases[1].mock.calls.length===1);
  workers[0].settle({kind:"completed"});
  expect((await group.done).kind).toBe("completed");
  expect(state.provider).toBe("gemini");
});

it("stops a same-provider child at quota without moving the main agent or retrying automatically", async () => {
  ctx.canStartChild = () => false; // The main account cannot serve this child's model.
  await group.tool("root", "spawn_agent", {task:"Independent same-platform model task", provider:"codex"});
  await until(() => workers.length === 2 && !!workers[1].ctx.job.threadId);
  expect(runtimeCalls).toBe(1);
  expect(workers[1].ctx.job.accountId).toBe("codex-account-id");
  const rootQuota=vi.fn(),childQuota=vi.fn();group.on("quota",rootQuota);group.on("childQuota",childQuota);
  const windows={codex:{reached:true}};
  workers[1].emit("quota",windows);
  expect(rootQuota).not.toHaveBeenCalled();
  expect(childQuota).toHaveBeenCalledWith("codex-account-id",windows);
  const thread = workers[1].ctx.job.threadId;
  workers[1].settle({kind:"quota"});
  const child = job.subagentTeam!.agents[0];
  await until(() => child.status === "errored");
  expect(runtimeCalls).toBe(1);
  expect(child.resume).toBe(false);
  expect(releases[0]).toHaveBeenCalledWith({kind:"quota"});
  await group.tool("root","send_message",{agentId:child.id,text:"Continue after quota review"});
  await until(() => workers.length === 3 && workers[2].start.mock.calls.length === 1);
  expect(workers[2].ctx.job.threadId).toBe(thread);
  expect(workers[2].ctx.job.model).toBe("codex-main");
  expect(job.accountId).toBe("codex-account");
  expect(workers[0].stop).not.toHaveBeenCalled();
});

it("requires a new follow-up after every quota interruption without changing model", async () => {
  const state:any = await group.tool("root", "spawn_agent", {task:"Keep the requested model", provider:"gemini"});
  for (let attempt = 1; attempt <= 11; attempt++) {
    await until(() => !!workers[attempt]?.start.mock.calls.length);
    workers[attempt].settle({kind:"quota"});
    await until(() => job.subagentTeam!.agents[0].status === "errored");
    expect(runtimeCalls).toBe(attempt);
    expect(job.subagentTeam!.agents[0].resume).toBe(false);
    await group.tool("root","send_message",{agentId:state.agentId,text:`User requested continuation ${attempt}`});
  }
  await until(() => runtimeCalls === 12 && !!workers[12]?.start.mock.calls.length);
  expect(workers.slice(1).every(worker => worker.ctx.job.model === "gemini-fast")).toBe(true);
  expect(job.subagentTeam!.agents[0].id).toBe(state.agentId);
  expect(workers[0].stop).not.toHaveBeenCalled();
});

it("does not inherit Codex effort onto a Gemini model without effort support and honors a Gemini effort pin with an actionable error", async () => {
  const state:any = await group.tool("root","spawn_agent",{task:"Use Gemini defaults",provider:"gemini"});
  expect(state.effort).toBe("");
  await group.stop(); await group.close();
  job.subagentPolicy={maxAgents:10,provider:"gemini",effort:"high"};
  const next = new SubagentWorker(ctx,factory); group=next;
  await next.start(codexAuth);
  await expect(next.tool("root","spawn_agent",{task:"Pinned effort unsupported"})).rejects.toMatchObject({code:"EFFORT_NOT_SUPPORTED",nextAction:expect.stringContaining("Omit effort")});
});

it("rejects cross-provider spawning with an explicit scheduler action when no child runtime exists", async () => {
  await group.stop(); await group.close();
  (ctx as any).childRuntime=undefined;
  group=new SubagentWorker(ctx,factory); await group.start(codexAuth);
  await expect(group.tool("root","spawn_agent",{task:"No cross-platform lease",provider:"gemini"})).rejects.toMatchObject({code:"PROVIDER_UNAVAILABLE",nextAction:expect.stringContaining("scheduler")});
  expect(job.subagentTeam!.agents).toHaveLength(0);
});

it("selects the real Gemini worker by provider and simulates its ACP auth, flat MCP, chat, nonblocking start, model/list and turn/start contracts", async () => {
  await group.stop(); await group.close();
  job.provider="gemini"; job.model="gemini-fast"; job.effort=""; job.bucket="gemini"; job.threadId=undefined; job.turnId=undefined;
  const rpc = Object.assign(new EventEmitter(), {
    calls:[] as any[], promptCount:0,
    async call(method:string, params:any) {
      this.calls.push([method,params]);
      if (method==="initialize") return {authMethods:[{id:"oauth-personal"}]};
      if (method==="session/new") return {sessionId:"gemini-root-session",models:{availableModels:[{modelId:"gemini-fast"}]}};
      if (method==="session/prompt") {
        this.promptCount++;
        if (this.promptCount===1) return new Promise(resolve=>geminiTransport.resolveFirstPrompt=resolve);
        return {stopReason:"end_turn"};
      }
      return {};
    },
    notify:vi.fn(), respond:vi.fn(), reject:vi.fn(), close:vi.fn(async()=>{}),
  });
  geminiTransport.rpc=rpc;
  group=new SubagentWorker(ctx);
  await group.start(geminiAuth);
  expect(geminiTransport.resolveFirstPrompt).toEqual(expect.any(Function));
  expect(rpc.calls.map(([method])=>method)).not.toContain("authenticate");
  expect(rpc.calls).toContainEqual(["session/set_model",{sessionId:"gemini-root-session",modelId:"gemini-fast"}]);
  const session = rpc.calls.find(([method])=>method==="session/new")![1];
  expect(session.mcpServers).toEqual([expect.objectContaining({type:"http",name:"relay_subagents",url:expect.stringMatching(/^http:\/\//)})]);
  const chats:any[]=[]; group.on("chat",(method,params)=>chats.push([method,params]));
  rpc.emit("session/update",{update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text:"hello from gemini"}}});
  expect(chats.some(([method])=>method==="item/agentMessage/delta")).toBe(true);
  expect(await group.operation("model/list",{})).toMatchObject({data:geminiModels});
  const toolOutput={name:"relay_subagents",output:"child report"};
  const turn=group.operation("turn/start",{input:[],toolOutput});
  geminiTransport.resolveFirstPrompt!({stopReason:"end_turn"});
  await turn;
  expect(rpc.calls.filter(([method])=>method==="session/prompt")[1][1].prompt).toContainEqual({type:"text",text:"Tool output (relay_subagents):\nchild report"});
  await group.stop(); await group.close();
});

it("runs a Codex child under a Gemini root with the Codex runtime and bucket", async () => {
  job.provider="gemini"; job.model="gemini-fast"; job.effort=""; job.bucket="gemini";
  await group.stop(); await group.close();
  workers=[]; releases=[]; runtimeCalls=0;
  group=new SubagentWorker(ctx,factory); await group.start(geminiAuth);
  const state:any=await group.tool("root","spawn_agent",{task:"Use Codex platform",provider:"codex"});
  await until(()=>workers.length===2 && workers[1].start.mock.calls.length===1);
  expect(workers[1].ctx.job).toMatchObject({provider:"codex",model:"codex-main",effort:"high",bucket:"codex",accountId:"codex-account-id"});
  expect(workers[1].start).toHaveBeenCalledWith(codexAuth);
  expect(workers[1].ctx.cli).toBe("codex-cli");
  expect(state.provider).toBe("codex");
  workers[1].settle({kind:"completed"});
  await until(()=>releases.length===1 && releases[0].mock.calls.length===1);
});

it("releases a runtime acquired during terminate or parent-cancel races without starting the child", async () => {
  const acquisitions:Array<(runtime:any)=>void>=[];
  (ctx as any).childRuntime=vi.fn(()=>new Promise(resolve=>acquisitions.push(resolve)));
  const first:any=await group.tool("root","spawn_agent",{task:"Terminate during account acquisition",provider:"gemini"});
  await until(()=>acquisitions.length===1);
  const firstRuntime={auth:geminiAuth,cli:"gemini-cli",models:geminiModels,refresh:async()=>geminiAuth,release:vi.fn(async()=>{})};
  const terminating=group.tool("root","terminate_agent",{agentId:first.agentId});
  await until(()=>job.subagentTeam!.agents[0].status==="interrupting");
  acquisitions[0](firstRuntime); await terminating;
  expect(firstRuntime.release).toHaveBeenCalledWith({kind:"interrupted"});
  expect(workers).toHaveLength(1);

  const second:any=await group.tool("root","spawn_agent",{task:"Cancel during account acquisition",provider:"gemini"});
  await until(()=>acquisitions.length===2);
  const secondRuntime={auth:geminiAuth,cli:"gemini-cli",models:geminiModels,refresh:async()=>geminiAuth,release:vi.fn(async()=>{})};
  job.stopIntent="cancel";
  const cancelling=group.stop();
  await until(()=>Boolean((group as any).stopping));
  acquisitions[1](secondRuntime); await cancelling;
  expect(secondRuntime.release).toHaveBeenCalledWith({kind:"interrupted"});
  expect(workers).toHaveLength(1);
  expect(job.subagentTeam!.agents.find(agent=>agent.id===second.agentId)).toMatchObject({resume:false,status:"interrupted"});
});

it("does not restart a quota-limited child when the root reconnects during cleanup", async () => {
  await group.tool("root","spawn_agent",{task:"Child quota race",provider:"gemini"});
  await until(()=>workers.length===2 && !!workers[1].ctx.job.threadId);
  let finish!: () => void;
  const closing = new Promise<void>(resolve=>{finish=resolve;});
  workers[1].close.mockImplementationOnce(()=>closing);
  workers[1].settle({kind:"quota"});
  try {
    await until(()=>workers[1].close.mock.calls.length===1);
    workers[0].settle({kind:"recoverable"});
    await until(()=>Boolean((group as any).stopping));
  } finally {finish();}
  expect((await group.done).kind).toBe("recoverable");
  expect(releases[0]).toHaveBeenCalledWith({kind:"quota"});
  expect(job.subagentTeam!.agents[0].resume).toBe(false);
  group=new SubagentWorker(ctx,factory);
  await group.start(codexAuth);
  expect(workers).toHaveLength(3);
  expect(workers[2].ctx.job).toBe(job);
  expect(runtimeCalls).toBe(1);
});

it("does not release a cross-provider runtime when worker close fails", async () => {
  const state:any=await group.tool("root","spawn_agent",{task:"Check close ownership",provider:"gemini"});
  await until(()=>workers.length===2 && workers[1].start.mock.calls.length===1);
  await workers[1].start.mock.results[0].value;
  workers[1].close.mockRejectedValueOnce(Error("child process not confirmed stopped"));
  workers[1].settle({kind:"completed"});
  await workers[1].done;
  await new Promise(resolve=>setTimeout(resolve,50));
  expect(workers[1].close).toHaveBeenCalled();
  expect((await group.done).kind).toBe("error");
  expect(releases[0]).not.toHaveBeenCalled();
  expect(job.subagentTeam!.agents.find(agent=>agent.id===state.agentId)).toBeDefined();
});

it("keeps the main team open while a refreshed Google child resumes its saved thread", async () => {
  await group.tool("root","spawn_agent",{task:"Continue after access token refresh",provider:"gemini"});
  await until(()=>workers.length===2 && !!workers[1].ctx.job.threadId);
  const threadId=workers[1].ctx.job.threadId;
  let mainFinished=false;void group.done.then(()=>{mainFinished=true;});
  workers[1].settle({kind:"recoverable",error:Object.assign(Error("Access token refreshed"),{kind:"auth"})});
  await until(()=>releases[0].mock.calls.length===1);
  workers[0].settle({kind:"completed"});
  await new Promise(resolve=>setTimeout(resolve,50));expect(mainFinished).toBe(false);
  expect(await group.tool("root","wait_agents",{agentIds:[job.subagentTeam!.agents[0].id],timeoutMs:20})).toMatchObject({allFinished:false,timedOut:true});
  await vi.waitFor(()=>expect(workers[2]?.start).toHaveBeenCalled(),{timeout:2500});
  expect(workers[2].ctx.job.threadId).toBe(threadId);expect(runtimeCalls).toBe(2);
  workers[2].settle({kind:"completed"});
});

it("does not automatically loop a cross-provider backend failure without an auth refresh marker", async () => {
  await group.tool("root","spawn_agent",{task:"Report backend interruption",provider:"gemini"});
  await until(()=>workers.length===2 && !!workers[1].ctx.job.threadId);
  workers[1].settle({kind:"recoverable",error:Error("Backend unavailable")});
  await until(()=>job.subagentTeam!.agents[0].status==="errored");
  expect(runtimeCalls).toBe(1);expect(workers[0].stop).not.toHaveBeenCalled();
});
