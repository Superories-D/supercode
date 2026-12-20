import {EventEmitter} from "node:events";
import {promises as fs} from "node:fs";
import os from "node:os";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {Scheduler} from "../src/core/scheduler";
import {SubagentWorker} from "../src/core/subagent-worker";
import {Store} from "../src/core/store";
import {NativeCreations} from "../src/main/native-creations";
import {eligible,pickAccount} from "../src/core/quota";
import {normalizeProviderJob,recordProviderOutcome,workerAuthFor} from "../src/core/provider-routing";
import {cockpitAntigravityEnvironment} from "../src/core/antigravity-profile";
import {resolveAntigravityCli} from "../src/core/antigravity-cli";
import {taskPrompt} from "../src/core/completion";
import type {Account,Job,NewJob,Quota} from "../src/shared/types";
import type {Outcome,WorkerAuth,WorkerContext} from "../src/core/worker";

const quota=():Quota=>({limitId:"gemini:gemini-pro",observedAt:Date.now(),reached:false,primary:{usedPercent:10,windowDurationMins:null,resetsAt:Date.now()+60_000},secondary:null});
function account(id:string,provider:"codex"|"gemini",models=["gemini-pro","gemini-flash"]):Account {
  return {id,provider,identity:id,label:id,email:id+"@example.test",plan:"test",enabled:true,status:"ready",blockedUntil:null,failureCount:0,
    modelAccess:{ids:models,observedAt:Date.now(),complete:true},
    quotas:provider==="codex"?{codex:{...quota(),limitId:"codex"}}:Object.fromEntries(models.map(model=>["gemini:"+model,quota()]))};
}
class TestWorker extends EventEmitter {
  settle!:(outcome:Outcome)=>void;
  done=new Promise<Outcome>(resolve=>{this.settle=resolve;});
  auth?:WorkerAuth;
  started=false;
  initialPrompt="";
  constructor(readonly ctx:WorkerContext){super();}
  async start(auth:WorkerAuth){this.auth=auth;this.initialPrompt=taskPrompt(this.ctx);await this.ctx.checkpoint(this.ctx.job.threadId||randomUUID(),randomUUID());this.started=true;}
  async stop(){this.settle({kind:"interrupted"});}
  async close(){}
  async quota(){return {};}
  async operation(){return {};}
  respond(){}
}
let root:string,store:Store,scheduler:Scheduler,workers:TestWorker[];
let inspectHook:((account:Account)=>void)|undefined;
function useTeams(){
 const groups:SubagentWorker[]=[];
 (scheduler as any).factories.cli=(ctx:WorkerContext)=>{
  const group=new SubagentWorker(ctx,context=>{const worker=new TestWorker(context);workers.push(worker);return worker;});
  groups.push(group);return group;
 };
 return groups;
}
const task=():NewJob=>({title:"Gemini integration",prompt:"Keep the original task",cwd:root,provider:"gemini",mode:"cli",model:"gemini-pro",effort:"",bucket:"codex",sandbox:"workspaceWrite",approvalPolicy:"on-request",interactive:true});
async function until(condition:()=>boolean){for(let i=0;i<200;i++){if(condition())return;await new Promise(resolve=>setTimeout(resolve,10));}throw Error("Condition not reached");}
beforeEach(async()=>{
 root=await fs.mkdtemp(path.join(os.tmpdir(),"relay-gemini-routing-"));store=new Store(root);await store.load();
 store.data.settings.resetWarmupEnabled=false;store.data.settings.antigravityCliPath="managed-agy.exe";workers=[];inspectHook=undefined;
 store.data.accounts=[account("codex","codex",["gpt-6-luna"]),account("google-a","gemini"),account("google-b","gemini")];
 const accounts={busy:new Set(),cancelLogin:async()=>{},drain:async()=>{},
   inspect:vi.fn(async(id:string)=>{const a=store.data.accounts.find(row=>row.id===id)!;for(const q of Object.values(a.quotas))q.observedAt=Date.now();inspectHook?.(a);
    return {auth:{provider:a.provider,gemini:a.provider==="gemini"?{access_token:id+"-access",refresh_token:"vault-only"}:undefined,tokens:{access_token:id+"-access",refresh_token:"vault-only",id_token:""}},quotas:a.quotas,
      models:a.modelAccess!.ids.map(model=>{const effort=/-(medium|high)$/.exec(model)?.[1];return {id:model,model,displayName:model,description:"",defaultReasoningEffort:effort||"",supportedReasoningEfforts:effort?[{reasoningEffort:effort,description:""}]:[]};})};}),
   refreshTokens:async(id:string)=>({tokens:{access_token:id+"-new",id_token:""},gemini:{access_token:id+"-new"}})};
 scheduler=new Scheduler(store,accounts as any,{cli:ctx=>{const worker=new TestWorker(ctx);workers.push(worker);return worker;},desktop:()=>{throw Error("Unexpected desktop worker");}});
 scheduler.runtimeReady=provider=>provider==="gemini";
});
afterEach(async()=>{vi.restoreAllMocks();await scheduler.shutdown();await fs.rm(root,{recursive:true,force:true});});

