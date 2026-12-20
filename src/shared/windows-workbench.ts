import { z } from "zod";
import { deliveryCheckSchema, deliveryReportSchema, type DeliveryReport } from "./delivery";
import { newJobInputSchema } from "./new-job";
import type { JobState } from "./types";

export const WORKBENCH_LIMITS = {
  projects: 100, items: 200, steps: 12, runs: 30, versions: 4000,
  receipts: 12000, reviews: 300, decisions: 300, bytes: 64 * 1024 * 1024,
} as const;
const id = z.string().uuid();
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1);
const time = z.number().finite().min(0).max(8640000000000000);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const line = z.string().trim().min(1).max(2000);
const effort = z.string().max(20).regex(/^(?:[a-z][a-z0-9_-]*)?$/);
const uniqueIds = (max: number) => z.array(id).max(max).refine(a => new Set(a).size === a.length, "重复的身份引用");

export const windowsExecutionDefaultsSchema = z.object({
  model: z.string().max(200).default(""), effort: effort.default("medium"),
  bucket: z.string().trim().min(1).max(100).default("codex"),
  sandbox: z.enum(["readOnly", "workspaceWrite"]).default("workspaceWrite"),
  approvalPolicy: z.enum(["on-request", "never"]).default("on-request"),
  maxConcurrency: z.number().int().min(1).max(8).default(3),
}).strict();
export type WindowsExecutionDefaults = z.infer<typeof windowsExecutionDefaultsSchema>;

export const windowsProjectContentSchema = z.object({
  name: z.string().trim().min(1).max(120), cwd: z.string().min(1).max(32700),
  description: z.string().max(8000).default(""), instructions: z.string().max(24000).default(""),
  defaults: windowsExecutionDefaultsSchema.default(() => windowsExecutionDefaultsSchema.parse({})),
}).strict();
export const windowsProjectProfileSchema = windowsProjectContentSchema.extend({
  id, revision, desktopProjectId: id.optional(), createdAt: time, updatedAt: time, archivedAt: time.optional(),
  migration: z.object({requestId:id,fingerprint:digest,phase:z.enum(["reserved","published"]),itemCount:z.number().int().nonnegative().max(200),versionCount:z.number().int().nonnegative().max(4000)}).strict().optional(),
}).strict();
export type WindowsProjectProfile = z.infer<typeof windowsProjectProfileSchema>;

export const windowsCriterionSchema = z.discriminatedUnion("kind", [
  z.object({ id, kind: z.literal("manual"), text: line, required: z.boolean().default(true) }).strict(),
  z.object({ id, kind: z.literal("delivery"), text: line, required: z.boolean().default(true), deliveryCheck: deliveryCheckSchema }).strict(),
]);
export type WindowsCriterion = z.infer<typeof windowsCriterionSchema>;
const criteria = z.array(windowsCriterionSchema).max(30).refine(a => new Set(a.map(c => c.id)).size === a.length, "验收条件身份重复");

export const windowsPlanStepSchema = z.object({
  id, title: z.string().trim().min(1).max(120), prompt: z.string().trim().min(1).max(48000),
  dependsOn: uniqueIds(11).default([]), criteria: criteria.default([]),
  gate: z.enum(["automatic", "approval-before-start"]).default("automatic"),
  access: z.enum(["readOnly", "workspaceWrite"]).default("workspaceWrite"),
  model: z.string().max(200).optional(), effort: effort.optional(),
}).strict();
export type WindowsPlanStep = z.infer<typeof windowsPlanStepSchema>;

