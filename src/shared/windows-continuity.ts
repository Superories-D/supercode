import { z } from "zod";
import { windowsWorkLocationSchema } from "./windows-workviews";
import { knowledgeSaveInputSchema } from "./windows-context";

const id = z.string().uuid(), revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1), time = z.number().finite().nonnegative();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const title = z.string().trim().min(1).max(160), text = z.string().max(24000), line = z.string().trim().min(1).max(2000);
const ids = (max: number) => z.array(id).max(max).refine(values => new Set(values).size === values.length, "身份引用重复");
export const continuityMutation = { requestId: id, expectedRevision: revision };

export const continuitySelectionSchema = z.object({ projectId: id, itemId: id, runId: id.optional(), decisionIds: ids(20), workDecisionIds: ids(20) }).strict();
export type ContinuitySelection = z.infer<typeof continuitySelectionSchema>;
export const continuityDecisionSnapshotSchema = z.object({ id, revision: revision.optional(), title, body: text, status: z.string().max(40), fingerprint: digest, source: z.enum(["registry", "work"]) }).strict();
export const continuityFrameSchema = z.object({
  selection: continuitySelectionSchema,
  project: z.object({ id, revision, name: z.string().max(120), cwd: z.string().max(32700), archivedAt: time.optional() }).strict(),
  work: z.object({ id, revision, title, executionFingerprint: digest, scope: z.array(line).max(30), priority: z.enum(["high", "normal", "low"]), dueAt: time.optional(), archivedAt: time.optional() }).strict(),
  latestRunId: id.optional(),
  run: z.object({ id, state: z.string().max(40), evidenceFingerprint: digest.optional(), frozenFingerprint: digest, workItemRevision: revision,
    jobs: z.array(z.object({ id, stepId: id, title: z.string().max(160), state: z.string().max(40), controlRevision: revision, recoveryRequired: z.boolean(), stopIntent: z.enum(["pause", "cancel"]).optional(), issue: z.string().max(2000).optional() }).strict()).max(12),
    blockers: z.array(z.object({ code: z.string().max(40), message: z.string().max(2000), stepId: id.optional() }).strict()).max(200),
  }).strict().optional(),
  approvals: z.array(z.object({ id: z.string().max(500), jobId: id, reviewId: z.string().max(500).optional(), historyId: z.string().max(500).optional(), kind: z.string().max(40), responsePending: z.boolean() }).strict()).max(200),
  decisions: z.array(continuityDecisionSnapshotSchema).max(40),
  capturedAt: time, fingerprint: digest,
}).strict();
export type ContinuityFrame = z.infer<typeof continuityFrameSchema>;
export const handoffNotesSchema = z.object({ title, summary: z.string().trim().min(1).max(12000), nextSteps: z.array(line).min(1).max(20), blockersNote: z.string().max(8000) }).strict();
export type HandoffNotes = z.infer<typeof handoffNotesSchema>;
export const workHandoffSchema = handoffNotesSchema.extend({
  id, revision, projectId: id, itemId: id, frame: continuityFrameSchema, createdAt: time,
  acknowledgements: z.array(z.object({ id, at: time, fingerprint: digest, note: z.string().trim().min(1).max(8000), differences: z.array(z.string().max(1000)).max(200), location: windowsWorkLocationSchema }).strict()).max(100),
  archivedAt: time.optional(),
}).strict();
export type WorkHandoff = z.infer<typeof workHandoffSchema>;
export interface HandoffCheck { id: string; checkedAt: number; available: boolean; current?: ContinuityFrame; fingerprint: string; differences: string[]; issues: string[]; location?: z.infer<typeof windowsWorkLocationSchema>; }
export const handoffPreviewSchema = z.object({ source: continuitySelectionSchema }).strict();
export const handoffCreateSchema = z.object({ ...continuityMutation, source: continuitySelectionSchema, fingerprint: digest, notes: handoffNotesSchema }).strict();
export const handoffCheckSchema = z.object({ id }).strict();
export const handoffConfirmSchema = z.object({ ...continuityMutation, id, fingerprint: digest, note: z.string().trim().min(1).max(8000) }).strict();
export const handoffArchiveSchema = z.object({ ...continuityMutation, id, archived: z.boolean() }).strict();

