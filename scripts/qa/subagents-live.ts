import {promises as fs} from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {parseAuth} from "../../src/core/accounts";
import {Rpc} from "../../src/core/rpc";
import {CliWorker} from "../../src/core/cli-worker";
import {SubagentWorker} from "../../src/core/subagent-worker";
import {redact} from "../../src/core/redact";
import type {Job} from "../../src/shared/types";

async function main(){
  const root=await fs.mkdtemp(path.resolve("qa-output/subagents/live-")),home=path.join(root,"cli"),workspace=path.join(root,"fixture");
  await fs.mkdir(home);await fs.mkdir(workspace);
  const fixture={"README.md":"# Mean contract\nmean([]) must return 0. mean([2,4]) must return 3. Negative numbers are supported.\n","mean.ts":"export function mean(values: number[]) {\n  return values.reduce((sum, value) => sum + value, 0) / values.length;\n}\n"};
  for(const [file,text] of Object.entries(fixture))await fs.writeFile(path.join(workspace,file),text);
  let group:SubagentWorker|undefined,probe:Rpc|undefined,timer:NodeJS.Timeout|undefined;
  const calls:{actor:string;tool:string;ok:boolean;code?:string}[]=[],homes=new Set<string>(),reports:string[]=[],models=new Set<string>();
  const diagnostics:string[]=[];
  const report:any={status:"running",realInference:true,credentialsCopied:false,workspaceReadOnly:true,root,checks:[]};
  try{
    const parsed=parseAuth(await fs.readFile(process.env.RELAY_SUBAGENT_AUTH||path.join(os.homedir(),".codex","auth.json"),"utf8"));
    const auth={accessToken:parsed.auth.tokens.access_token,chatgptAccountId:parsed.identity,chatgptPlanType:parsed.plan};
    const cli=process.env.RELAY_SUBAGENT_CLI||"codex";
    probe=await Rpc.open(cli,home);homes.add(home);
    await probe.call("account/login/start",{type:"chatgptAuthTokens",...auth});
    const catalog=await probe.call("model/list",{limit:100}),entry=catalog.data.find((item:any)=>item.isDefault)||catalog.data[0];
    assert(entry,"No CLI model available for the live test");
    const effort=entry.supportedReasoningEfforts?.some((item:any)=>item.reasoningEffort==="low")?"low":entry.defaultReasoningEffort||"";
    await probe.close();probe=undefined;
    const prompt=`Run a small read-only acceptance test of Relay subagents in this fixture project. You are explicitly authorized to delegate.
Use list_models to inspect available choices. Create exactly two children using relay_subagents: one reads mean.ts for implementation edge cases; one reads README.md for expected behavior. Give each a self-contained read-only task and ask for a progress report with relay_subagents.report before its final answer. Choose supported models/efforts yourself, or inherit; do not ask the user to configure anything.
Copy agentId only from tool outputs. Wait for BOTH initial final reports with wait_agents using its lastMessageId cursor; inspect the full reports with read_messages. Progress is not completion: for this completed-thread reuse test, wait until both agents have status completed and allFinished is true before the next step. THEN send the implementation reviewer a follow-up with send_message to check negative inputs and the empty array against the README contract. Reuse the same completed child's thread, not a replacement. Wait for its additional final report. Do not solve the delegated file-reading tasks yourself.
When results are collected, terminate both children to release their slots. Your final answer must state the concrete defect, expected empty-input result, whether negative inputs work and that the two reviewers were used. Do not edit files, run external requests or delegate more than two agents.`;
    const job:Job={id:randomUUID(),title:"Live subagent usability acceptance",prompt,pendingMessage:prompt,cwd:workspace,mode:"cli",model:entry.model,effort,bucket:"codex",state:"running",multiAgent:true,subagentPolicy:{maxAgents:2},approvalPolicy:"never",sandbox:"readOnly",accountId:"live-acceptance-account",rotations:0,createdAt:Date.now(),updatedAt:Date.now()};
    group=new SubagentWorker({job,home,cli,resumePrompt:"Continue the unfinished acceptance task",shouldStart:()=>true,
      persist:async()=>{},checkpoint:async(threadId,turnId,submitted=true)=>{job.threadId=threadId;if(turnId){job.turnId=turnId;if(submitted)job.pendingMessage=undefined;}},
      refresh:async()=>{throw Error("Live acceptance does not refresh or overwrite the existing login; use a current CLI login.");},
    },context=>{
      homes.add(context.home);if(context.job.model)models.add(context.job.model);
      const worker=new CliWorker(context);
      worker.on("log",text=>{if(diagnostics.length<100)diagnostics.push(redact(String(text)));});
      worker.on("chat",(method,params)=>{if(context.home===home&&method==="item/completed"&&params.item?.type==="agentMessage"&&params.item.phase!=="commentary")reports.push(params.item.text);});
      return worker;
    });
    const original=group.tool.bind(group),followups:{agentId:string;threadId?:string;completed:boolean}[]=[];
    group.tool=async(actor,name,args)=>{
      const event={actor:actor==="root"?"root":"child",tool:name,ok:false,code:undefined as string|undefined};calls.push(event);
      if(actor==="root"&&name==="send_message"){
        const input=args as {agentId?:string},agent=job.subagentTeam?.agents.find(agent=>agent.id===input.agentId);
        if(agent)followups.push({agentId:agent.id,threadId:agent.job.threadId,completed:agent.status==="completed"});
      }
      try{const result=await original(actor,name,args);event.ok=true;return result;}
      catch(error){event.code=(error as any).code||"FAILED";throw error;}
    };
    await group.start(auth);
    const outcome=await Promise.race([group.done,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("Live acceptance exceeded five minutes")),300000);})]);
    clearTimeout(timer);assert.equal(outcome.kind,"completed",redact(String(outcome.error||outcome.kind)));
    await group.close();
    Object.assign(report,{models:[...models],calls,children:job.subagentTeam?.agents.map(agent=>({agentId:agent.id,name:agent.name,model:agent.job.model,effort:agent.job.effort,status:agent.status,threadId:agent.job.threadId})),followups,resultReports:job.subagentTeam?.messages.filter(message=>message.kind==="result").length,finalAnswer:reports.at(-1)});
    assert.equal(job.subagentTeam?.agents.length,2,"The main must delegate to two real children");
    for(const name of ["list_models","spawn_agent","send_message","wait_agents","read_messages","terminate_agent"])assert(calls.some(call=>call.actor==="root"&&call.tool===name&&call.ok),`The model did not successfully use ${name}`);
    assert(calls.some(call=>call.actor==="child"&&call.tool==="report"&&call.ok));
    assert(job.subagentTeam.agents.every(agent=>agent.status==="shutdown"));
    assert.equal(new Set(job.subagentTeam.agents.map(agent=>agent.job.threadId)).size,2);
    assert(job.subagentTeam.messages.filter(message=>message.kind==="result").length>=3,"Both first reports and a same-thread follow-up are required");
    assert(followups.some(followup=>followup.completed&&job.subagentTeam?.agents.some(agent=>agent.id===followup.agentId&&agent.job.threadId===followup.threadId)),"The model must reuse a completed child on its original thread");
    assert(/NaN/.test(job.subagentTeam.messages.map(message=>message.text).join("\n")),"A child must find the fixture's actual empty-input defect");
    for(const [file,text] of Object.entries(fixture))assert.equal(await fs.readFile(path.join(workspace,file),"utf8"),text);
    for(const owned of homes)await Rpc.assertHomeIdle(owned);
    report.checks=["real model discovers and calls Relay tools","two independent children","model/effort selection","progress and result reports","same-agent follow-up","cursor-based wait and durable read","both slots released","read-only fixture unchanged","all owned CLI homes idle"];
    report.status="passed";
  }catch(error){Object.assign(report,{status:"failed",failure:redact(error),calls,diagnostics});process.exitCode=1;}
  finally{
    clearTimeout(timer);await group?.stop().catch(()=>{});await group?.close().catch(()=>{});await probe?.close().catch(()=>{});
    await fs.writeFile(path.resolve("qa-output/subagents/live-report.json"),JSON.stringify(report,null,2));
    console.log(JSON.stringify({status:report.status,realInference:true,checks:report.checks,models:report.models,calls:report.calls,failure:report.failure}));
  }
}
main().catch(error=>{console.error(redact(error));process.exitCode=1;});