/** Shared by editor, durable store and the scheduler's atomic admission. */
export function validateWindowsPlanGraph(dependencies: number[][], count: number): void {
  if (!Number.isInteger(count) || count < 1 || count > WORKBENCH_LIMITS.steps || dependencies.length !== count)
    throw Error("执行计划需要 1 至 12 个阶段和完整依赖图");
  const visiting = new Set<number>(), done = new Set<number>();
  for (let index = 0; index < count; index++) {
    const row = dependencies[index];
    if (!Array.isArray(row) || row.length > count - 1 || new Set(row).size !== row.length || row.some(parent => !Number.isInteger(parent) || parent < 0 || parent >= count || parent === index))
      throw Error("阶段依赖必须引用计划内其他阶段，且不能重复");
  }
  const visit = (index: number) => {
    if (visiting.has(index)) throw Error("阶段依赖不能形成循环");
    if (done.has(index)) return;
    visiting.add(index);
    for (const parent of dependencies[index]) visit(parent);
    visiting.delete(index); done.add(index);
  };
  for (let index = 0; index < count; index++) visit(index);
}
export function windowsPlanDependencies(steps: WindowsPlanStep[]): number[][] {
  if (new Set(steps.map(step => step.id)).size !== steps.length) throw Error("阶段身份重复");
  const indices = new Map(steps.map((step, index) => [step.id, index]));
  const graph = steps.map(step => step.dependsOn.map(parent => indices.get(parent) ?? -1));
  validateWindowsPlanGraph(graph, steps.length);
  return graph;
}
export const windowsPlanSchema = z.array(windowsPlanStepSchema).min(1).max(WORKBENCH_LIMITS.steps).superRefine((steps, ctx) => {
  try { windowsPlanDependencies(steps); }
  catch (error) { ctx.addIssue({ code: "custom", message: error instanceof Error ? error.message : "执行计划无效" }); }
});

export const windowsWorkItemContentSchema = z.object({
  projectId: id, title: z.string().trim().min(1).max(160), brief: z.string().trim().min(1).max(24000),
  scope: z.array(line).max(30).default([]), exclusions: z.array(line).max(30).default([]),
  criteria: criteria.default([]), steps: windowsPlanSchema,
  contextPackIds: uniqueIds(10).default([]),
  priority: z.enum(["high", "normal", "low"]).default("normal"), dueAt: time.optional(),
}).strict();
export type WindowsWorkItemContent = z.infer<typeof windowsWorkItemContentSchema>;

/** One prompt builder for authoring feasibility checks and actual Windows admission. */
export function windowsStagePrompt(item: WindowsWorkItemContent, project: WindowsProjectProfile, step: WindowsPlanStep, context = ""): string {
  return [
    `Project: ${project.name}`, project.instructions ? `Project instructions:\n${project.instructions}` : "",
    `Objective: ${item.title}\n${item.brief}`,
    item.scope.length ? `In scope:\n${item.scope.map(line => `- ${line}`).join("\n")}` : "",
    item.exclusions.length ? `Out of scope:\n${item.exclusions.map(line => `- ${line}`).join("\n")}` : "",
    `Current stage: ${step.title}\n${step.prompt}`,
    item.criteria.length ? `Objective acceptance criteria:\n${item.criteria.map(criterion => `- ${criterion.text}${criterion.required ? " (required)" : " (optional)"}`).join("\n")}` : "",
    step.criteria.length ? `Stage acceptance criteria:\n${step.criteria.map(criterion => `- ${criterion.text}${criterion.required ? " (required)" : " (optional)"}`).join("\n")}` : "",
    context,
  ].filter(Boolean).join("\n\n");
}

const frozenInput = newJobInputSchema.extend({
  mode: z.literal("cli"), sandbox: z.enum(["readOnly", "workspaceWrite"]),
  attachments: z.array(z.never()).max(0).optional(),
}).strict();
export const windowsRunFrozenSchema = z.object({
  project: windowsProjectProfileSchema,
  item: windowsWorkItemContentSchema,
  inputs: z.array(frozenInput).min(1).max(WORKBENCH_LIMITS.steps),
  dependencies: z.array(z.array(z.number().int().min(0).max(11)).max(11)).min(1).max(12),
  context: z.object({ ids: uniqueIds(10), prompt: z.string().max(700000), fingerprint: digest }).strict(),
}).strict();
export type WindowsRunFrozen = z.infer<typeof windowsRunFrozenSchema>;

