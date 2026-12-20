import { z } from "zod";
import type { ExternalReviewReference, ComparisonReviewReference, DeliveryReviewReference } from "./windows-work-actions";
const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/), count = z.number().int().nonnegative(), time = z.number().finite().nonnegative();
export const comparisonSideSchema = z.object({ runId: id, createdAt: time, title: z.string().max(160), state: z.string().max(40), fingerprint: digest, evidenceFingerprint: digest,
  projectRevision: count, workItemRevision: count, stepIds: z.array(id).max(12), contextFingerprint: digest,
  jobs: z.array(z.object({ stepId: id, jobId: id.optional(), title: z.string().max(120), state: z.string().max(40), tokenTotal: count.optional(), durationMs: time.optional(), issue: z.string().max(4000).optional(), delivery: z.enum(["passed", "failed", "unverified"]).optional() }).strict()).max(12),
  reportedTokens: count, jobsWithoutUsage: count, completedStageMs: time, jobsWithoutDuration: count,
}).strict();
export const runComparisonSchema = z.object({ id, itemId: id, projectId: id, checkedAt: time, fingerprint: digest, sourceFingerprint: digest, left: comparisonSideSchema, right: comparisonSideSchema,
  rows: z.array(z.object({ key: z.string().max(200), label: z.string().max(300), kind: z.enum(["goal", "project", "context", "stage", "criterion", "evidence"]), state: z.enum(["added", "removed", "changed", "same"]), stepId: id.optional(), before: z.string().max(64000), after: z.string().max(64000), beforeHash: digest, afterHash: digest, shortened: z.boolean() }).strict()).max(500),
}).strict();
export type RunComparison = z.infer<typeof runComparisonSchema>;
export const runComparisonConclusionSchema = z.object({ id, requestId: id, itemId: id, createdAt: time, decision: z.enum(["continue-right", "retain-left", "investigate", "rework"]), note: z.string().trim().min(1).max(8000), comparison: runComparisonSchema }).strict();
export type RunComparisonConclusion = z.infer<typeof runComparisonConclusionSchema>;
export const runComparisonsStateSchema = z.object({ version: z.literal(1), revision: count, conclusions: z.array(runComparisonConclusionSchema).max(300), receipts: z.array(z.object({ requestId: id, fingerprint: digest, resultId: id }).strict()).max(1000) }).strict();
export type RunComparisonsState = z.infer<typeof runComparisonsStateSchema>;
export const runComparisonInputSchema = z.object({ itemId: id, leftRunId: id, rightRunId: id }).strict().refine(value => value.leftRunId !== value.rightRunId, "请选择两个不同的历史运行");
export const runConclusionInputSchema = z.object({ requestId: id, expectedRevision: count, comparisonId: id, decision: runComparisonConclusionSchema.shape.decision, note: z.string().trim().min(1).max(8000) }).strict();
export type RunConclusionInput = z.infer<typeof runConclusionInputSchema>;
export interface WorkReworkIntent { requestId: string; workId: string; runId: string; stepIds: string[]; reason: string; externalReview?: ExternalReviewReference; comparisonReview?: ComparisonReviewReference; deliveryReview?: DeliveryReviewReference; }
