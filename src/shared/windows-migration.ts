import { z } from "zod";
import { windowsProjectProfileSchema, windowsWorkItemSchema, windowsWorkItemVersionSchema, windowsWorkItemContentSchema, windowsReviewDecisionSchema, windowsDecisionRecordSchema, windowsExecutionDefaultsSchema, type WindowsProjectProfile, type WindowsWorkItem, type WindowsWorkItemVersion } from "./windows-workbench";
import { contextPackSchema, knowledgeNoteSchema, type ContextPack, type KnowledgeNote } from "./windows-context";
import type { WindowsPackageFile, WindowsPackagesView, WindowsPackagePreview } from "./windows-packages";
const id=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/),time=z.number().finite().nonnegative(),revision=z.number().int().nonnegative();
export const MIGRATION_LIMITS={archiveBytes:256*1024*1024,contentBytes:256*1024*1024,recordBytes:24*1024*1024,files:2000,goals:200,imports:100} as const;
export const migrationSealedRefSchema=z.object({kind:z.enum(["delivery","milestone"]),id,manifestSha256:digest,projectId:id,title:z.string().max(200)}).strict();
export type MigrationSealedRef=z.infer<typeof migrationSealedRefSchema>;
export const migrationProjectSchema=windowsProjectProfileSchema.omit({cwd:true,desktopProjectId:true,defaults:true,migration:true}).extend({defaults:windowsExecutionDefaultsSchema.omit({bucket:true,model:true})}).strict();
export const migrationGoalContentSchema=windowsWorkItemContentSchema.omit({projectId:true}).strict();
export const migrationHistoricalRunSchema=z.object({id,createdAt:time,startedAt:time.optional(),acceptedAt:time.optional(),state:windowsWorkItemSchema.shape.runs.element.shape.state,fingerprint:digest,workItemRevision:revision,projectRevision:revision,
 frozen:migrationGoalContentSchema,projectName:z.string().max(120),projectInstructions:z.string().max(24000),contextFingerprint:digest,contextIds:z.array(id).max(10),
 reviews:z.array(windowsReviewDecisionSchema).max(300),decisions:z.array(windowsDecisionRecordSchema).max(300),
}).strict();
export const migrationGoalSchema=z.object({id,revision,createdAt:time,updatedAt:time,archivedAt:time.optional(),content:migrationGoalContentSchema,
 versions:z.array(z.object({id,revision,at:time,command:z.string().max(80),content:migrationGoalContentSchema,archivedAt:time.optional()}).strict()).max(4000),
 history:z.array(migrationHistoricalRunSchema).max(30),decisions:z.array(windowsDecisionRecordSchema).max(300),
}).strict();
export const migrationPayloadSchema=z.object({format:z.literal("codex-relay-project-backup"),version:z.literal(1),sourceFingerprint:digest,createdAt:time,project:migrationProjectSchema,
 goals:z.array(migrationGoalSchema).max(MIGRATION_LIMITS.goals),notes:z.array(knowledgeNoteSchema).max(2000),packs:z.array(contextPackSchema).max(100),
 sealed:z.array(migrationSealedRefSchema.extend({prefix:z.string().max(180),files:z.number().int().nonnegative(),bytes:z.number().int().nonnegative()}).strict()).max(100),
}).strict().superRefine((value,ctx)=>{
 const goals=new Set(value.goals.map(goal=>goal.id)),packs=new Set(value.packs.map(pack=>pack.id));
 if(goals.size!==value.goals.length||packs.size!==value.packs.length||new Set(value.notes.map(note=>note.id)).size!==value.notes.length||value.notes.some(note=>note.projectId!==value.project.id||note.workId&&!goals.has(note.workId))||value.packs.some(pack=>pack.projectId!==value.project.id)||value.goals.some(goal=>goal.content.contextPackIds.some(identity=>!packs.has(identity)))||value.sealed.some(ref=>ref.projectId!==value.project.id||ref.prefix!==`sealed/${ref.kind}/${ref.id}`)||new Set(value.sealed.map(ref=>`${ref.kind}:${ref.id}`)).size!==value.sealed.length)ctx.addIssue({code:"custom",message:"迁移资料包含重复或失效的跨域引用"});
});
export type MigrationPayload=z.infer<typeof migrationPayloadSchema>;
/** Main-only snapshot. The migration service removes machine-bound execution facts. */
export interface MigrationDomainsSnapshot {revision:string;project:WindowsProjectProfile;items:WindowsWorkItem[];versions:WindowsWorkItemVersion[];notes:KnowledgeNote[];packs:ContextPack[];sealed:MigrationSealedRef[];issue?:string}
export const migrationMappingSchema=z.object({project:z.object({source:id,target:id}).strict(),goals:z.array(z.object({source:id,target:id}).strict()).max(200),identities:z.record(z.string().uuid(),z.string().uuid())}).strict();
export type MigrationMapping=z.infer<typeof migrationMappingSchema>;
export const migrationRestorePlanSchema=z.object({requestId:id,sourcePackageId:id,sourceManifestSha256:digest,sourceProjectId:id,createdAt:time,targetCwd:z.string().min(1).max(32700),targetName:z.string().trim().min(1).max(120),mapping:migrationMappingSchema,
 project:windowsProjectProfileSchema,items:z.array(windowsWorkItemSchema).max(200),versions:z.array(windowsWorkItemVersionSchema).max(4000),notes:z.array(knowledgeNoteSchema).max(2000),packs:z.array(contextPackSchema).max(100),historyFingerprint:digest,
}).strict().superRefine((value,ctx)=>{
 const project=value.project.id,items=new Set(value.items.map(item=>item.id)),packs=new Set(value.packs.map(pack=>pack.id)),targets=Object.values(value.mapping.identities);
 if(value.mapping.project.source!==value.sourceProjectId||value.mapping.project.target!==project||value.targetCwd!==value.project.cwd||value.targetName!==value.project.name||new Set(targets).size!==targets.length||value.mapping.identities[value.sourceProjectId]!==project||value.mapping.goals.length!==value.items.length||value.mapping.goals.some(row=>!items.has(row.target)||value.mapping.identities[row.source]!==row.target)||value.items.some(item=>item.projectId!==project||item.runs.length||item.reviews.length||item.contextPackIds.some(identity=>!packs.has(identity)))||value.versions.some(version=>!items.has(version.itemId)||version.content.projectId!==project)||value.notes.some(note=>note.projectId!==project||note.workId&&!items.has(note.workId))||value.packs.some(pack=>pack.projectId!==project))ctx.addIssue({code:"custom",message:"恢复计划的身份映射或草稿边界无效"});
});
export type MigrationRestorePlan=z.infer<typeof migrationRestorePlanSchema>;
export interface MigrationTargetInspection {revision:string;conflicts:{code:string;detail:string}[]}
export interface MigrationApplyReceipt {requestId:string;fingerprint:string;projectId:string;itemIds:string[];state:"ready"|"applying"|"blocked";issue?:string}
/** The owner adapter performs durable, idempotent changes in the actual domains.
 * Restore never creates Scheduler jobs or imports active runs/account settings.
 * apply must reuse plan identities and requestId after partial success or ack loss.
 * inspect must fail closed on unreadable stores and any target identity/path collision.
 */