export const windowsGateApprovalSchema = z.object({
  stepId: id, requestId: id, note: z.string().trim().min(1).max(4000), at: time,
  controlRevision: revision.default(0),
}).strict();
export const windowsObservedControlSchema = z.array(z.object({ jobId: id, revision }).strict()).min(1).max(12);
export type WindowsObservedControl = z.infer<typeof windowsObservedControlSchema>;
export const windowsWorkRunSchema = z.object({
  id, requestId: id, fingerprint: digest, workItemRevision: revision, projectRevision: revision,
  createdAt: time,
  state: z.enum(["admitting", "ready", "active", "paused", "attention", "awaiting-review", "accepted", "cancelled"]),
  frozen: windowsRunFrozenSchema,
  jobs: z.array(z.object({ stepId: id, jobId: id }).strict()).max(12),
  gateApprovals: z.array(windowsGateApprovalSchema).max(300).default([]),
  admissionIssue: z.string().max(2000).optional(), startedAt: time.optional(), acceptedAt: time.optional(),
  startRequestId: id.optional(), pausedAt: time.optional(),
  control: z.object({ requestId: id, action: z.enum(["start", "pause"]), at: time, observed: windowsObservedControlSchema }).strict().optional(),
}).strict();
export type WindowsWorkRun = z.infer<typeof windowsWorkRunSchema>;

export const windowsReviewCriterionSchema = z.object({
  criterionId: id, outcome: z.enum(["accepted", "failed", "unverified"]),
  evidence: z.object({ jobId: id.optional(), deliveryReportId: id.optional(), deliveryRevision: revision.optional(), vaultId: id.optional(), checkpointId: id.optional() }).strict().optional(),
}).strict();
export const windowsReviewDecisionSchema = z.object({
  id, runId: id, stepId: id.optional(), outcome: z.enum(["accept", "request-changes", "reject"]),
  note: z.string().trim().min(1).max(8000), criteria: z.array(windowsReviewCriterionSchema).max(30),
  evidenceFingerprint: digest, createdAt: time,
  verificationEvidence: z.array(z.object({ id, sha256: digest }).strict()).max(20).default([]),
  deliveryEvidence: deliveryReportSchema.optional(),
}).strict();
export type WindowsReviewDecision = z.infer<typeof windowsReviewDecisionSchema>;
export const windowsDecisionRecordSchema = z.object({
  id, runId: id.optional(), title: z.string().trim().min(1).max(160), detail: z.string().trim().min(1).max(12000), createdAt: time,
}).strict();
export type WindowsDecisionRecord = z.infer<typeof windowsDecisionRecordSchema>;

export const windowsWorkItemSchema = windowsWorkItemContentSchema.extend({
  id, revision, runs: z.array(windowsWorkRunSchema).max(WORKBENCH_LIMITS.runs),
  reviews: z.array(windowsReviewDecisionSchema).max(WORKBENCH_LIMITS.reviews),
  decisions: z.array(windowsDecisionRecordSchema).max(WORKBENCH_LIMITS.decisions),
  archivedAt: time.optional(), createdAt: time, updatedAt: time,
}).strict();
export type WindowsWorkItem = z.infer<typeof windowsWorkItemSchema>;

export const windowsWorkItemVersionSchema = z.object({
  id, itemId: id, revision, at: time, command: z.string().max(80),
  content: windowsWorkItemContentSchema, archivedAt: time.optional(),
}).strict();
export type WindowsWorkItemVersion = z.infer<typeof windowsWorkItemVersionSchema>;
export const windowsCommandReceiptSchema = z.object({
  requestId: id, command: z.string().max(80), fingerprint: digest, targetId: id, resultId: id.optional(),
  resultRevision: revision, createdAt: time,
}).strict();
export type WindowsCommandReceipt = z.infer<typeof windowsCommandReceiptSchema>;
export const windowsWorkbenchStateSchema = z.object({
  schemaVersion: z.literal(1), revision,
  projects: z.array(windowsProjectProfileSchema).max(WORKBENCH_LIMITS.projects),
  items: z.array(windowsWorkItemSchema).max(WORKBENCH_LIMITS.items),
  versions: z.array(windowsWorkItemVersionSchema).max(WORKBENCH_LIMITS.versions),
  receipts: z.array(windowsCommandReceiptSchema).max(WORKBENCH_LIMITS.receipts),
  migratedLegacy: z.boolean(), updatedAt: time,
}).strict();
export type WindowsWorkbenchState = z.infer<typeof windowsWorkbenchStateSchema>;