it("admits Gemini with Codex unavailable, isolates Google auth, and requires explicit resume after quota",async()=>{
 const job=await scheduler.add(task());await until(()=>workers[0]?.started&&job.state==="running");
 expect(job.bucket).toBe("gemini:gemini-pro");expect(job.accountId).toBe("google-a");
 expect(workers[0].ctx.cli).toBe("managed-agy.exe");expect(workers[0].auth).toMatchObject({provider:"gemini",gemini:{access_token:"google-a-access"}});
 expect(workers[0].auth!.gemini!.refresh_token).toBeUndefined();const thread=job.threadId;
 workers[0].settle({kind:"quota"});await (scheduler as any).currentRun;
 await (scheduler as any).tick();expect(workers).toHaveLength(1);
 expect(job).toMatchObject({state:"paused",accountId:"google-a",rotations:0,threadId:thread});
 await scheduler.control(job.id,"resume");
 await (scheduler as any).tick();await until(()=>workers[1]?.started);
 expect(job.accountId).toBe("google-b");expect(job.threadId).toBe(thread);expect(job.rotations).toBe(0);
 expect(store.data.accounts[0].quotas.codex.reached).toBe(false);
 expect(eligible(store.data.accounts[1],"gemini:gemini-flash",Date.now())).toBe(true);
});

it("switches an active main across providers with one worker, the same conversation and a durable context handoff",async()=>{
 scheduler.runtimeReady=()=>true;
 const job=await scheduler.add(task());await until(()=>workers[0]?.started&&job.state==="running");
 const id=job.id,oldThread=job.threadId,home=store.jobHome(id);
 workers[0].emit("chat","item/completed",{turnId:job.turnId,item:{id:"partial-work",type:"agentMessage",text:"CONTINUITY_MARKER: inspected files; do not repeat completed work."}});
 await (scheduler as any).chats.flush(id);
 const stop=vi.spyOn(workers[0],"stop");
 await scheduler.switchProvider({id,provider:"codex",model:"gpt-6-luna",effort:""});
 await (scheduler as any).tick();await until(()=>workers[1]?.started);
 expect(stop).toHaveBeenCalledOnce();expect(workers).toHaveLength(2);
 expect(job.id).toBe(id);expect(store.jobHome(id)).toBe(home);expect(job.threadId).not.toBe(oldThread);
 expect(workers[1].ctx.job.provider).toBe("codex");expect(workers[1].auth?.accessToken).toBe("codex-access");expect(workers[1].auth?.gemini).toBeUndefined();
 expect(workers[1].initialPrompt).toContain("CONTINUITY_MARKER");expect(workers[1].initialPrompt).toContain("Keep the original task");
 const journal=await (scheduler as any).chats.read(id);
 expect(journal.items.some((row:any)=>row.text?.includes("CONTINUITY_MARKER"))).toBe(true);
 expect(store.data.jobs).toHaveLength(1);
});

it("does not change the main provider or start a second worker after an unconfirmed stop",async()=>{
 scheduler.runtimeReady=()=>true;
 const job=await scheduler.add(task());await until(()=>workers[0]?.started&&job.state==="running");
 const oldThread=job.threadId;
 const stop=vi.spyOn(workers[0],"stop").mockRejectedValueOnce(Error("stop unconfirmed"));
 await expect(scheduler.switchProvider({id:job.id,provider:"codex",model:"gpt-6-luna",effort:""})).rejects.toThrow();
 expect(job.provider).toBe("gemini");expect(job.threadId).toBe(oldThread);expect(workers).toHaveLength(1);
 stop.mockRestore();
 workers[0].settle({kind:"interrupted"});await (scheduler as any).currentRun;
});