export interface WindowsMigrationDomains {
 snapshot(projectId:string):Promise<MigrationDomainsSnapshot>;
 sealedSource(reference:MigrationSealedRef):Promise<{directory:string;files:WindowsPackageFile[]}>;
 inspect(plan:MigrationRestorePlan):Promise<MigrationTargetInspection>;
 apply(input:{plan:MigrationRestorePlan;fingerprint:string;expectedRevision:string}):Promise<MigrationApplyReceipt>;
 status(requestId:string):Promise<MigrationApplyReceipt|undefined>;
}
export const migrationImportReceiptSchema=z.object({requestId:id,previewId:id,intentFingerprint:digest,archiveSha256:digest,manifestSha256:digest,packageId:id,projectId:id,createdAt:time,finishedAt:time.optional(),state:z.enum(["staging","ready-to-apply","applying","ready","blocked","interrupted"]),issue:z.string().max(4000).optional(),plan:migrationRestorePlanSchema,expectedRevision:z.string().min(1).max(1000),applyFingerprint:digest,sourceFingerprint:digest,
 files:z.array(z.object({path:z.string().min(1).max(2000),bytes:z.number().int().nonnegative(),sha256:digest}).strict()).max(2003),
}).strict().superRefine((value,ctx)=>{if(value.requestId!==value.plan.requestId||value.projectId!==value.plan.project.id||value.packageId!==value.plan.sourcePackageId||value.manifestSha256!==value.plan.sourceManifestSha256)ctx.addIssue({code:"custom",message:"恢复回执与计划身份不一致"});});
export type MigrationImportReceipt=z.infer<typeof migrationImportReceiptSchema>;
export const migrationStateSchema=z.object({version:z.literal(1),revision,imports:z.array(migrationImportReceiptSchema).max(MIGRATION_LIMITS.imports)}).strict().superRefine((state,ctx)=>{if(new Set(state.imports.map(row=>row.requestId)).size!==state.imports.length||new Set(state.imports.map(row=>row.projectId)).size!==state.imports.length)ctx.addIssue({code:"custom",message:"迁移恢复回执身份重复"});});
export interface MigrationImportPreview {id:string;expiresAt:number;fingerprint:string;archiveSha256:string;manifestSha256:string;payload:MigrationPayload;files:WindowsPackageFile[];totalBytes:number;target:{name:string;cwd:string;projectId:string;items:number;notes:number;packs:number;historicalRuns:number};conflicts:MigrationTargetInspection["conflicts"];mapping:MigrationMapping}
export interface WindowsMigrationView {packages:WindowsPackagesView;revision:number;imports:MigrationImportReceipt[];issue?:string;active?:{id:string;phase:"inspecting"|"staging"|"applying"}}
export type MigrationBackupPreview=WindowsPackagePreview;
