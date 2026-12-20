import { z } from "zod";
import { windowsWorkItemContentSchema, type WindowsWorkItemContent } from "./windows-workbench";

const id = z.string().uuid(), revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1);
const time = z.number().finite().min(0), digest = z.string().regex(/^[a-f0-9]{64}$/);
const verification = z.object({ id, sha256: digest }).strict();
const uniqueIds = z.array(id).min(1).max(100).refine(values => new Set(values).size === values.length);
export const externalReviewReferenceSchema = z.object({ responseId: id, responseFingerprint: digest, entryIds: uniqueIds, decisionIds: uniqueIds }).strict().refine(value => value.entryIds.length === value.decisionIds.length, "外部反馈条目与决定数量不一致");
export type ExternalReviewReference = z.infer<typeof externalReviewReferenceSchema>;
export const comparisonReviewReferenceSchema = z.object({ conclusionId: id, comparisonFingerprint: digest }).strict();
export type ComparisonReviewReference = z.infer<typeof comparisonReviewReferenceSchema>;
export const deliveryReviewReferenceSchema = z.object({ deliveryId: id, manifestSha256: digest }).strict();
export type DeliveryReviewReference = z.infer<typeof deliveryReviewReferenceSchema>;
export const WORK_ACTION_LIMITS = { records: 1500, handoffs: 1000, bytes: 32 * 1024 * 1024, previewMs: 15 * 60_000 } as const;

export const workSourceJobSchema = z.object({
  id, title: z.string().max(200), cwd: z.string().max(32700), state: z.string().max(80),
  updatedAt: time, fingerprint: digest, completionRevision: revision.optional(),
}).strict();
export type WorkSourceJob = z.infer<typeof workSourceJobSchema>;
export const workActionSourceSchema = z.object({
  projectId: id, projectRevision: revision,
  workId: id.optional(), workRevision: revision.optional(), runId: id.optional(), runFingerprint: digest.optional(),
  versionId: id.optional(), versionRevision: revision.optional(), reviewId: id.optional(), verification: verification.optional(),
  externalReview: externalReviewReferenceSchema.optional(), comparisonReview: comparisonReviewReferenceSchema.optional(), deliveryReview: deliveryReviewReferenceSchema.optional(), reviewRepair: z.string().min(1).max(12000).optional(),
  jobs: z.array(workSourceJobSchema).max(12),
  purpose: z.string().trim().min(1).max(12000),
  retainedSteps: z.array(id).max(12).default([]), rerunSteps: z.array(id).max(12).default([]),
}).strict().superRefine((value, context) => { const count = [value.externalReview, value.comparisonReview, value.deliveryReview].filter(Boolean).length; if (count > 1 || !!count !== !!value.reviewRepair) context.addIssue({ code: "custom", message: "返工审阅来源与固定修复依据不一致" }); });
export type WorkActionSource = z.infer<typeof workActionSourceSchema>;
export interface WorkFieldDifference { path: string; kind: "added" | "removed" | "changed"; before: string; after: string }
export interface WorkActionPreview {
  id: string; kind: "adopt" | "rework" | "restore"; createdAt: number; expiresAt: number;
  actionRevision: number; expectedRevision: number; source: WorkActionSource;
  proposed: WindowsWorkItemContent; changes: WorkFieldDifference[]; fingerprint: string;
  blockers: string[];
}
export const workActionIntentSchema = z.object({
  id, kind: z.enum(["adopt", "rework", "restore"]), fingerprint: digest, previewId: id,
  source: workActionSourceSchema, proposal: windowsWorkItemContentSchema,
  before: windowsWorkItemContentSchema.optional(), expectedRevision: revision, commandId: id,
  state: z.enum(["pending", "applied", "dismissed"]), itemId: id.optional(), resultRevision: revision.optional(),
  createdAt: time, finishedAt: time.optional(), issue: z.string().max(2000).optional(),
}).strict();
export type WorkActionIntent = z.infer<typeof workActionIntentSchema>;