it("continues a task switched during preparation without starting the cancelled old worker",async()=>{
 scheduler.runtimeReady=()=>true;
 let release!:()=>void,entered=false;
 const gate=new Promise<void>(resolve=>{release=resolve;});
 (scheduler as any).beforeStart=async()=>{entered=true;await gate;};
 const job=await scheduler.add(task());await until(()=>entered);
 const switching=scheduler.switchProvider({id:job.id,provider:"codex",model:"gpt-6-luna",effort:""});
 await until(()=>job.state==="pausing");release();await switching;
 expect(workers).toHaveLength(0);expect(job.state).toBe("queued");
 await (scheduler as any).tick();await until(()=>workers[0]?.started);
 expect(job.provider).toBe("codex");expect(workers[0].initialPrompt).toContain("Keep the original task");
});

it("preserves the stopped old conversation and explains a post-stop transcript failure",async()=>{
 scheduler.runtimeReady=()=>true;
 const job=await scheduler.add(task());await until(()=>workers[0]?.started&&job.state==="running");
 const chats=(scheduler as any).chats,flush=chats.flush.bind(chats);
 const spy=vi.spyOn(chats,"flush").mockImplementation(async(id:any)=>{
   if(job.state==="paused")throw Error("journal unavailable");
   return flush(id);
 });
 await expect(scheduler.switchProvider({id:job.id,provider:"codex",model:"gpt-6-luna",effort:""})).rejects.toThrow("journal unavailable");
 expect(job.provider).toBe("gemini");expect(job.state).toBe("paused");
 expect(job.lastError).toContain("原对话已保留");expect(workers).toHaveLength(1);
 spy.mockRestore();
});

it("does not dispatch a model on a Google account that only exposes other models",async()=>{
 store.data.accounts=[account("only-flash","gemini",["gemini-flash"]),account("codex","codex",["gemini-pro"])];
 const job=await scheduler.add(task());await until(()=>job.state==="waiting");
 expect(workers).toHaveLength(0);expect(scheduler.operations().cards.find(card=>card.id===job.id)!.gates.map(gate=>gate.code)).not.toContain("cli");
});

it("unions distinct account catalogs for Gemini without mixing Codex models",async()=>{
 store.data.accounts=[account("flash-only","gemini",["gemini-flash"]),account("pro-only","gemini",["gemini-pro"]),account("codex","codex",["gpt-6-luna"])];
 expect((await scheduler.providerModels("gemini")).map(model=>model.model).sort()).toEqual(["gemini-flash","gemini-pro"]);
});

it("uses the union catalog to dispatch a same-provider child independently while keeping the main account",async()=>{
 const groups=useTeams();
 store.data.accounts=[account("google-a","gemini",["Argon-medium"]),account("google-b","gemini",["Argon-medium","Hydrogen-high"]),account("codex","codex",["foreign-model"])];
 const job=await scheduler.add({...task(),model:"Argon-medium",effort:"medium",multiAgent:true});
 await until(()=>workers[0]?.started&&job.state==="running");
 const thread=job.threadId;
 expect((await workers[0].ctx.providerModels!("gemini")).map(model=>model.model)).toEqual(["Argon-medium"]);
 expect((await groups[0].tool("root","list_models",{provider:"gemini"}) as any[]).map(model=>model.model).sort()).toEqual(["Argon-medium","Hydrogen-high"]);
 const child:any=await groups[0].tool("root","spawn_agent",{requestId:"hydrogen-child",task:"Inspect independently",model:"Hydrogen-high",effort:"high"});
 await until(()=>workers.length===2&&workers[1].started);
 expect(job.subagentTeam!.agents[0]).toMatchObject({requestId:"hydrogen-child",resume:true,job:{model:"Hydrogen-high",effort:"high",accountId:"google-b"}});
 const saved=new Store(root);await saved.load();
 expect(saved.data.jobs.find(row=>row.id===job.id)!.subagentTeam!.agents[0].job.model).toBe("Hydrogen-high");
 expect(job.accountId).toBe("google-a");expect(job.threadId).toBe(thread);
 expect(workers[0].auth?.gemini?.access_token).toBe("google-a-access");
 expect(workers[1].auth?.gemini?.access_token).toBe("google-b-access");
 expect(job.subagentTeam!.agents[0].id).toBe(child.agentId);
});

