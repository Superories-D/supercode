import { z } from "zod";
import { contextPath } from "./windows-context";
import { windowsProjectProfileSchema, windowsWorkItemContentSchema, windowsWorkItemCreateSchema } from "./windows-workbench";
import type { ProjectAssessment } from "./windows-project-assessment";

const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/), revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1), time = z.number().finite().nonnegative();
export const blueprintKindSchema = z.enum(["feature", "stabilize", "release", "inspect"]);
export type BlueprintKind = z.infer<typeof blueprintKindSchema>;
export const blueprintInputSchema = z.object({
  projectId: id, kind: blueprintKindSchema, title: z.string().trim().min(1).max(160), outcome: z.string().trim().min(1).max(12000),
  constraints: z.array(z.string().trim().min(1).max(1000)).max(20).default([]),
  paths: z.array(contextPath.refine(value => value.length <= 1000, "起步方案的单个产物路径不能超过 1000 个字符").refine(value => value.split(/[/\\]/).every(part => part.length <= 255), "Windows 产物路径的每级名称不能超过 255 个字符")).max(12).default([]),
  language: z.enum(["zh-CN", "zh-TW", "en", "ja"]).default("zh-CN"),
}).strict();
export type BlueprintInput = z.infer<typeof blueprintInputSchema>;
export const blueprintFactsSchema = z.object({
  directory: z.string().min(1).max(32700), directoryReady: z.boolean(), writeReady: z.boolean(),
  manifests: z.array(z.object({ path: z.string().min(1).max(2000), bytes: z.number().int().nonnegative().max(512 * 1024), sha256: digest }).strict()).max(16),
  scripts: z.array(z.object({ name: z.string().min(1).max(100), command: z.string().max(8000), source: z.string().max(2000) }).strict()).max(50),
  git: z.object({ root: z.string().min(1).max(32700), branch: z.string().max(2000), head: z.string().max(200).optional(), staged: revision, unstaged: revision, untracked: revision, conflicts: revision, statusFingerprint: digest }).strict().optional(),
}).strict();
export const blueprintSourceSchema = z.object({ project: windowsProjectProfileSchema, facts: blueprintFactsSchema,
  observed: z.object({ checkedAt: time, cliReady: z.boolean(), enabledAccounts: revision, eligibleAccounts: revision }).strict(),
}).strict();
export type BlueprintSource = z.infer<typeof blueprintSourceSchema>;
export interface BlueprintRecommendation { kind: BlueprintKind; available: boolean; recommended: boolean; reasons: string[]; }
export interface BlueprintInspection { project: z.infer<typeof windowsProjectProfileSchema>; assessment: ProjectAssessment; source: BlueprintSource; sourceFingerprint: string; recommendations: BlueprintRecommendation[]; }
export const blueprintPreviewSchema = z.object({ id, createdAt: time, expiresAt: time, input: blueprintInputSchema, source: blueprintSourceSchema, sourceFingerprint: digest,
  item: windowsWorkItemContentSchema, fingerprint: digest, notes: z.array(z.string().min(1).max(2000)).max(20),
}).strict();
export type BlueprintPreview = z.infer<typeof blueprintPreviewSchema>;
export const blueprintIntentSchema = z.object({
  id, requestId: id, createdAt: time, updatedAt: time, preview: blueprintPreviewSchema,
  command: windowsWorkItemCreateSchema, state: z.enum(["pending", "attention", "created", "discarded"]),
  itemId: id.optional(), issue: z.string().max(2000).optional(), discardedAt: time.optional(), discardNote: z.string().min(1).max(4000).optional(),
}).strict();
export type BlueprintIntent = z.infer<typeof blueprintIntentSchema>;
export const blueprintStateSchema = z.object({ version: z.literal(1), revision, intents: z.array(blueprintIntentSchema).max(200),
  receipts: z.array(z.object({ requestId: id, kind: z.enum(["apply", "discard"]), fingerprint: digest, intentId: id }).strict()).max(1000),
}).strict();
export type BlueprintState = z.infer<typeof blueprintStateSchema>;
export type BlueprintsView = BlueprintState & { issue?: string };
export interface BlueprintResult { intentId: string; itemId?: string; view: BlueprintsView; }
export const blueprintReadSchema = z.object({ projectId: id.optional() }).strict();
export const blueprintInspectSchema = z.object({ projectId: id }).strict();
export const blueprintApplySchema = z.object({ previewId: id, requestId: id, expectedRevision: revision }).strict();
export const blueprintRetrySchema = z.object({ intentId: id, expectedRevision: revision }).strict();
export const blueprintDiscardSchema = z.object({ intentId: id, requestId: id, expectedRevision: revision, note: z.string().trim().min(1).max(4000) }).strict();
