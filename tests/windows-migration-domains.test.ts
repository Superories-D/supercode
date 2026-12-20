import { beforeEach,afterEach,expect,it,vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { windowsMigrationSources } from "../src/main/windows-migration-sources";
import { WindowsMigration } from "../src/main/windows-migration";
import { packageZipDirectory } from "./windows-package-zip-fixture";
import { sha256 } from "../src/main/vault-bundle";
import { WindowsMigrationDomainWriter,type WindowsMigrationDomainWriterOptions } from "../src/main/windows-migration-domains";
import { WindowsWorkbench } from "../src/main/windows-workbench";
import { WindowsContext } from "../src/main/windows-context";
import { workbenchFingerprint,validateWorkbenchState } from "../src/main/windows-workbench-store";
import { portableMigrationSnapshot,buildMigrationRestorePlan } from "../src/main/windows-migration-model";
import { contextPrompt } from "../src/shared/windows-context";
import { type MigrationRestorePlan } from "../src/shared/windows-migration";
import { atomicWrite } from "../src/core/store";
import { workbenchScheduler,projectContent,itemContent } from "./windows-workbench-fixture";

interface Domain {fixture:Awaited<ReturnType<typeof workbenchScheduler>>;board:WindowsWorkbench;context:WindowsContext;directory:string}
let root:string,sourceCwd:string,targetCwd:string,plan:MigrationRestorePlan,writer:WindowsMigrationDomainWriter,target:Domain;
const domains:Domain[]=[],writers:WindowsMigrationDomainWriter[]=[];
async function createDomain(directory:string,extra:{contextWrite?:typeof atomicWrite;workbenchWrite?:typeof atomicWrite}={}):Promise<Domain>{
 const fixture=await workbenchScheduler(directory);let context!:WindowsContext;
 const board=new WindowsWorkbench({root:directory,platform:"win32",scheduler:fixture.scheduler,write:extra.workbenchWrite,resolveContext:async ids=>contextPrompt(await Promise.all(ids.map(id=>context.get(id))))});await board.load();
 context=new WindowsContext({root:directory,project:id=>board.store.read().projects.find(project=>project.id===id),write:extra.contextWrite});await context.load();
 const result={fixture,board,context,directory};domains.push(result);return result;
}
function makeWriter(domain=target,extra:Partial<WindowsMigrationDomainWriterOptions>={}){const writer=new WindowsMigrationDomainWriter({root:domain.directory,workbench:domain.board.store,context:domain.context,testAdapter:{},...extra});writers.push(writer);return writer;}
async function request(value=writer){const inspected=await value.inspect(plan);expect(inspected.conflicts).toEqual([]);return {plan,fingerprint:workbenchFingerprint(plan),expectedRevision:inspected.revision};}
beforeEach(async()=>{
 root=await fs.mkdtemp(path.join(os.tmpdir(),"relay-migration-domains-"));sourceCwd=path.join(root,"source-work");targetCwd=path.join(root,"target-work");await fs.mkdir(sourceCwd);await fs.mkdir(targetCwd);
 const source=await createDomain(path.join(root,"source")),project=await source.board.projectCreate({requestId:randomUUID(),expectedRevision:0,project:projectContent(sourceCwd)});
 await fs.writeFile(path.join(sourceCwd,"spec.txt"),"Selected project facts");
 const note=(await source.context.saveNote({revision:0,note:{projectId:project.id,kind:"decision",title:"Review before acceptance",body:"The user explicitly accepts the result",tags:[],sources:[]}})).note;
 const preview=await source.context.preview({projectId:project.id,title:"Selected project evidence",paths:["spec.txt"],noteIds:[note.id]}),pack=(await source.context.capture({revision:1,previewId:preview.id})).pack;
 const content=itemContent(project.id,2);content.contextPackIds=[pack.id];content.steps[1].dependsOn=[content.steps[0].id];const item=await source.board.create({requestId:randomUUID(),expectedRevision:source.board.store.read().revision,item:content});
 let view=await source.board.prepareRun({requestId:randomUUID(),expectedRevision:item.revision,id:item.id});for(const link of view.item.runs[0].jobs){const job=source.fixture.store.data.jobs.find(job=>job.id===link.jobId)!;job.state="completed";delete job.stopIntent;}
 view=await source.board.item(item.id);await source.board.review({requestId:randomUUID(),expectedRevision:view.item.revision,id:item.id,runId:view.item.runs[0].id,outcome:"accept",note:"Reviewed actual result",criteria:content.criteria.map(row=>({criterionId:row.id,outcome:"accepted"})),evidenceFingerprint:view.runs[0].evidenceFingerprint});
 const sources=windowsMigrationSources({workbench:async()=>source.board.store.read(),context:()=>source.context.list(),deliveries:async()=>({revision:0,entries:[],exports:[]}),milestones:async()=>({revision:0,plans:[],packages:{revision:0,entries:[],exports:[]}}),delivery:async()=>{throw Error("No source delivery in this fixture");},milestone:async()=>{throw Error("No source milestone in this fixture");}});
 const payload=portableMigrationSnapshot(await sources.snapshot(project.id),Date.now());
 plan=buildMigrationRestorePlan({payload:{...payload,sealed:[]},packageId:randomUUID(),manifestSha256:"a".repeat(64),targetCwd,targetName:"New restored project",requestId:randomUUID(),createdAt:Date.now()});
 target=await createDomain(path.join(root,"target"));writer=makeWriter();
});
afterEach(async()=>{for(const writer of writers.splice(0))await writer.shutdown();for(const domain of domains.splice(0))await domain.fixture.close();await fs.rm(root,{recursive:true,force:true});});
it("commits real Workbench and Context stores with new draft identities and zero target tasks",async()=>{
 const value=await request(),receipt=await writer.apply(value);expect(receipt.state).toBe("ready");expect(receipt.projectId).toBe(plan.project.id);expect(target.fixture.store.data.jobs).toEqual([]);expect(target.fixture.workers).toEqual([]);
 const state=target.board.store.read();expect(state.projects[0].migration?.phase).toBe("published");expect(state.projects[0].archivedAt).toBeUndefined();expect(state.items[0].runs).toEqual([]);expect(state.items[0].reviews).toEqual([]);expect(state.items[0].steps[1].dependsOn).toEqual([state.items[0].steps[0].id]);
 const context=await target.context.list();expect(context.notes.map(row=>row.id)).toEqual(plan.notes.map(row=>row.id));expect(context.packs.map(row=>row.id)).toEqual(plan.packs.map(row=>row.id));expect(context.migrationReceipts).toHaveLength(1);expect(state.versions).toEqual(plan.versions);
 const restarted=await createDomain(target.directory),other=makeWriter(restarted);expect((await other.status(plan.requestId))?.state).toBe("ready");expect(await other.apply(value)).toEqual(receipt);expect(restarted.board.store.read().items).toHaveLength(plan.items.length);expect((await restarted.context.list()).notes).toHaveLength(plan.notes.length);
});
it("keeps a reserved project hidden from execution and normal editing until context is durable",async()=>{
 let stop=true;writer=makeWriter(target,{testAdapter:{afterStep:async step=>{if(step==="reserved"&&stop)throw Error("stopped after reservation");}}});const value=await request();await expect(writer.apply(value)).rejects.toThrow("stopped after reservation");const project=target.board.store.read().projects[0];expect(project.archivedAt).toBeDefined();expect(project.migration?.phase).toBe("reserved");expect(target.board.store.read().items).toHaveLength(0);
 await expect(target.board.projectPatch({requestId:randomUUID(),expectedRevision:project.revision,id:project.id,patch:{},archived:false})).rejects.toThrow("迁移尚未发布");await expect(target.board.projectRelocate({requestId:randomUUID(),expectedRevision:project.revision,id:project.id,cwd:sourceCwd})).rejects.toThrow("迁移尚未发布");
 await expect(target.board.prepareRun({requestId:randomUUID(),expectedRevision:1,id:plan.items[0].id})).rejects.toThrow("目标不存在");await expect(target.context.saveNote({revision:0,note:{projectId:project.id,title:"Premature mutation",kind:"note",body:"Should be blocked",tags:[],sources:[]}})).rejects.toThrow("迁移尚未发布");
 stop=false;expect((await writer.apply(value)).state).toBe("ready");expect(target.fixture.workers).toHaveLength(0);
});
it("resumes after context commit on a fresh process without duplicate notes or original runs",async()=>{
 writer=makeWriter(target,{testAdapter:{afterStep:async step=>{if(step==="context")throw Error("crash before publication");}}});const value=await request();await expect(writer.apply(value)).rejects.toThrow("crash before publication");expect((await target.context.list()).notes).toHaveLength(plan.notes.length);expect(target.board.store.read().items).toHaveLength(0);
 const pending=target.board.store.read().projects[0];await expect(target.context.archive({revision:(await target.context.list()).revision,id:plan.notes[0].id,kind:"note",archived:true})).rejects.toThrow("迁移尚未发布");expect(pending.migration?.phase).toBe("reserved");
 const restarted=await createDomain(target.directory),other=makeWriter(restarted);expect((await other.status(plan.requestId))?.state).toBe("blocked");expect((await other.apply(value)).state).toBe("ready");expect((await restarted.context.list()).notes).toHaveLength(plan.notes.length);expect(restarted.board.store.read().items[0].runs).toEqual([]);
});
it("reconciles an acknowledgement lost after project publication from actual durable receipts",async()=>{
 writer=makeWriter(target,{testAdapter:{afterStep:async step=>{if(step==="published")throw Error("lost response");}}});const value=await request();expect((await writer.apply(value)).state).toBe("ready");expect((await writer.status(plan.requestId))?.state).toBe("ready");expect(target.board.store.read().items).toHaveLength(plan.items.length);
});
it("reconciles Context rename acknowledgement loss without duplicate project content",async()=>{
 let lose=true;target=await createDomain(path.join(root,"ack-target"),{contextWrite:async(file,text)=>{await atomicWrite(file,text);if(file.endsWith("windows-context.json")&&lose){lose=false;throw Error("context rename reply lost");}}});writer=makeWriter();const value=await request();expect((await writer.apply(value)).state).toBe("ready");expect((await target.context.list()).migrationReceipts).toHaveLength(1);
});
it("keeps a real context write failure resumable while publishing no imported goal",async()=>{
 let fail=true;target=await createDomain(path.join(root,"blocked-target"),{contextWrite:async(file,text)=>{if(file.endsWith("windows-context.json")&&fail)throw Error("Context disk unavailable");return atomicWrite(file,text);}});writer=makeWriter();const value=await request();await expect(writer.apply(value)).rejects.toThrow("Context disk unavailable");expect(target.board.store.read().projects[0].migration?.phase).toBe("reserved");expect(target.board.store.read().items).toHaveLength(0);expect((await target.context.list()).notes).toHaveLength(0);fail=false;expect((await writer.apply(value)).state).toBe("ready");
});
it("refuses changed initial revisions, directory collisions and altered request identity",async()=>{
 const value=await request();await target.board.projectCreate({requestId:randomUUID(),expectedRevision:0,project:projectContent(sourceCwd)});await expect(writer.apply(value)).rejects.toThrow("预览后发生变化");expect(target.board.store.read().projects).toHaveLength(1);
 const current=await request();expect((await writer.apply(current)).state).toBe("ready");await expect(writer.apply({...current,plan:{...plan,targetName:"Other",project:{...plan.project,name:"Other"}},fingerprint:workbenchFingerprint({...plan,targetName:"Other",project:{...plan.project,name:"Other"}})})).rejects.toThrow("请求身份已用于其他事务");
 const second={...plan,requestId:randomUUID(),project:{...plan.project,id:randomUUID()}};expect((await writer.inspect(plan)).conflicts.some(row=>row.code==="workbench")).toBe(true);expect(second.requestId).not.toBe(plan.requestId);
});
it("allows safe continuation across unrelated Context additions without overwriting them",async()=>{
 let halt=true;writer=makeWriter(target,{testAdapter:{afterStep:async step=>{if(step==="reserved"&&halt)throw Error("pause");}}});const value=await request();await expect(writer.apply(value)).rejects.toThrow("pause");const otherProject=await target.board.projectCreate({requestId:randomUUID(),expectedRevision:target.board.store.read().revision,project:projectContent(sourceCwd)});const note=(await target.context.saveNote({revision:0,note:{projectId:otherProject.id,title:"Unrelated note",kind:"note",body:"Must be retained",tags:[],sources:[]}})).note;
 halt=false;expect((await writer.apply(value)).state).toBe("ready");expect((await target.context.list()).notes.some(row=>row.id===note.id&&row.body==="Must be retained")).toBe(true);
});
it("requires live Context receipt verification inside the final Workbench publication queue",async()=>{
 const input={requestId:randomUUID(),expectedRevision:target.board.store.read().revision,plan,fingerprint:workbenchFingerprint(plan)};await target.board.store.reserveMigration(input);
 await expect(target.board.store.publishMigration({requestId:randomUUID(),plan,fingerprint:input.fingerprint},async()=>{throw Error("No verified Context receipt");})).rejects.toThrow("No verified Context receipt");expect(target.board.store.read().items).toHaveLength(0);expect(target.board.store.read().projects[0].migration?.phase).toBe("reserved");
});
it("preserves a corrupt transaction journal and refuses a new cross-domain mutation",async()=>{
 await fs.mkdir(path.join(target.directory,"windows-migration-transactions"),{recursive:true});const file=path.join(target.directory,"windows-migration-transactions","index.json");await fs.writeFile(file,"broken-original");writer=makeWriter();await expect(writer.inspect(plan)).rejects.toThrow("原记录已保留");expect(await fs.readFile(file,"utf8")).toBe("broken-original");expect(target.board.store.read().projects).toHaveLength(0);
});
it.skipIf(process.platform==="win32")("does not enable the production domain writer on Linux",async()=>{const native=new WindowsMigrationDomainWriter({root:target.directory,workbench:target.board.store,context:target.context});await expect(native.load()).rejects.toThrow("仅支持 Windows");});

it("honors initial CAS even when another domain changes after journal admission",async()=>{
 let interleave=true;writer=makeWriter(target,{write:async(file,text)=>{await atomicWrite(file,text);if(file.endsWith(path.join("windows-migration-transactions","index.json"))&&interleave){interleave=false;await target.board.projectCreate({requestId:randomUUID(),expectedRevision:target.board.store.read().revision,project:projectContent(sourceCwd)});}}});
 const value=await request();await expect(writer.apply(value)).rejects.toThrow("预览后发生变化");expect(target.board.store.read().projects).toHaveLength(1);expect(target.board.store.read().projects[0].migration).toBeUndefined();expect((await target.context.list()).notes).toHaveLength(0);
 expect((await writer.apply(value)).state).toBe("ready");expect(target.board.store.read().projects).toHaveLength(2);
});
it("reserves capacity while pending so unrelated writes cannot consume the promised goal slot",async()=>{
 await target.board.store.reserveMigration({requestId:randomUUID(),expectedRevision:0,plan,fingerprint:workbenchFingerprint(plan)});const state=target.board.store.read();const other={...plan.project,id:randomUUID(),cwd:sourceCwd};state.projects.push(other);
 state.items=Array.from({length:199},()=>({...structuredClone(plan.items[0]),id:randomUUID(),projectId:other.id}));expect(()=>validateWorkbenchState(state)).not.toThrow();state.items.push({...structuredClone(plan.items[0]),id:randomUUID(),projectId:other.id});expect(()=>validateWorkbenchState(state)).toThrow("预留容量");
});
it("does not replay imported content over edits made after successful publication",async()=>{
 const value=await request();await writer.apply(value);const context=await target.context.list(),note=context.notes[0];const {id:identity,revision,createdAt,updatedAt,archivedAt,...content}=note;
 await target.context.saveNote({revision:context.revision,id:identity,note:{...content,body:"User edited this after migration"}});
 const project=target.board.store.read().projects[0];await target.board.projectPatch({requestId:randomUUID(),expectedRevision:project.revision,id:project.id,patch:{name:"User renamed after migration"}});
 expect((await writer.apply(value)).state).toBe("ready");expect((await target.context.list()).notes[0].body).toBe("User edited this after migration");expect(target.board.store.read().projects[0].name).toBe("User renamed after migration");
});

function realSourceBridge(extra: Partial<Parameters<typeof windowsMigrationSources>[0]> = {}) {
 const source=domains[0];return windowsMigrationSources({workbench:async()=>source.board.store.read(),context:()=>source.context.list(),deliveries:async()=>({revision:0,entries:[],exports:[]}),milestones:async()=>({revision:0,plans:[],packages:{revision:0,entries:[],exports:[]}}),delivery:async()=>{throw Error("No delivery source");},milestone:async()=>{throw Error("No milestone source");},...extra});
}
it("composes the production source collector, actual ZIP service and real target domain writer",async()=>{
 const source=domains[0],project=source.board.store.read().projects[0],bridge=realSourceBridge(),migration=new WindowsMigration({root:target.directory,scripts:"unused",domains:{...bridge,inspect:plan=>writer.inspect(plan),apply:input=>writer.apply(input),status:id=>writer.status(id)},testAdapter:{archive:async input=>{const bytes=await packageZipDirectory(input.directory,input.files),result={path:input.destination,bytes:bytes.length,sha256:sha256(bytes),files:input.files.length};await input.validated?.(result);await fs.writeFile(input.destination,bytes,{flag:"wx"});return result;}}});
 try {const preview=await migration.preview({projectId:project.id,title:"Production bridge backup"}),entry=await migration.capture({requestId:randomUUID(),expectedRevision:0,previewId:preview.id,fingerprint:preview.fingerprint}),exported=await migration.exportPreview({id:entry.id,manifestSha256:entry.manifestSha256}),destination=path.join(root,"production-backup.zip");await migration.export({requestId:randomUUID(),previewId:exported.id,fingerprint:exported.fingerprint,destination});const inspected=await migration.inspect({archive:destination,targetCwd,targetName:"Restored through all real services"});expect(inspected.conflicts).toEqual([]);const result=await migration.restore({requestId:randomUUID(),expectedRevision:(await migration.read()).revision,previewId:inspected.id,fingerprint:inspected.fingerprint});expect(result.state).toBe("ready");expect(target.board.store.read().projects[0].migration?.phase).toBe("published");expect(target.board.store.read().items[0].runs).toEqual([]);expect((await target.context.list()).packs[0].files[0].content).toBe("Selected project facts");expect(target.fixture.store.data.jobs).toEqual([]);expect(target.fixture.workers).toEqual([]);expect((await migration.history({requestId:result.requestId})).payload.goals[0].history).toHaveLength(1);} finally{await migration.shutdown();}
});
it("rejects source records changing during aggregation and never substitutes empty stores on failure",async()=>{
 const source=domains[0],projectId=source.board.store.read().projects[0].id;let reads=0;
 const changing=realSourceBridge({context:async()=>{const view=await source.context.list();if(++reads===2)view.notes[0].body="changed while gathering";return view;}});await expect(changing.snapshot(projectId)).rejects.toThrow("汇总期间发生变化");
 for(const bridge of [realSourceBridge({context:async()=>{throw Error("context unreadable");}}),realSourceBridge({deliveries:async()=>({revision:0,entries:[],exports:[],issue:"delivery index corrupt"})}),realSourceBridge({milestones:async()=>({revision:0,plans:[],packages:{revision:0,entries:[],exports:[],issue:"package index corrupt"}})})])await expect(bridge.snapshot(projectId)).rejects.toThrow();
});
it("checks sealed-source project, identity, complete digest and ready state before migration reads bytes",async()=>{
 const projectId=domains[0].board.store.read().projects[0].id,id=randomUUID(),reference={kind:"delivery" as const,id,manifestSha256:"a".repeat(64),projectId,title:"Sealed source"};
 for(const change of [{projectId:randomUUID()},{id:randomUUID()},{manifestSha256:"b".repeat(64)},{status:"failed"}]){const bridge=realSourceBridge({delivery:async()=>({directory:root,files:[],entry:{id,projectId,manifestSha256:reference.manifestSha256,status:"ready",...change}})});await expect(bridge.sealedSource(reference)).rejects.toThrow("原项目身份不一致");}
});
it("serializes status reconciliation with a new apply so neither durable transaction is lost",async()=>{
 const first=await request();await writer.apply(first);await writer.shutdown();
 const file=path.join(target.directory,"windows-migration-transactions","index.json"),journal=JSON.parse(await fs.readFile(file,"utf8"));journal.records[0].state="context";await fs.writeFile(file,JSON.stringify(journal));
 const secondCwd=path.join(root,"second-target");await fs.mkdir(secondCwd);const source=domains[0],payload=portableMigrationSnapshot(await realSourceBridge().snapshot(source.board.store.read().projects[0].id),Date.now()),second=buildMigrationRestorePlan({payload:{...payload,sealed:[]},packageId:randomUUID(),manifestSha256:"b".repeat(64),targetCwd:secondCwd,targetName:"Second restore",requestId:randomUUID(),createdAt:Date.now()});
 let entered!:()=>void,release!:()=>void,held=false;const waiting=new Promise<void>(resolve=>entered=resolve),blocked=new Promise<void>(resolve=>release=resolve);
 const restarted=makeWriter(target,{write:async(file,text)=>{const state=JSON.parse(String(text));if(state.records?.length===1&&state.records[0].state==="ready"&&!held){held=true;entered();await blocked;}return atomicWrite(file,text);}}),inspected=await restarted.inspect(second),spy=vi.spyOn(restarted,"inspect");
 const status=restarted.status(plan.requestId);await waiting;const apply=restarted.apply({plan:second,fingerprint:workbenchFingerprint(second),expectedRevision:inspected.revision});for(let count=0;count<20;count++)await Promise.resolve();expect(spy).not.toHaveBeenCalled();release();expect((await status)?.state).toBe("ready");expect((await apply).state).toBe("ready");const saved=JSON.parse(await fs.readFile(file,"utf8"));expect(saved.records.map((row:any)=>row.requestId).sort()).toEqual([plan.requestId,second.requestId].sort());expect(saved.records.every((row:any)=>row.state==="ready")).toBe(true);expect(target.board.store.read().projects).toHaveLength(2);
});