it("allows different models on disjoint accounts without requiring a common team account",async()=>{
 const groups=useTeams();store.data.accounts=[account("google-a","gemini",["Argon-medium"]),account("google-b","gemini",["Hydrogen-high"])];
 const job=await scheduler.add({...task(),model:"Argon-medium",effort:"medium",multiAgent:true});
 await until(()=>workers[0]?.started&&job.state==="running");
 await groups[0].tool("root","spawn_agent",{requestId:"waiting-child",task:"Keep this task",model:"Hydrogen-high",effort:"high"});
 await until(()=>workers.length===2&&workers[1].started);
 expect(job.state).toBe("running");expect(workers).toHaveLength(2);expect(groups).toHaveLength(1);
 expect(job.accountId).toBe("google-a");
 expect(job.subagentTeam!.agents[0]).toMatchObject({resume:true,job:{model:"Hydrogen-high",accountId:"google-b"}});
 expect(store.data.accounts.every(account=>!account.modelDenials?.["Argon-medium"]&&!account.modelDenials?.["Hydrogen-high"])).toBe(true);
});

it("rechecks the child model quota independently without rejecting the available main model",async()=>{
 const groups=useTeams();let refreshed=false;
 inspectHook=a=>{if(a.id==="google-a"&&!refreshed){refreshed=true;a.quotas["gemini:gemini-flash"].reached=true;}};
 const job=await scheduler.add({...task(),multiAgent:true,subagentPolicy:{maxAgents:10,model:"gemini-flash"}});
 await until(()=>refreshed&&workers[0]?.started&&job.state==="running");
 expect(store.data.accounts[1].quotas["gemini:gemini-pro"].reached).toBe(false);
 expect(job.accountId).toBe("google-a");
 await groups[0].tool("root","spawn_agent",{task:"Check the other model"});
 await until(()=>workers.length===2&&workers[1].started);
 expect(workers[0].auth?.gemini?.access_token).toBe("google-a-access");
 expect(workers[1].auth?.gemini?.access_token).toBe("google-b-access");
});

it("keeps per-model 429 cooldown after quota refresh without blocking another model or provider",()=>{
 const a=account("a","gemini"),b=account("b","gemini"),now=Date.now(),job={...task(),bucket:"gemini:gemini-pro"} as Job;
 recordProviderOutcome(a,job,{kind:"quota"},now);
 a.quotas["gemini:gemini-pro"]=quota();
 expect(eligible(a,"gemini:gemini-pro",now)).toBe(false);
 expect(eligible(a,"gemini:gemini-flash",now)).toBe(true);
 expect(pickAccount([a,b],0,job.bucket,now,"smart",job.model)?.account.id).toBe("b");
 expect(eligible(a,"gemini:gemini-pro",now+60_001)).toBe(true);
 expect(eligible(a,"codex",now)).toBe(false);
});

it("protects cross-provider account leases until release and records only the child model's quota",async()=>{
 const child={...task(),id:randomUUID(),bucket:"codex",state:"preparing",rotations:0,createdAt:Date.now(),updatedAt:Date.now()} as Job;
 const runtime=await (scheduler as any).acquireChildRuntime(child);
 expect(child.accountId).toBe("google-a");expect(scheduler.accountInUse("google-a")).toBe(true);
 expect(runtime.auth.provider).toBe("gemini");expect(runtime.auth.gemini.refresh_token).toBeUndefined();
 await runtime.release({kind:"quota"});expect(scheduler.accountInUse("google-a")).toBe(false);
 const next=await (scheduler as any).acquireChildRuntime(child);expect(child.accountId).toBe("google-b");expect(child.rotations).toBe(1);
 await next.release({kind:"completed"});
});

it("holds the exhausted same-provider child until a follow-up and keeps the root on its preferred account",async()=>{
 const groups=useTeams();
 const job=await scheduler.add({...task(),multiAgent:true,subagentPolicy:{maxAgents:10,model:"gemini-flash"}});
 await until(()=>workers[0]?.started);
 await groups[0].tool("root","spawn_agent",{task:"Use flash independently"});
 await until(()=>workers[1]?.started);
 workers[1].settle({kind:"quota",model:"gemini-flash"});
 const child=job.subagentTeam!.agents[0];
 await until(()=>child.status==="errored");
 expect(child.resume).toBe(false);expect(workers).toHaveLength(2);
 await groups[0].tool("root","send_message",{agentId:child.id,text:"Continue after quota review"});
 await until(()=>workers[2]?.started);
 expect(store.data.accounts[1].quotas["gemini:gemini-pro"].reached).toBe(false);
 expect(eligible(store.data.accounts[1],"gemini:gemini-flash",Date.now(),"gemini-flash")).toBe(false);
 expect(workers[2].ctx.job.accountId).toBe("google-b");
 expect(job.accountId).toBe("google-a");expect(job.state).toBe("running");
});