/** Persisted on Jobs, not entrusted to renderer state or a cached run view. */
export interface WindowsPlanBinding {
  version: 1;
  requestId: string;
  fingerprint: string;
  index: number;
  total: number;
  stepId: string;
  workItemId: string;
  runId: string;
  dependencies: number[];
  gate: "automatic" | "approval-before-start";
  approved?: { requestId: string; at: number };
  released?: { requestId: string; at: number };
  limit: number;
  controlReceipts?: Array<{ requestId: string; action: "start" | "pause" | "cancel"; at: number }>;
}
export interface WindowsPlanAdmission {
  workItemId: string; runId: string; stepIds: string[];
  gates: Array<"automatic" | "approval-before-start">;
  limit: number; priority: "high" | "normal" | "low";
}
export const windowsPlanAdmissionSchema = z.object({
  workItemId: id, runId: id, stepIds: uniqueIds(12).min(1),
  gates: z.array(z.enum(["automatic", "approval-before-start"])).min(1).max(12),
  limit: z.number().int().min(1).max(8), priority: z.enum(["high", "normal", "low"]),
}).strict();
export const windowsPlanBindingSchema = z.object({
  version: z.literal(1), requestId: id, fingerprint: digest, index: z.number().int().min(0).max(11), total: z.number().int().min(1).max(12),
  stepId: id, workItemId: id, runId: id, dependencies: z.array(z.number().int().min(0).max(11)).max(11),
  gate: z.enum(["automatic", "approval-before-start"]),
  approved: z.object({ requestId: id, at: time }).strict().optional(),
  released: z.object({ requestId: id, at: time }).strict().optional(),
  limit: z.number().int().min(1).max(8),
  controlReceipts: z.array(z.object({ requestId: id, action: z.enum(["start", "pause", "cancel"]), at: time }).strict()).max(1000).optional(),
}).strict();