export const decisionOptionSchema = z.object({ id, title: z.string().trim().min(1).max(160), benefits: z.string().max(4000), risks: z.string().max(4000) }).strict();
export const decisionActionSchema = z.object({ id, text: line, itemId: id.optional(), done: z.boolean() }).strict();
export const decisionSourceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("work"), itemId: id, runId: id.optional() }).strict(),
  z.object({ kind: z.literal("handoff"), handoffId: id }).strict(),
]);
export const decisionContentSchema = z.object({
  projectId: id, title, question: z.string().trim().min(1).max(12000), context: text,
  options: z.array(decisionOptionSchema).min(2).max(12), selectedOptionId: id.optional(),
  rationale: z.string().max(12000), status: z.enum(["open", "decided", "retired"]),
  affectedItemIds: ids(50), reviewDueAt: time.optional(), nextActions: z.array(decisionActionSchema).max(30),
  sources: z.array(decisionSourceSchema).max(30),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.options.map(option => option.id)).size !== value.options.length || new Set(value.nextActions.map(action => action.id)).size !== value.nextActions.length) ctx.addIssue({ code: "custom", message: "选项或行动身份重复" });
  if (value.selectedOptionId && !value.options.some(option => option.id === value.selectedOptionId)) ctx.addIssue({ code: "custom", message: "已选方案不在候选方案中" });
  if (value.status === "decided" && (!value.selectedOptionId || !value.rationale.trim())) ctx.addIssue({ code: "custom", message: "确定决策前需要选择方案并填写理由" });
  if (new Set(value.sources.map(source => JSON.stringify(source))).size !== value.sources.length) ctx.addIssue({ code: "custom", message: "决策来源重复" });
});
export type DecisionContent = z.infer<typeof decisionContentSchema>;
export const decisionImpactSchema = z.object({ itemId: id, title: z.string().max(160), revision: revision.optional(), executionFingerprint: digest.optional(), runId: id.optional(), state: z.string().max(40), archived: z.boolean(), missing: z.boolean() }).strict();
export type DecisionImpact = z.infer<typeof decisionImpactSchema>;
export const decisionReviewSchema = z.object({ id, at: time, outcome: z.enum(["affirm", "reopen", "retire"]), note: z.string().trim().min(1).max(8000), fingerprint: digest, impact: z.array(decisionImpactSchema).max(50), decisionRevision: revision }).strict();
export const decisionSourceSnapshotSchema = z.object({ key: z.string().max(160), label: z.string().max(160), available: z.boolean(), fingerprint: digest.optional() }).strict();
export const decisionRecordSchema = z.object({
  id, revision, content: decisionContentSchema, createdAt: time, updatedAt: time,
  baseline: z.array(decisionImpactSchema).max(50), sourceBaseline: z.array(decisionSourceSnapshotSchema).max(30).default([]), reviews: z.array(decisionReviewSchema).max(100), archivedAt: time.optional(),
}).strict();
export type DecisionRecord = z.infer<typeof decisionRecordSchema>;
export interface DecisionCheck { id: string; revision: number; checkedAt: number; fingerprint: string; impact: (DecisionImpact & { changed: boolean })[]; sources: (z.infer<typeof decisionSourceSnapshotSchema> & { changed: boolean })[]; issues: string[]; }
export const decisionSaveSchema = z.object({ ...continuityMutation, id: id.optional(), decisionRevision: revision.optional(), decision: decisionContentSchema }).strict();
export const decisionCheckSchema = z.object({ id }).strict();
export const decisionReviewInputSchema = z.object({ ...continuityMutation, id, fingerprint: digest, outcome: z.enum(["affirm", "reopen", "retire"]), note: z.string().trim().min(1).max(8000) }).strict();
export const decisionArchiveSchema = z.object({ ...continuityMutation, id, archived: z.boolean() }).strict();
export const decisionPublishSchema = z.object({ ...continuityMutation, id, decisionRevision: revision }).strict();
export const decisionPublicationReconcileSchema = z.object({ ...continuityMutation, publicationId: id, abandonIfMissing: z.boolean() }).strict();
export const decisionPublicationSchema = z.object({
  id, requestId: id, fingerprint: digest, decisionId: id, decisionRevision: revision, createdAt: time,
  input: knowledgeSaveInputSchema, state: z.enum(["pending", "published", "abandoned"]), noteId: id.optional(), noteRevision: revision.optional(), issue: z.string().max(2000).optional(),
}).strict();
export type DecisionPublication = z.infer<typeof decisionPublicationSchema>;
export const continuityStateSchema = z.object({
  schemaVersion: z.literal(1), revision,
  handoffs: z.array(workHandoffSchema).max(500), decisions: z.array(decisionRecordSchema).max(500),
  versions: z.array(z.object({ id, decisionId: id, revision, content: decisionContentSchema, at: time }).strict()).max(4000),
  publications: z.array(decisionPublicationSchema).max(1000),
  receipts: z.array(z.object({ requestId: id, command: z.string().max(100), fingerprint: digest, resultId: id }).strict()).max(10000),
}).strict().superRefine((state, ctx) => {
  for (const values of [state.handoffs, state.decisions, state.versions, state.publications]) if (new Set(values.map(value => value.id)).size !== values.length) ctx.addIssue({ code: "custom", message: "交接与决策身份重复" });
  if (new Set(state.receipts.map(value => value.requestId)).size !== state.receipts.length) ctx.addIssue({ code: "custom", message: "交接与决策收据重复" });
});
export type ContinuityState = z.infer<typeof continuityStateSchema>;
export interface ContinuityView extends Omit<ContinuityState, "receipts" | "versions"> { issue?: string; resultId?: string; }
export const continuityReadSchema = z.object({ projectId: id.optional() }).strict();
export const decisionHistorySchema = z.object({ id }).strict();
