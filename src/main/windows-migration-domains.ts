import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { atomicWrite } from "../core/store";
import { redact } from "../core/redact";
import { migrationRestorePlanSchema, type MigrationRestorePlan, type MigrationApplyReceipt, type MigrationTargetInspection } from "../shared/windows-migration";
import { contextStateSchema, type ContextState } from "../shared/windows-context";
import { type ContextMigrationReceipt } from "../shared/windows-migration-transaction";
import { type WindowsWorkbenchState } from "../shared/windows-workbench";
import { WindowsWorkbenchStore, validateWorkbenchState, workbenchFingerprint } from "./windows-workbench-store";
import { WindowsContext } from "./windows-context";
import { WindowsUncertainWrite, writeWindowsJson } from "./windows-durable-json";

const id=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/),revision=z.number().int().nonnegative();
const journalRecordSchema=z.object({requestId:id,fingerprint:digest,expectedRevision:digest,plan:migrationRestorePlanSchema,
 reserveRequestId:id,contextRequestId:id,publishRequestId:id,workbenchRevision:revision,contextRevision:revision,
 state:z.enum(["planned","reserved","context","ready","blocked"]),issue:z.string().max(4000).optional(),createdAt:z.number().nonnegative(),updatedAt:z.number().nonnegative()}).strict();
const journalSchema=z.object({version:z.literal(1),revision,records:z.array(journalRecordSchema).max(100)}).strict().superRefine((value,ctx)=>{
 const ids=value.records.flatMap(row=>[row.requestId,row.reserveRequestId,row.contextRequestId,row.publishRequestId]);
 if(new Set(ids).size!==ids.length||new Set(value.records.map(row=>row.plan.project.id)).size!==value.records.length||value.records.some(row=>row.plan.requestId!==row.requestId||workbenchFingerprint(row.plan)!==row.fingerprint))ctx.addIssue({code:"custom",message:"迁移事务身份或计划指纹无效"});
});
type JournalRecord=z.infer<typeof journalRecordSchema>;
const errorText=(error:unknown)=>redact(error instanceof Error?error.message:String(error)).slice(0,4000);
const contentDigest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const samePath=(left:string,right:string)=>process.platform==="win32"?left.toLowerCase()===right.toLowerCase():left===right;
export interface WindowsMigrationDomainWriterOptions {
 root:string;workbench:WindowsWorkbenchStore;context:WindowsContext;changed?:()=>void;write?:typeof atomicWrite;now?:()=>number;
 testAdapter?:{afterStep?:(step:"reserved"|"context"|"published")=>Promise<void>};
}
/** Append-only migration coordinator. Neither Scheduler nor account stores are imported.
 * All subrequest identities are durable before the first real domain mutation. */
