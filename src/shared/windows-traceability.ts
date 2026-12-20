import { z } from "zod";
import { windowsCriterionSchema } from "./windows-workbench";
import { deliveryFindingSchema } from "./delivery";
const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/), revision = z.number().int().nonnegative(), time = z.number().finite().nonnegative();
export const traceLinkSchema = z.object({ criterionId: id, stepIds: z.array(id).max(12).refine(values => new Set(values).size === values.length, "验收责任阶段不能重复") }).strict();
export const traceMappingSchema = z.object({ id, itemId: id, planFingerprint: digest, links: z.array(traceLinkSchema).max(30), createdAt: time }).strict();
export type TraceMapping = z.infer<typeof traceMappingSchema>;
export const traceReportSchema = z.object({ id, itemId: id, projectId: id, runId: id.optional(), checkedAt: time, planFingerprint: digest, fingerprint: digest, sourceFingerprint: digest,
  mappingId: id.optional(), mappingCurrent: z.boolean(), currentGoalMatches: z.boolean(),
  rows: z.array(z.object({ key: z.string().max(100), criterion: windowsCriterionSchema, stepId: id.optional(), ownerIds: z.array(id).max(12),
    human: z.enum(["accepted", "failed", "unverified", "stale"]), reviewId: id.optional(), reviewedAt: time.optional(), finding: deliveryFindingSchema.optional(), findingChanged: z.literal(true).optional(),
    stageStates: z.array(z.object({ stepId: id, title: z.string().max(120), state: z.string().max(40) }).strict()).max(12),
  }).strict()).max(390),
  gaps: z.array(z.object({ key: z.string().max(120), code: z.enum(["unmapped", "unverified", "failed", "stale", "empty"]), text: z.string().max(2000) }).strict()).max(1200),
  orphanStepIds: z.array(id).max(12),
}).strict();
export type TraceReport = z.infer<typeof traceReportSchema>;
export const traceAuditSchema = z.object({ id, requestId: id, itemId: id, createdAt: time, note: z.string().trim().min(1).max(8000), report: traceReportSchema }).strict();
export const traceStateSchema = z.object({ version: z.literal(1), revision, mappings: z.array(traceMappingSchema).max(2000), audits: z.array(traceAuditSchema).max(500), receipts: z.array(z.object({ requestId: id, fingerprint: digest, resultId: id }).strict()).max(4000) }).strict();
export type TraceState = z.infer<typeof traceStateSchema>;
export const traceMapInputSchema = z.object({ requestId: id, expectedRevision: revision, itemId: id, runId: id.optional(), planFingerprint: digest, links: z.array(traceLinkSchema).max(30) }).strict();
export type TraceMapInput = z.infer<typeof traceMapInputSchema>;
export const traceAuditInputSchema = z.object({ requestId: id, expectedRevision: revision, reportId: id, note: z.string().trim().min(1).max(8000) }).strict();
export type TraceAuditInput = z.infer<typeof traceAuditInputSchema>;