const mutation = { requestId: id, expectedRevision: revision };
export const windowsProjectCreateSchema = z.object({ ...mutation, project: windowsProjectContentSchema }).strict();
// Zod 4 applies an inner default even through .partial(). Patch schemas must
// remove creation defaults, otherwise editing a title silently resets scope,
// acceptance criteria, context packs and execution permissions.
const windowsExecutionPatchSchema = z.object({
  model: windowsExecutionDefaultsSchema.shape.model.removeDefault().optional(),
  effort: windowsExecutionDefaultsSchema.shape.effort.removeDefault().optional(),
  bucket: windowsExecutionDefaultsSchema.shape.bucket.removeDefault().optional(),
  sandbox: windowsExecutionDefaultsSchema.shape.sandbox.removeDefault().optional(),
  approvalPolicy: windowsExecutionDefaultsSchema.shape.approvalPolicy.removeDefault().optional(),
  maxConcurrency: windowsExecutionDefaultsSchema.shape.maxConcurrency.removeDefault().optional(),
}).strict();
export const windowsProjectPatchSchema = z.object({ ...mutation, id, patch: z.object({
  name: windowsProjectContentSchema.shape.name.optional(),
  description: windowsProjectContentSchema.shape.description.removeDefault().optional(),
  instructions: windowsProjectContentSchema.shape.instructions.removeDefault().optional(),
  defaults: windowsExecutionPatchSchema.optional(),
}).strict(), archived: z.boolean().optional() }).strict();
export const windowsProjectRelocateSchema = z.object({ ...mutation, id, cwd: z.string().min(1).max(32700) }).strict();
export const windowsWorkItemCreateSchema = z.object({ ...mutation, item: windowsWorkItemContentSchema }).strict();
export const windowsWorkItemPatchSchema = z.object({ ...mutation, id, patch: z.object({
  title: windowsWorkItemContentSchema.shape.title.optional(), brief: windowsWorkItemContentSchema.shape.brief.optional(),
  scope: windowsWorkItemContentSchema.shape.scope.removeDefault().optional(), exclusions: windowsWorkItemContentSchema.shape.exclusions.removeDefault().optional(),
  criteria: windowsWorkItemContentSchema.shape.criteria.removeDefault().optional(), steps: windowsWorkItemContentSchema.shape.steps.optional(),
  contextPackIds: windowsWorkItemContentSchema.shape.contextPackIds.removeDefault().optional(),
  priority: windowsWorkItemContentSchema.shape.priority.removeDefault().optional(), dueAt: time.nullable().optional(),
}).strict() }).strict();
export const windowsWorkItemArchiveSchema = z.object({ ...mutation, id, archived: z.boolean() }).strict();
export const windowsPrepareRunSchema = z.object({ ...mutation, id, expectedProjectRevision: revision.optional(), expectedFreezeFingerprint: digest.optional() }).strict();
export const windowsRunCommandSchema = z.object({ ...mutation, id, runId: id, expectedEvidenceFingerprint: digest.optional(), expectedControl: windowsObservedControlSchema.optional() }).strict();
export const windowsGateApproveSchema = windowsRunCommandSchema.extend({ stepId: id, note: z.string().trim().min(1).max(4000) }).strict();
export const windowsReviewSubmitSchema = windowsRunCommandSchema.extend({
  stepId: id.optional(), outcome: z.enum(["accept", "request-changes", "reject"]),
  note: z.string().trim().min(1).max(8000), criteria: z.array(windowsReviewCriterionSchema).max(30), evidenceFingerprint: digest,
  verificationEvidence: z.array(z.object({ id, sha256: digest }).strict()).max(20).default([]),
}).strict();
export const windowsDecisionAddSchema = z.object({ ...mutation, id, runId: id.optional(), title: z.string().trim().min(1).max(160), detail: z.string().trim().min(1).max(12000) }).strict();

export interface WindowsRunJobView {
  stepId: string; jobId: string; title: string; state: JobState | "missing";
  evidenceFingerprint: string;
  gate: "automatic" | "approval-before-start"; approved: boolean; released: boolean;
  recoveryRequired: boolean; issue?: string; delivery?: DeliveryReport;
  controlRevision?: number;
}
export interface WindowsRunBlocker {
  code: "admission" | "missing-job" | "gate" | "recovery" | "delivery" | "stale-evidence" | "archived" | "runtime";
  message: string; stepId?: string;
}
export interface WindowsRunView {
  itemId: string; runId: string; state: WindowsWorkRun["state"]; jobs: WindowsRunJobView[];
  blockers: WindowsRunBlocker[]; evidenceFingerprint: string;
  allowed: { start: boolean; pause: boolean; review: boolean; retryAdmission: boolean; approve: string[] };
}
export interface WindowsWorkbenchView {
  schemaVersion: 1; revision: number; projects: WindowsProjectProfile[]; items: WindowsWorkItem[];
  runViews: WindowsRunView[]; updatedAt: number; issue?: string;
}
export interface WindowsWorkItemView {
  item: WindowsWorkItem; project: WindowsProjectProfile; runs: WindowsRunView[]; issue?: string;
}

/** Scheduling metadata does not change what was executed or accepted. */
export function windowsWorkExecutionContent(value: WindowsWorkItemContent): Omit<WindowsWorkItemContent, "priority" | "dueAt"> {
  const { projectId, title, brief, scope, exclusions, criteria, steps, contextPackIds } = value;
  const { priority: _priority, dueAt: _dueAt, ...content } = windowsWorkItemContentSchema.parse({ projectId, title, brief, scope, exclusions, criteria, steps, contextPackIds });
  return content;
}
