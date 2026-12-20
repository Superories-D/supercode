import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createServer} from 'node:http';
import {GeminiRpc} from '../../src/core/gemini-rpc';
import {probeAntigravityCli} from '../../src/core/antigravity-setup';
import {prepareAntigravityProfile,clearAntigravityCredentials,antigravityTokenFile} from '../../src/core/antigravity-profile';
import type {Job} from '../../src/shared/types';
import {GeminiWorker} from '../../src/core/gemini-worker';

async function main(){
 const root=path.resolve('qa-output/antigravity-native');await fs.mkdir(root,{recursive:true});
 const cli=path.resolve(process.env.RELAY_QA_ANTIGRAVITY_CLI||'qa-output/gemini-research/agy-current.exe');
 const version=await probeAntigravityCli(cli),home=await fs.mkdtemp(path.join(root,'home-'));
 const cwd=path.join(home,'workspace');await fs.mkdir(cwd);
 if(process.platform==='win32'){
  const resources=path.join(root,'resources');await fs.mkdir(path.join(resources,'windows'),{recursive:true});
  await fs.copyFile(path.resolve('dist/native/RelayJobHost.exe'),path.join(resources,'windows/RelayJobHost.exe'));
  (process as NodeJS.Process&{resourcesPath?:string}).resourcesPath=resources;
 }
 const calls:string[]=[];
 const mcp=createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;
  const input=JSON.parse(body||'{}');calls.push(input.method||req.method||'');
  if(input.id===undefined){res.writeHead(202).end();return;}
  const result=input.method==='initialize'?{protocolVersion:'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'relay-native-qa',version:'1'}}:
   input.method==='tools/list'?{tools:[{name:'report',description:'Report to the parent Relay agent',inputSchema:{type:'object',properties:{text:{type:'string'}},required:['text']}}]}:{};
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:input.id,result}));
 });
 await new Promise<void>(resolve=>mcp.listen(0,'127.0.0.1',resolve));
 const address=mcp.address();assert.ok(address&&typeof address==='object');
 const mcpServers=[{type:'http',name:'relay_subagents',url:`http://127.0.0.1:${address.port}/mcp`,headers:[]}];
 const job={cwd,sandbox:'readOnly',approvalPolicy:'never',planMode:true} as Job;
 const credentials={runtime:'antigravity' as const,access_token:'relay-native-qa-invalid-access-token',refresh_token:'must-never-reach-child',expiry_date:Date.now()+3600000};
 const relay={url:mcpServers[0].url};
 const args=await prepareAntigravityProfile(home,credentials,job,relay);
 const file=JSON.parse(await fs.readFile(antigravityTokenFile(home),'utf8'));assert.equal(file.token.refresh_token,undefined);
 const report:any={version:version.version,home,inference:false,googleLogin:false,catalogIsEntitlement:false};
 let rpc:GeminiRpc|undefined;
 try{
  rpc=await GeminiRpc.open(cli,home,args);
  rpc.on('request',message=>rpc!.reject(message.id,'No user actions are approved in this native metadata check'));
  const initialized=await rpc.call('initialize',{protocolVersion:1,clientInfo:{name:'codex-relay-qa',version:'1'},clientCapabilities:{terminal:false}},30000);
  assert.equal(initialized.agentInfo.name,'Antigravity ACP Server');report.initialize=true;report.acpVersion=initialized.agentInfo.version;
  const session=await rpc.call('session/new',{cwd,mcpServers},30000);report.sessionId=session.sessionId;
  report.session=session;
  const models=(session.models?.availableModels??[]).map((entry:any)=>entry.modelId);report.models=models;
  // Invalid credentials can deliberately suppress the account's model picker.
  // Its absence is an auth failure, never a reason to assume model entitlement.
  report.accountCatalogUnavailable=models.length===0;
  const plan=session.modes.availableModes.find((mode:any)=>mode.id==='plan');assert.ok(plan);
  const configMode=await rpc.call('session/set_config_option',{sessionId:session.sessionId,configId:'mode',value:'plan'});
  assert.equal(configMode.configOptions.find((option:any)=>option.id==='mode')?.currentValue,'plan');report.configOptionMode=true;
  await rpc.call('session/set_mode',{sessionId:session.sessionId,modeId:'plan'});report.planMode=true;
  if(models.length){
   const model=models.find((id:string)=>id==='gemini-4-argon-high')||models[0];
   const selected=await rpc.call('session/set_model',{sessionId:session.sessionId,modelId:model});
   if(selected?.models?.currentModelId)assert.equal(selected.models.currentModelId,model);
   report.modelSelection=model;
  }
  // /usage is a built-in command: it checks metadata without model inference.
  await rpc.call('session/prompt',{sessionId:session.sessionId,prompt:[{type:'text',text:'/usage'}]},30000);
  await rpc.close();rpc=undefined;await GeminiRpc.assertHomeIdle(home);
  await clearAntigravityCredentials(home);await assert.rejects(fs.stat(antigravityTokenFile(home)));
  await prepareAntigravityProfile(home,{...credentials,access_token:'relay-native-qa-second-account-token'},job,relay);
  rpc=await GeminiRpc.open(cli,home,args);
  await rpc.call('initialize',{protocolVersion:1,clientInfo:{name:'codex-relay-qa',version:'1'},clientCapabilities:{terminal:false}},30000);
  const loaded=await rpc.call('session/load',{sessionId:session.sessionId,cwd,mcpServers},30000);
  if(loaded?.sessionId)assert.equal(loaded.sessionId,session.sessionId);report.sameThreadReload=true;
 }finally{
  await rpc?.close();await GeminiRpc.assertHomeIdle(home);await clearAntigravityCredentials(home);
  const logDir=path.join(home,'.gemini','antigravity-cli','log');
  const names=await fs.readdir(logDir).catch(()=>[]);
  const logs=(await Promise.all(names.map(name=>fs.readFile(path.join(logDir,name),'utf8')))).join('\n');
  report.fileStorage=/Using file-based token storage because SSH session detected/.test(logs);
  report.noAgentFallback=!/Agent .*not found, falling back/.test(logs);
  report.invalidCredentialsRejected=/UNAUTHENTICATED|code 401/.test(logs);
  report.mcpRequests=calls;report.processClosed=true;
  await new Promise<void>(resolve=>mcp.close(()=>resolve()));
  await fs.writeFile(path.join(root,'report.json'),JSON.stringify(report,null,2));
 }
 assert.equal(report.fileStorage,true,'Managed account must use the private file store');
 assert.equal(report.invalidCredentialsRejected,true,'Invalid selected account credentials must be rejected');
 assert.equal(report.noAgentFallback,true,'No ineffective custom-agent selection is allowed');
 assert.ok(calls.includes('tools/list'),'Native CLI must discover the Relay MCP tools');
 const workerHome=await fs.mkdtemp(path.join(root,'worker-'));
 const workerJob={...job,id:'native-invalid-account',provider:'gemini',model:'gemini-4-argon-high',effort:'high',prompt:'Validate local metadata only',pendingMessage:'Validate local metadata only'} as Job;
 const worker=new GeminiWorker({job:workerJob,home:workerHome,cli,shouldStart:()=>true,checkpoint:async()=>{},refresh:async()=>{throw Error('No login in native QA');},providerModels:async()=>[{id:workerJob.model,model:workerJob.model}]} as any);
 let submitted=false;worker.on('chat',method=>{if(method==='turn/started')submitted=true;});
 try{
  await assert.rejects(worker.start({provider:'gemini',gemini:credentials,accessToken:credentials.access_token,chatgptAccountId:'qa-invalid-google',chatgptPlanType:''}));
  const outcome=await worker.done;assert.equal(outcome.kind,'recoverable');assert.equal(submitted,false);
  assert.equal(workerJob.pendingMessage,'Validate local metadata only');
  report.invalidWorkerAccount={outcome:outcome.kind,submitted,pendingInputRetained:true};
 }finally{await worker.close();await GeminiRpc.assertHomeIdle(workerHome);await assert.rejects(fs.stat(antigravityTokenFile(workerHome)));}
 await fs.writeFile(path.join(root,'report.json'),JSON.stringify(report,null,2));
 console.log(JSON.stringify(report,null,2));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
