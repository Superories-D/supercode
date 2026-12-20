import { z } from "zod";
import { windowsPrepareRunSchema, windowsRunCommandSchema, windowsRunFrozenSchema, windowsObservedControlSchema, type WindowsRunView } from "./windows-workbench";

const id = z.string().uuid(), revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1), time = z.number().finite().nonnegative(), digest = z.string().regex(/^[a-f0-9]{64}$/);
export const WORK_BATCH_LIMITS = { members: 25, records: 200, bytes: 64 * 1024 * 1024, previewMs: 10 * 60_000 } as const;
export const workBatchSelectionSchema = z.object({ projectId: id, workIds: z.array(id).min(1).max(WORK_BATCH_LIMITS.members).refine(ids => new Set(ids).size === ids.length), mode: z.enum(["prepare", "start"]) }).strict();
export const workBatchEntrySchema = z.object({
  workId: id, itemRevision: revision, title: z.string().max(160), originalRunId: id.optional(), originalRunFingerprint: digest.optional(), evidenceFingerprint: digest.optional(), observed: windowsObservedControlSchema.optional(),
  action: z.enum(["prepare", "start", "reuse", "skip"]), frozen: windowsRunFrozenSchema, freezeFingerprint: digest,
  blockers: z.array(z.string().max(2000)).max(25),
}).strict();
export type WorkBatchEntry = z.infer<typeof workBatchEntrySchema>;
export interface WorkBatchPreview {
  id: string; createdAt: number; expiresAt: number; revision: number; projectId: string; projectRevision: number; projectName: string;
  mode: "prepare" | "start"; entries: WorkBatchEntry[]; fingerprint: string;
}
const workBatchMemberSchema = workBatchEntrySchema.extend({
  command: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("prepare"), input: windowsPrepareRunSchema }).strict(),
    z.object({ kind: z.literal("start"), input: windowsRunCommandSchema }).strict(),
  ]).optional(),
  state: z.enum(["pending", "attention", "applied", "handed-off"]), resultRunId: id.optional(), jobIds: z.array(id).max(12).default([]),
  handoff: z.object({ requestId: id, fingerprint: digest, note: z.string().trim().min(1).max(4000), at: time }).strict().optional(),
  finishedAt: time.optional(), issue: z.string().max(2000).optional(),
}).strict();
export type WorkBatchMember = z.infer<typeof workBatchMemberSchema>;
export const workBatchSchema = z.object({
  id, requestId: id, commandFingerprint: digest, sourceFingerprint: digest, previewId: id, projectId: id, projectRevision: revision, projectName: z.string().max(120),
  mode: z.enum(["prepare", "start"]), createdAt: time, updatedAt: time, members: z.array(workBatchMemberSchema).min(1).max(WORK_BATCH_LIMITS.members),
}).strict();
export type WorkBatch = z.infer<typeof workBatchSchema>;
export const workBatchesStateSchema = z.object({ version: z.literal(1), revision, batches: z.array(workBatchSchema).max(WORK_BATCH_LIMITS.records) }).strict();
export type WorkBatchesState = z.infer<typeof workBatchesStateSchema>;
export interface WorkBatchesView extends WorkBatchesState {
  issue?: string;
  runtime: Array<{ batchId: string; workId: string; runId?: string; state: WindowsRunView["state"] | "unprepared" | "missing" }>;
}
export const workBatchApplySchema = z.object({ previewId: id, requestId: id, expectedRevision: revision }).strict();
export const workBatchRetrySchema = z.object({ batchId: id, expectedRevision: revision, memberIds: z.array(id).min(1).max(WORK_BATCH_LIMITS.members).refine(ids => new Set(ids).size === ids.length).optional() }).strict();
export const workBatchHandoffSchema = z.object({ batchId: id, workId: id, requestId: id, expectedRevision: revision, note: z.string().trim().min(1).max(4000) }).strict();
