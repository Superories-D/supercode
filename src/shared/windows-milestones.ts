import { z } from "zod";
import type { WindowsPackageEntry, WindowsPackagePreview, WindowsPackagesView } from "./windows-packages";
const id=z.string().uuid(),digest=z.string().regex(/^[a-f0-9]{64}$/),revision=z.number().int().nonnegative(),time=z.number().finite().nonnegative();
export const milestonePinSchema=z.object({workId:id,deliveryId:id,manifestSha256:digest}).strict();
export const milestoneContentSchema=z.object({projectId:id,title:z.string().trim().min(1).max(160),summary:z.string().trim().max(12000),targetWorkIds:z.array(id).min(1).max(25),pins:z.array(milestonePinSchema).max(25)}).strict().superRefine((value,context)=>{
  if(new Set(value.targetWorkIds).size!==value.targetWorkIds.length||new Set(value.pins.map(pin=>pin.workId)).size!==value.pins.length||value.pins.some(pin=>!value.targetWorkIds.includes(pin.workId)))context.addIssue({code:"custom",message:"里程碑目标或交付版本引用重复或不匹配"});
});
export type WindowsMilestoneContent=z.infer<typeof milestoneContentSchema>;
export const milestoneSchema=milestoneContentSchema.safeExtend({id,revision,createdAt:time,updatedAt:time});
export type WindowsMilestone=z.infer<typeof milestoneSchema>;
export const milestoneSaveSchema=milestoneContentSchema.safeExtend({requestId:id,expectedRevision:revision,id:id.optional()});
export const milestoneStateSchema=z.object({version:z.literal(1),revision,plans:z.array(milestoneSchema).max(200),receipts:z.array(z.object({requestId:id,fingerprint:digest,id}).strict()).max(4000)}).strict().superRefine((state,context)=>{
  if(new Set(state.plans.map(value=>value.id)).size!==state.plans.length||new Set(state.receipts.map(value=>value.requestId)).size!==state.receipts.length||state.receipts.some(receipt=>!state.plans.some(plan=>plan.id===receipt.id)))context.addIssue({code:"custom",message:"里程碑持久身份或回执无效"});
});
export type WindowsMilestoneState=z.infer<typeof milestoneStateSchema>;
export const milestoneMemberSchema=z.object({workId:id,title:z.string().max(160),deliveryId:id,manifestSha256:digest,runId:id,acceptanceId:id,acceptedAt:time,prefix:z.string().max(200),files:z.number().int().positive(),bytes:z.number().int().nonnegative()}).strict();
export const milestonePayloadSchema=z.object({format:z.literal("codex-relay-milestone"),version:z.literal(1),project:z.object({id,name:z.string().max(120)}).strict(),milestone:z.object({id,revision,title:z.string().max(160),summary:z.string().max(12000),targetWorkIds:z.array(id).min(1).max(25)}).strict(),members:z.array(milestoneMemberSchema).min(1).max(25)}).strict().superRefine((value,context)=>{
  if(new Set(value.members.map(member=>member.workId)).size!==value.members.length||value.members.length!==value.milestone.targetWorkIds.length||value.members.some(member=>!value.milestone.targetWorkIds.includes(member.workId)||member.prefix!==`deliveries/${member.workId}/${member.deliveryId}`))context.addIssue({code:"custom",message:"里程碑发布清单未覆盖全部选定目标"});
});
export type WindowsMilestonePayload=z.infer<typeof milestonePayloadSchema>;
export interface WindowsMilestoneReadiness {id:string;revision:number;ready:boolean;checkedAt:number;fingerprint:string;members:{workId:string;title:string;status:"ready"|"missing"|"invalid";issue?:string;deliveryId?:string;manifestSha256?:string;files?:number;bytes?:number}[];files:number;bytes:number}
export interface WindowsMilestonePreview extends WindowsPackagePreview {milestoneId:string;milestoneRevision:number}
export interface WindowsMilestonesView {revision:number;plans:WindowsMilestone[];packages:WindowsPackagesView;issue?:string}
export interface WindowsMilestoneComparison {left:WindowsPackageEntry;right:WindowsPackageEntry;counts:{added:number;removed:number;changed:number;same:number};members:{workId:string;title:string;status:"added"|"removed"|"changed"|"same";before?:z.infer<typeof milestoneMemberSchema>;after?:z.infer<typeof milestoneMemberSchema>}[]}