export class WindowsMigrationDomainWriter {
 private state:z.infer<typeof journalSchema>={version:1,revision:0,records:[]};private indexText?:string;
 private loaded?:Promise<void>;private chain:Promise<unknown>=Promise.resolve();private issue?:string;private uncertain=false;private closing=false;private root:string;private canonicalRoot?:string;
 constructor(private options:WindowsMigrationDomainWriterOptions){this.root=path.join(options.root,"windows-migration-transactions");}
 private get file(){return path.join(this.root,"index.json");}private now(){return this.options.now?.()??Date.now();}
 private available(){if(process.platform!=="win32"&&!this.options.testAdapter)throw Error("项目恢复事务仅支持 Windows");}
 private notify(){try{this.options.changed?.();}catch{}}
 private queue<T>(action:()=>Promise<T>){const task=this.chain.then(action);this.chain=task.catch(()=>{});return task;}
 private writable(){if(this.issue||this.uncertain||this.closing)throw Error(this.issue||"项目恢复事务正在关闭");}
 private async commit(next:typeof this.state){const checked=journalSchema.parse(next),text=JSON.stringify(checked);if(Buffer.byteLength(text)>64*1024*1024)throw Error("项目恢复事务超过容量上限");if(!this.canonicalRoot||!samePath(await fs.realpath(this.root),this.canonicalRoot)||(await fs.lstat(this.root)).isSymbolicLink())throw Error("项目恢复事务目录已重定向");
  try{await writeWindowsJson(this.file,text,this.indexText,this.options.write);}catch(error){if(error instanceof WindowsUncertainWrite){this.issue=error.message;this.uncertain=true;}throw error;}this.state=checked;this.indexText=text;this.notify();}
 private async change(requestId:string,update:(record:JournalRecord)=>void){const next=structuredClone(this.state);const record=next.records.find(row=>row.requestId===requestId);if(!record)throw Error("项目恢复事务不存在");update(record);record.updatedAt=this.now();next.revision++;await this.commit(next);}
 async load(){this.available();this.loaded??=(async()=>{await this.options.workbench.load();await this.options.context.load();await fs.mkdir(this.root,{recursive:true,mode:0o700});if((await fs.lstat(this.root)).isSymbolicLink())throw Error("项目恢复事务目录已重定向");this.canonicalRoot=await fs.realpath(this.root);try{const stat=await fs.lstat(this.file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink>1||stat.size>64*1024*1024)throw Error("项目恢复事务索引无效");const raw=await fs.readFile(this.file,"utf8");this.state=journalSchema.parse(JSON.parse(raw));this.indexText=raw;}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT"){this.issue="项目恢复事务无法读取，原记录已保留";throw Error(this.issue);}}})();return this.loaded;}
 private async domains(){await this.load();const workbench=this.options.workbench.read(),context=await this.options.context.list();if(this.options.workbench.issue()||context.issue)throw Error(this.options.workbench.issue()||context.issue);return {workbench,context,revision:workbenchFingerprint({workbench:workbench.revision,context:context.revision})};}
 private contextCandidate(context:ContextState,plan:MigrationRestorePlan){
  if(context.notes.some(note=>plan.notes.some(row=>row.id===note.id))||context.packs.some(pack=>plan.packs.some(row=>row.id===pack.id)))throw Error("上下文迁移身份已被占用");
  for(const pack of plan.packs)if(pack.fingerprint!==contentDigest({projectId:pack.projectId,title:pack.title,files:pack.files,notes:pack.notes})||pack.files.some(file=>Buffer.byteLength(file.content)!==file.bytes||createHash("sha256").update(file.content).digest("hex")!==file.sha256)||pack.notes.some(note=>note.projectId!==pack.projectId)||new Set(pack.files.map(file=>file.path.toLowerCase())).size!==pack.files.length)throw Error("上下文迁移内容校验失败");
  const next=contextStateSchema.parse({...context,notes:[...context.notes,...plan.notes],packs:[...context.packs,...plan.packs],migrationReceipts:[...(context.migrationReceipts??[]),{requestId:plan.requestId,sourceRequestId:plan.requestId,fingerprint:workbenchFingerprint(plan),inputFingerprint:workbenchFingerprint(plan),projectId:plan.project.id,noteIds:plan.notes.map(row=>row.id),packIds:plan.packs.map(row=>row.id)}]});
  if(Buffer.byteLength(JSON.stringify(next))>24*1024*1024)throw Error("上下文存储已达到容量上限，请先导出记录并检查保留空间。");return next;
 }
 private workbenchCandidate(workbench:WindowsWorkbenchState,plan:MigrationRestorePlan){
  if(plan.project.migration||plan.project.archivedAt!==undefined)throw Error("迁移计划项目占位无效");
  if(workbench.projects.some(project=>project.id===plan.project.id||project.cwd.toLowerCase()===plan.project.cwd.toLowerCase()))throw Error("迁移目标项目身份或目录已被占用");
  const next=validateWorkbenchState({...workbench,projects:[...workbench.projects,plan.project],items:[...workbench.items,...plan.items],versions:[...workbench.versions,...plan.versions]});
  if(Buffer.byteLength(JSON.stringify(next))>64*1024*1024)throw Error("目标工作域达到存储上限，请先导出项目档案");return next;
 }
 async inspect(input:MigrationRestorePlan):Promise<MigrationTargetInspection>{const plan=migrationRestorePlanSchema.parse(input),current=await this.domains();this.writable();const conflicts:MigrationTargetInspection["conflicts"]=[];
  try{if(!samePath(await fs.realpath(plan.targetCwd),plan.targetCwd)||!(await fs.stat(plan.targetCwd)).isDirectory())throw Error("恢复目录已变化，请重新检查");}catch(error){conflicts.push({code:"directory",detail:errorText(error)});}
  try{this.workbenchCandidate(current.workbench,plan);}catch(error){conflicts.push({code:"workbench",detail:errorText(error)});}
  try{this.contextCandidate(current.context,plan);}catch(error){conflicts.push({code:"context",detail:errorText(error)});}
  return {revision:current.revision,conflicts};
 }
 private checkContext(record:JournalRecord,receipt:ContextMigrationReceipt|undefined){if(!receipt||receipt.requestId!==record.contextRequestId||receipt.sourceRequestId!==record.requestId||receipt.fingerprint!==record.fingerprint||receipt.projectId!==record.plan.project.id||workbenchFingerprint([...receipt.noteIds].sort())!==workbenchFingerprint(record.plan.notes.map(row=>row.id).sort())||workbenchFingerprint([...receipt.packIds].sort())!==workbenchFingerprint(record.plan.packs.map(row=>row.id).sort()))throw Error("上下文迁移持久回执与原计划不一致");}
 private checkReservation(record:JournalRecord,workbench:WindowsWorkbenchState){const project=workbench.projects.find(row=>row.id===record.plan.project.id);if(project&&(!project.migration||project.migration.requestId!==record.requestId||project.migration.fingerprint!==record.fingerprint))throw Error("工作域迁移占位与原计划不一致");return project;}
 private result(record:JournalRecord,state:MigrationApplyReceipt["state"],issue?:string):MigrationApplyReceipt{return {requestId:record.requestId,fingerprint:record.fingerprint,projectId:record.plan.project.id,itemIds:record.plan.items.map(row=>row.id),state,...(issue?{issue}:{})};}
 private async observe(record:JournalRecord){const current=await this.domains(),project=this.checkReservation(record,current.workbench),context=await this.options.context.migrationStatus(record.contextRequestId);if(context)this.checkContext(record,context);
  if(project?.migration?.phase==="published"){if(!context||record.plan.items.some(item=>!current.workbench.items.some(row=>row.id===item.id&&row.projectId===record.plan.project.id))||record.plan.versions.some(version=>!current.workbench.versions.some(row=>row.id===version.id&&workbenchFingerprint(row)===workbenchFingerprint(version))))throw Error("已发布迁移缺少关联记录或上下文回执");if(record.state!=="ready")await this.change(record.requestId,row=>{row.state="ready";delete row.issue;});return this.result(record,"ready");}
  return this.result(record,record.state==="blocked"?"blocked":"applying",record.issue);
 }
 status(requestId:string):Promise<MigrationApplyReceipt|undefined>{id.parse(requestId);return this.queue(async()=>{await this.load();this.writable();const record=this.state.records.find(row=>row.requestId===requestId);if(!record)return undefined;return this.observe(record);});}
 apply(input:{plan:MigrationRestorePlan;fingerprint:string;expectedRevision:string}):Promise<MigrationApplyReceipt>{const value=z.object({plan:migrationRestorePlanSchema,fingerprint:digest,expectedRevision:digest}).strict().parse(input);return this.queue(async()=>{
  await this.load();this.writable();if(workbenchFingerprint(value.plan)!==value.fingerprint)throw Error("迁移计划指纹无效");let record=this.state.records.find(row=>row.requestId===value.plan.requestId);const initialAdmission=!record;
  if(record){if(record.fingerprint!==value.fingerprint||record.expectedRevision!==value.expectedRevision)throw Error("迁移请求身份已用于其他事务");const observed=await this.observe(record);if(observed.state==="ready")return observed;}
  else{if(this.state.records.length>=100)throw Error("项目恢复事务保留数量已达到上限");const inspected=await this.inspect(value.plan);if(inspected.revision!==value.expectedRevision||inspected.conflicts.length)throw Error(inspected.conflicts.map(row=>row.detail).join("；")||"恢复目标在预览后发生变化，请重新检查");const current=await this.domains();if(current.revision!==inspected.revision)throw Error("恢复目标在预览后发生变化，请重新检查");record={requestId:value.plan.requestId,fingerprint:value.fingerprint,expectedRevision:value.expectedRevision,plan:value.plan,reserveRequestId:randomUUID(),contextRequestId:randomUUID(),publishRequestId:randomUUID(),workbenchRevision:current.workbench.revision,contextRevision:current.context.revision,state:"planned",createdAt:this.now(),updatedAt:this.now()};const next=structuredClone(this.state);next.records.push(record);next.revision++;await this.commit(next);}
  const requestId=record.requestId;
  try{let current=await this.domains(),project=this.checkReservation(record,current.workbench);
   if(!project){this.workbenchCandidate(current.workbench,record.plan);this.contextCandidate(current.context,record.plan);if(record.workbenchRevision!==current.workbench.revision||record.contextRevision!==current.context.revision){if(initialAdmission)throw Error("恢复目标在预览后发生变化，请重新检查");await this.change(requestId,row=>{row.workbenchRevision=current.workbench.revision;row.contextRevision=current.context.revision;});record=this.state.records.find(row=>row.requestId===requestId)!;}
    project=await this.options.workbench.reserveMigration({requestId:record.reserveRequestId,expectedRevision:record.workbenchRevision,plan:record.plan,fingerprint:record.fingerprint});}
   if(project.migration?.phase!=="reserved")return await this.observe(record);
   await this.change(requestId,row=>{row.state="reserved";delete row.issue;});await this.options.testAdapter?.afterStep?.("reserved");
   let context=await this.options.context.migrationStatus(record.contextRequestId);
   if(!context){const currentContext=await this.options.context.list();if(currentContext.issue)throw Error(currentContext.issue);this.contextCandidate(currentContext,record.plan);if(currentContext.revision!==record.contextRevision){if(initialAdmission)throw Error("恢复目标在预览后发生变化，请重新检查");await this.change(requestId,row=>{row.contextRevision=currentContext.revision;});record=this.state.records.find(row=>row.requestId===requestId)!;}
    context=await this.options.context.importMigration({requestId:record.contextRequestId,expectedRevision:record.contextRevision,plan:record.plan,fingerprint:record.fingerprint});}
   this.checkContext(record,context);await this.change(requestId,row=>{row.state="context";delete row.issue;});await this.options.testAdapter?.afterStep?.("context");
   await this.options.workbench.publishMigration({requestId:record.publishRequestId,plan:record.plan,fingerprint:record.fingerprint},async()=>this.checkContext(record!,await this.options.context.migrationStatus(record!.contextRequestId)));await this.options.testAdapter?.afterStep?.("published");
   await this.change(requestId,row=>{row.state="ready";delete row.issue;});return this.result(record,"ready");
  }catch(error){if(!this.uncertain)try{const observed=await this.observe(this.state.records.find(row=>row.requestId===requestId)!);if(observed.state==="ready")return observed;}catch{}
   if(!this.uncertain)await this.change(requestId,row=>{row.state="blocked";row.issue=errorText(error);}).catch(()=>{});throw error;}
 });}
 async drain(){await Promise.allSettled([this.chain,this.loaded]);}async shutdown(){this.closing=true;await this.drain();}
}