it("deduplicates native Gemini creation across canonical bucket normalization and lost replies",async()=>{
 scheduler.runtimeReady=()=>false;const service=new NativeCreations(scheduler,randomUUID());
 const request={installationId:service.identity,requestId:randomUUID(),input:task()};
 const first=await service.submit(request);expect(first.state).toBe("accepted");
 expect(await service.submit(request)).toEqual(first);expect(store.data.jobs).toHaveLength(1);
 expect(store.data.jobs[0].bucket).toBe("gemini:gemini-pro");
});

it("rejects switching an existing platform and Codex-only fork while supporting Antigravity /goal creation",async()=>{
 scheduler.runtimeReady=()=>false;const job=await scheduler.add(task());job.state="completed";job.threadId="saved-gemini";
 await expect(scheduler.send({id:job.id,text:"change",provider:"codex",action:"send",attachments:[]})).rejects.toThrow("不能更换平台");
 await expect(scheduler.fork(job.id)).rejects.toThrow("Gemini CLI");
 const goalJob=await scheduler.createGoal({...task(),prompt:"Verify Antigravity /goal flow"},5000,false);
 expect(goalJob.provider).toBe("gemini");
 expect(goalJob.state).toBe("paused");
 expect(goalJob.goal?.status).toBe("paused");
 expect(goalJob.goal?.objective).toBe("Verify Antigravity /goal flow");
 expect(goalJob.goal?.tokenBudget).toBe(5000);
 expect(goalJob.goalStartRequested).toBeUndefined();
 expect(workers).toHaveLength(0);
 const updated=await scheduler.goal(goalJob.id,"thread/goal/set",{objective:"Updated Antigravity /goal objective"},"edit");
 expect(updated.goal?.objective).toBe("Updated Antigravity /goal objective");
 expect(updated.goal?.status).toBe("paused");
 const started=await scheduler.goal(goalJob.id,"thread/goal/set",{status:"active"},"start");
 expect(started.goal?.status).toBe("active");
 expect(goalJob.goalStartRequested).toBe(true);
 expect(goalJob.state).toBe("queued");
 await scheduler.goal(goalJob.id,"thread/goal/set",{status:"paused"});
 expect(goalJob.goal?.status).toBe("paused");
 expect(goalJob.state).toBe("paused");
 expect(goalJob.goalStartRequested).toBe(false);
});

it("normalizes provider buckets and isolates inherited credentials in Antigravity's environment",async()=>{
 vi.stubEnv("GOOGLE_API_KEY","foreign-api-key");vi.stubEnv("GOOGLE_APPLICATION_CREDENTIALS","foreign-adc.json");vi.stubEnv("GOOGLE_CLOUD_ACCESS_TOKEN","foreign-token");vi.stubEnv("GEMINI_API_KEY","foreign-gemini");vi.stubEnv("AGY_TOKEN","foreign-agy");vi.stubEnv("SSH_CLIENT","foreign-ssh");vi.stubEnv("USERPROFILE","foreign-home");
 try {const env=cockpitAntigravityEnvironment(root,root);expect(env.GOOGLE_API_KEY).toBeUndefined();expect(env.GOOGLE_APPLICATION_CREDENTIALS).toBeUndefined();expect(env.GOOGLE_CLOUD_ACCESS_TOKEN).toBeUndefined();expect(env.GEMINI_API_KEY).toBeUndefined();expect(env.AGY_TOKEN).toBeUndefined();expect(env.USERPROFILE).toBe(root);expect(env.HOME).toBe(root);expect(env.ANTIGRAVITY_GEMINI_DIR).toBe(path.join(root,".gemini"));expect(env.SSH_CLIENT).toBeUndefined();expect(env.NO_BROWSER).toBe("true");expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");}finally{vi.unstubAllEnvs();}
 expect(normalizeProviderJob(task()).bucket).toBe("gemini:gemini-pro");
 expect(()=>normalizeProviderJob({...task(),model:""})).toThrow("选择具体");
 expect(()=>normalizeProviderJob({...task(),mode:"desktop"})).toThrow("仅支持");
 expect(()=>workerAuthFor(account("bad","gemini"),{tokens:{access_token:"x"}} as any)).toThrow("凭据缺失");
 const resolved=await resolveAntigravityCli(process.execPath);expect(resolved.executable.toLowerCase()).toBe(process.execPath.toLowerCase());expect(resolved.prefix).toEqual([]);
});
