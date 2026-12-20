import { z } from "zod";
import { vaultPathSchema } from "./vault";
import type { WindowsPackageEntry, WindowsPackageManifest, WindowsPackagePreview, WindowsPackagesView } from "./windows-packages";
const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/), revision = z.number().int().nonnegative(), time = z.number().finite().nonnegative();
export const FEEDBACK_LIMITS = { documentBytes: 2 * 1024 * 1024, stateBytes: 32 * 1024 * 1024, packageBytes: 256 * 1024 * 1024, responses: 200, entries: 100, decisions: 2000, receipts: 4000 } as const;
export const feedbackTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("overall") }).strict(), z.object({ kind: z.literal("criterion"), id }).strict(),
  z.object({ kind: z.literal("artifact"), path: vaultPathSchema }).strict(), z.object({ kind: z.literal("question"), id }).strict(),
]);
export type FeedbackTarget = z.infer<typeof feedbackTargetSchema>;
export const feedbackPayloadSchema = z.object({
  format: z.literal("codex-relay-external-review"), version: z.literal(1), id, fingerprint: digest, createdAt: time,
  language: z.enum(["zh-CN", "zh-TW", "en", "ja"]), title: z.string().trim().min(1).max(200),
  delivery: z.object({ id, manifestSha256: digest, projectId: id, projectName: z.string().max(120), workId: id, workTitle: z.string().max(160), runId: id, runFingerprint: digest, acceptedAt: time }).strict(),
  brief: z.string().max(24000),
  criteria: z.array(z.object({ id, text: z.string().max(1000), kind: z.enum(["manual", "delivery"]), required: z.boolean(), stepId: id.optional(), stepTitle: z.string().max(160).optional() }).strict()).max(390),
  artifacts: z.array(z.object({ path: vaultPathSchema, relative: z.string().max(2000), bytes: z.number().int().nonnegative(), sha256: digest, stepId: id.optional() }).strict()).max(400),
  questions: z.array(z.object({ id, text: z.string().trim().min(1).max(2000) }).strict()).max(12),
}).strict().superRefine((value, ctx) => {
  if (new Set(value.criteria.map(row => row.id)).size !== value.criteria.length || new Set(value.questions.map(row => row.id)).size !== value.questions.length || new Set(value.artifacts.map(row => row.path.toLowerCase())).size !== value.artifacts.length)
    ctx.addIssue({ code: "custom", message: "外部审阅条件或文件身份重复" });
});
export type FeedbackPayload = z.infer<typeof feedbackPayloadSchema>;
export const feedbackDocumentSchema = z.object({
  format: z.literal("codex-relay-review-feedback"), version: z.literal(1), id, reviewId: id, requestFingerprint: digest,
  deliveryId: id, deliveryManifestSha256: digest, reviewer: z.string().trim().min(1).max(160), submittedAt: time,
  entries: z.array(z.object({ id, target: feedbackTargetSchema, verdict: z.enum(["accept", "request-changes", "question"]), comment: z.string().trim().min(1).max(8000) }).strict()).min(1).max(FEEDBACK_LIMITS.entries),
}).strict().superRefine((value, ctx) => { if (new Set(value.entries.map(row => row.id)).size !== value.entries.length) ctx.addIssue({ code: "custom", message: "外部反馈条目身份重复" }); });
export type FeedbackDocument = z.infer<typeof feedbackDocumentSchema>;
export const feedbackResponseSchema = z.object({ id, packageId: id, manifestSha256: digest, projectId: id, workId: id, runId: id, receivedAt: time, document: feedbackDocumentSchema, rawText: z.string().max(FEEDBACK_LIMITS.documentBytes), rawSha256: digest, fingerprint: digest }).strict();
export type FeedbackResponse = z.infer<typeof feedbackResponseSchema>;
export const feedbackDecisionSchema = z.object({ id, requestId: id, responseId: id, entryId: id, revision: revision.refine(value => value > 0), responseFingerprint: digest, decision: z.enum(["adopt", "decline", "clarify"]), note: z.string().trim().min(1).max(8000), createdAt: time }).strict();
export type FeedbackDecision = z.infer<typeof feedbackDecisionSchema>;
export const feedbackStateSchema = z.object({ version: z.literal(1), revision, responses: z.array(feedbackResponseSchema).max(FEEDBACK_LIMITS.responses), decisions: z.array(feedbackDecisionSchema).max(FEEDBACK_LIMITS.decisions), receipts: z.array(z.object({ requestId: id, kind: z.enum(["import", "decision"]), fingerprint: digest, resultId: id, resultFingerprint: digest }).strict()).max(FEEDBACK_LIMITS.receipts) }).strict();
export type FeedbackState = z.infer<typeof feedbackStateSchema>;
export const feedbackRequestInputSchema = z.object({ deliveryId: id, manifestSha256: digest, title: z.string().trim().min(1).max(200), questions: z.array(z.string().trim().min(1).max(2000)).max(12), language: z.enum(["zh-CN", "zh-TW", "en", "ja"]).default("zh-CN") }).strict();
export const feedbackCaptureInputSchema = z.object({ requestId: id, expectedRevision: revision, previewId: id, fingerprint: digest }).strict();
export const feedbackImportInputSchema = feedbackCaptureInputSchema;
export const feedbackDecideInputSchema = z.object({ requestId: id, expectedRevision: revision, responseId: id, entryId: id, responseFingerprint: digest, decision: feedbackDecisionSchema.shape.decision, note: feedbackDecisionSchema.shape.note }).strict();
export interface FeedbackLocalSource { state: "matching-plan" | "changed-plan" | "unavailable"; checkedAt: number; issue?: string; }
export interface FeedbackDetail { entry: WindowsPackageEntry; manifest: WindowsPackageManifest; payload: FeedbackPayload; localSource: FeedbackLocalSource; }
export interface FeedbackIntakePreview { id: string; fingerprint: string; expiresAt: number; rawSha256: string; packageId: string; manifestSha256: string; payload: FeedbackPayload; document: FeedbackDocument; duplicateResponseId?: string; localSource: FeedbackLocalSource; }
export interface FeedbackView extends FeedbackState { packages: WindowsPackagesView; issue?: string; }
export type FeedbackRequestPreview = WindowsPackagePreview;
