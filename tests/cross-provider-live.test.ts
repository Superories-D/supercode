import {afterEach, expect, it} from "vitest";
import {createServer, type Server} from "node:net";
import {promises as fs} from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFile} from "node:child_process";
import {pipeName} from "../src/main/ipc-server";

const roots:string[]=[];
const servers:Server[]=[];
afterEach(async()=>{
  for(const server of servers.splice(0))await new Promise<void>(resolve=>server.close(()=>resolve()));
  for(const root of roots.splice(0))await fs.rm(root,{recursive:true,force:true});
});

async function broker(admissionLost=false){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"relay-cross-live-"));roots.push(root);
  await fs.writeFile(path.join(root,"ipc-token"),"qa-local-control");
  const calls:{command:string;args:any}[]=[],jobs:any[]=[];
  const snapshot=()=>({accounts:[
    {provider:"codex",enabled:true,status:"ready"},
    {provider:"gemini",enabled:true,status:"ready",gemini:{models:[{model:"gemini-4-argon-medium",availability:"available",defaultReasoningEffort:"medium",supportedReasoningEfforts:[{reasoningEffort:"medium"}]}]}},
  ],jobs});
  const server=createServer(socket=>{
    socket.setEncoding("utf8");let buffer="";
    socket.on("error",()=>{});
    socket.on("data",chunk=>{
      buffer+=chunk;const end=buffer.indexOf("\n");if(end<0)return;
      const input=JSON.parse(buffer.slice(0,end));buffer="";
      expect(input.token).toBe("qa-local-control");
      calls.push({command:input.command,args:input.args});
      if(input.command==="job.add"&&admissionLost){
        jobs.push({...input.args,id:"owned-qa-job",state:"queued"});
        jobs.push({id:"unrelated-job",title:"Another conversation",cwd:input.args.cwd,state:"running"});
        socket.destroy();return;
      }
      socket.end(JSON.stringify({id:input.id,result:input.command==="snapshot"?snapshot():{ok:true}})+"\n");
    });
  });
  servers.push(server);
  await new Promise<void>(resolve=>server.listen(pipeName(root),resolve));
  const run=(...args:string[])=>new Promise<{code:number;stdout:string;stderr:string}>(resolve=>{
    execFile(process.execPath,[path.resolve("scripts/qa/cross-provider-live.cjs"),"--data-dir",root,...args],{windowsHide:true,timeout:15000},(error,stdout,stderr)=>{
      resolve({code:error?(typeof error.code==="number"?error.code:1):0,stdout,stderr});
    });
  });
  return {calls,run};
}

it("reads only model metadata unless live inference is explicitly requested",async()=>{
  const fixture=await broker();
  const result=await fixture.run("--model","gemini-4-argon-medium");
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({realInference:false,codexModel:"gpt-6-luna",readyGoogleAccounts:1});
  expect(fixture.calls.map(call=>call.command)).toEqual(["snapshot"]);
});

it("rejects an unadvertised Google thinking level before creating any task",async()=>{
  const fixture=await broker();
  const result=await fixture.run("--model","gemini-4-argon-medium","--effort","xhigh","--live");
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("did not advertise this effort");
  expect(fixture.calls.map(call=>call.command)).toEqual(["snapshot"]);
});

it("never replays uncertain admission and only cancels its own fixture task",async()=>{
  const fixture=await broker(true);
  const result=await fixture.run("--model","gemini-4-argon-medium","--live");
  expect(result.code).toBe(1);
  const admissions=fixture.calls.filter(call=>call.command==="job.add");
  expect(admissions).toHaveLength(1);
  expect(admissions[0].args).toMatchObject({provider:"codex",model:"gpt-6-luna",sandbox:"readOnly",approvalPolicy:"never",subagentPolicy:{maxAgents:1,provider:"gemini",model:"gemini-4-argon-medium",effort:"medium"}});
  expect(fixture.calls.filter(call=>call.command==="job.control")).toEqual([{command:"job.control",args:{id:"owned-qa-job",action:"cancel"}}]);
  expect(result.stderr).toContain("command was not replayed");
});