export const projectCloseBlockerSchema = z.object({
  id: z.string().min(1).max(240), severity: z.enum(["hard", "conditional"]),
  code: z.enum(["unfinished-run", "missing-task", "new-plan", "unexecuted-goal", "unaccepted-work", "legacy-active", "legacy-unreviewed", "pending-action"]),
  title: z.string().max(200), detail: z.string().max(2000), workId: id.optional(), runId: id.optional(), jobId: id.optional(),
}).strict();
export type ProjectCloseBlocker = z.infer<typeof projectCloseBlockerSchema>;
export const projectCloseSummarySchema = z.object({
  projectId: id, projectRevision: revision, workbenchRevision: revision,
  projectName: z.string().max(120), cwd: z.string().max(32700), fingerprint: digest,
  work: z.array(z.object({ id, title: z.string().max(160), revision, state: z.string().max(80), archived: z.boolean(), runId: id.optional(), currentPlan: z.boolean() }).strict()).max(200),
  jobs: z.array(workSourceJobSchema).max(1000), blockers: z.array(projectCloseBlockerSchema).max(2000),
}).strict();
export type ProjectCloseSummary = z.infer<typeof projectCloseSummarySchema>;
export interface ProjectClosePreview extends ProjectCloseSummary { id: string; createdAt: number; expiresAt: number; actionRevision: number }
export const projectHandoffSchema = z.object({
  id, projectId: id, requestId: id, commandFingerprint: digest, at: time,
  kind: z.enum(["close", "reopen"]), status: z.enum(["complete", "conditional", "open"]),
  note: z.string().trim().min(1).max(12000),
  conditions: z.array(z.object({ blockerId: z.string().min(1).max(240), note: z.string().trim().min(1).max(2000) }).strict()).max(2000),
  snapshot: projectCloseSummarySchema.optional(), previousId: id.optional(),
}).strict();
export type ProjectHandoff = z.infer<typeof projectHandoffSchema>;
export const workActionsStateSchema = z.object({
  version: z.literal(1), revision,
  intents: z.array(workActionIntentSchema).max(WORK_ACTION_LIMITS.records),
  handoffs: z.array(projectHandoffSchema).max(WORK_ACTION_LIMITS.handoffs),
}).strict();
export type WorkActionsState = z.infer<typeof workActionsStateSchema>;
export interface WorkActionsView extends WorkActionsState {
  issue?: string;
  projectStates: Array<{ projectId: string; state: "open" | "closed"; handoffId: string; status: ProjectHandoff["status"]; at: number }>;
}
export const adoptWorkPreviewSchema = z.object({
  projectId: id, jobIds: z.array(id).min(1).max(12).refine(ids => new Set(ids).size === ids.length),
  title: z.string().trim().min(1).max(160), purpose: z.string().trim().min(1).max(12000),
  includeOriginal: z.boolean().default(true),
}).strict();
export const reworkPreviewSchema = z.object({
  workId: id, runId: id, stepIds: z.array(id).min(1).max(12).refine(ids => new Set(ids).size === ids.length),
  reason: z.string().trim().min(1).max(12000), verification: verification.optional(),
  externalReview: externalReviewReferenceSchema.optional(), comparisonReview: comparisonReviewReferenceSchema.optional(), deliveryReview: deliveryReviewReferenceSchema.optional(),
}).strict().refine(value => [value.externalReview, value.comparisonReview, value.deliveryReview].filter(Boolean).length <= 1, "一次返工只能选择一种审阅来源");
export const restoreWorkPreviewSchema = z.object({ workId: id, versionId: id }).strict();
export const applyWorkActionSchema = z.object({ previewId: id, requestId: id, expectedRevision: revision }).strict();
export const discardWorkActionSchema = z.object({ id, expectedRevision: revision }).strict();
export const closeProjectSchema = z.object({
  previewId: id, requestId: id, expectedRevision: revision, note: z.string().trim().min(1).max(12000),
  conditions: z.array(z.object({ blockerId: z.string().min(1).max(240), note: z.string().trim().min(1).max(2000) }).strict()).max(2000),
}).strict();
export const reopenProjectSchema = z.object({ projectId: id, requestId: id, expectedRevision: revision, note: z.string().trim().min(1).max(12000) }).strict();

/** Stable-ID arrays are compared by identity; reordering is recorded separately. */
export function workPlanDifferences(before: unknown, after: unknown): WorkFieldDifference[] {
  const result: WorkFieldDifference[] = [];
  const display = (value: unknown) => value === undefined ? "" : typeof value === "string" ? value : JSON.stringify(value, null, 2);
  const record = (path: string, a: unknown, b: unknown) => result.push({ path, kind: a === undefined ? "added" : b === undefined ? "removed" : "changed", before: display(a), after: display(b) });
  const walk = (a: unknown, b: unknown, path: string) => {
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    if (Array.isArray(a) && Array.isArray(b) && [...a, ...b].every(value => value && typeof value === "object" && typeof value.id === "string")) {
      const left = new Map(a.map(value => [value.id, value])), right = new Map(b.map(value => [value.id, value]));
      if (a.map(value => value.id).join() !== b.map(value => value.id).join()) record(`${path}/order`, a.map(value => value.id), b.map(value => value.id));
      for (const key of new Set([...left.keys(), ...right.keys()])) walk(left.get(key), right.get(key), `${path}/${key}`);
    } else if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
      const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) walk(left[key], right[key], path ? `${path}/${key}` : key);
    } else record(path || "plan", a, b);
  };
  walk(before, after, ""); return result;
}
