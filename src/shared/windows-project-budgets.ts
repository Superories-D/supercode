import { z } from "zod";
import type { Job } from "./types";
const id = z.string().uuid(), revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1), time = z.number().finite().nonnegative(), count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1), digest = z.string().regex(/^[a-f0-9]{64}$/);
export const projectBudgetRulesSchema = z.object({ enabled: z.boolean(), capacity: z.number().int().min(1).max(8), maxAttempts: z.number().int().min(1).max(100000).optional(), maxReportedTokens: z.number().int().min(1).max(1e12).optional(), unknownTokens: z.enum(["block", "allow"]) }).strict();
export type ProjectBudgetRules = z.infer<typeof projectBudgetRulesSchema>;
export const projectBudgetPolicySchema = z.object({ projectId: id, revision, projectRevision: revision, name: z.string().max(120), roots: z.array(z.string().min(1).max(32700)).min(1).max(20), rules: projectBudgetRulesSchema, periodId: id, createdAt: time, updatedAt: time }).strict();
export type ProjectBudgetPolicy = z.infer<typeof projectBudgetPolicySchema>;
const usageSchema = z.object({ jobId: id, baseline: count, baselineKnown: z.boolean(), last: count, reported: count, unreliable: z.boolean(), observedAt: time.optional() }).strict();
export const projectBudgetPeriodSchema = z.object({ id, projectId: id, startedAt: time, endedAt: time.optional(), note: z.string().max(4000), usage: z.array(usageSchema).max(10000) }).strict();
export type ProjectBudgetPeriod = z.infer<typeof projectBudgetPeriodSchema>;
export const projectBudgetAttemptSchema = z.object({ id, admissionId: id, projectId: id, periodId: id, policyRevision: revision, jobId: id, runId: id.optional(), title: z.string().max(200), cwd: z.string().max(32700), reservedAt: time, startedAt: time.optional(), finishedAt: time.optional(), outcome: z.string().max(80).optional(), tokenReported: z.boolean(), idleConfirmed: z.boolean().default(false), overrideId: id.optional() }).strict();
export type ProjectBudgetAttempt = z.infer<typeof projectBudgetAttemptSchema>;
export const projectBudgetOverrideSchema = z.object({ id, projectId: id, jobId: id, policyRevision: revision, createdAt: time, expiresAt: time, reason: z.string().trim().min(1).max(4000), codes: z.array(z.enum(["attempts", "tokens", "unmeasured"])).min(1).max(3), usedBy: id.optional() }).strict();
export type ProjectBudgetOverride = z.infer<typeof projectBudgetOverrideSchema>;
export const projectBudgetsStateSchema = z.object({ version: z.literal(1), revision,
  policies: z.array(projectBudgetPolicySchema).max(100), periods: z.array(projectBudgetPeriodSchema).max(1000), attempts: z.array(projectBudgetAttemptSchema).max(10000), overrides: z.array(projectBudgetOverrideSchema).max(2000),
  audits: z.array(z.object({ id, projectId: id, at: time, kind: z.enum(["rules", "period", "reconcile", "override"]), note: z.string().max(4000), rules: projectBudgetRulesSchema.optional(), periodId: id.optional(), overrideId: id.optional() }).strict()).max(4000),
  receipts: z.array(z.object({ requestId: id, fingerprint: digest, kind: z.enum(["save", "period", "reconcile", "override"]), targetId: id }).strict()).max(4000),
}).strict();
export type ProjectBudgetsState = z.infer<typeof projectBudgetsStateSchema>;
export interface ProjectBudgetMetric { projectId: string; periodId: string; attempts: number; confirmedStarts: number; unconfirmedStarts: number; openReservations: number; reportedTokens: number; unmeasuredAttempts: number; resetCounters: number; active: number }
export type ProjectBudgetGateCode = "unavailable" | "capacity" | "attempts" | "tokens" | "unmeasured";
export interface ProjectBudgetGate { projectId: string; code: ProjectBudgetGateCode; message: string }
export interface ProjectBudgetsView extends ProjectBudgetsState { metrics: ProjectBudgetMetric[]; gates: Array<{ jobId: string; title: string; reasons: ProjectBudgetGate[] }>; issue?: string }
export interface ProjectBudgetPreview { id: string; expiresAt: number; revision: number; projectId: string; projectRevision: number; name: string; cwd: string; rules: ProjectBudgetRules; current?: ProjectBudgetMetric; affected: Array<{ jobId: string; title: string; codes: ProjectBudgetGateCode[] }> }
export const projectBudgetPreviewSchema = z.object({ projectId: id, rules: projectBudgetRulesSchema }).strict();
export const projectBudgetSaveSchema = z.object({ previewId: id, requestId: id, expectedRevision: revision, note: z.string().trim().min(1).max(4000) }).strict();
export const projectBudgetPeriodCommandSchema = z.object({ projectId: id, requestId: id, expectedRevision: revision, note: z.string().trim().min(1).max(4000), acknowledgeUnknown: z.boolean() }).strict();
export const projectBudgetOverrideCommandSchema = z.object({ projectId: id, jobId: id, requestId: id, expectedRevision: revision, policyRevision: revision, reason: z.string().trim().min(1).max(4000), minutes: z.number().int().min(1).max(60) }).strict();
export interface WindowsBudgetHooks {
  /** Revalidate an existing open admission without counting its own slot twice. */
  gate: (job: Job, active: Job[], existingAdmissionId?: string) => ProjectBudgetGate[];
  /** Stable UUID retries return the existing open admission without charging again. */
  reserve: (job: Job, active: Job[], stableAdmissionId?: string, baseline?: {cumulativeTokens?: number; reliable: boolean}) => Promise<string | undefined>;
  started: (admissionId: string) => Promise<void>;
  /** Optional trusted ledger observation joins native counters across session changes. */
  usage: (admissionId: string, job: Job, observation?: {cumulativeTokens?: number; reliable: boolean}) => Promise<void>;
  finished: (admissionId: string, outcome: string, idleConfirmed: boolean) => Promise<void>;
}
