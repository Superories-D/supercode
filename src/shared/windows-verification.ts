import { z } from "zod";

const uuid = z.string().uuid();
const time = z.number().finite().nonnegative();
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const relativeSourcePath = z.string().min(1).max(2000).refine(value =>
  !/^[\\/]|^[a-z]:|[\x00-\x1f:]/i.test(value) && value.split(/[\\/]/).every(part =>
    !!part && ![".", "..", ".git"].includes(part.toLowerCase()) && !/[. ]$/.test(part) &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)), "验收源文件必须使用项目内的相对路径");

/** Programs are explicit executable files with individual arguments; never a shell command. */
export const verificationRecipeInputSchema = z.object({
  name: z.string().trim().min(1).max(160),
  executable: z.string().min(1).max(32700).refine(value => !/[\x00-\x1f]/.test(value), "程序路径无效"),
  args: z.array(z.string().max(8192).refine(value => !value.includes("\0"), "参数不能包含空字符")).max(128)
    .refine(values => values.reduce((n, value) => n + value.length + 3, 0) <= 30000, "程序参数超过 Windows 长度限制"),
  cwd: z.string().min(1).max(32700).refine(value => !/[\x00-\x1f]/.test(value), "项目目录无效"),
  expectedExitCode: z.number().int().min(-2147483648).max(4294967295),
  timeoutMs: z.number().int().min(1000).max(3600000),
  sourcePaths: z.array(relativeSourcePath).max(60).default([]),
}).strict();
export type VerificationRecipeInput = z.infer<typeof verificationRecipeInputSchema>;
export const verificationRecipeSchema = verificationRecipeInputSchema.extend({
  id: uuid, revision: z.number().int().positive(), createdAt: time, updatedAt: time,
}).strict();
export type VerificationRecipe = z.infer<typeof verificationRecipeSchema>;
export const verificationRecipesSchema = z.object({version: z.literal(1), revision: z.number().int().nonnegative(), recipes: z.array(verificationRecipeSchema).max(100)}).strict();
export type VerificationRecipes = z.infer<typeof verificationRecipesSchema>;
export const verificationAssociationSchema = z.object({
  workId: uuid, runId: uuid.optional(), sourceFingerprint: sha256.optional(),
  /** Optional precise child-attempt provenance, validated by the existing association adapter. */
  team: z.object({
    jobId: uuid, taskId: z.string().min(1).max(120), revision: z.number().int().positive(),
    attemptId: z.string().min(1).max(120),
  }).strict().optional(),
}).strict();
export type VerificationAssociation = z.infer<typeof verificationAssociationSchema>;
export const verificationSourceSchema = z.object({
  fingerprint: sha256, observedAt: time,
  files: z.array(z.object({path: relativeSourcePath, bytes: z.number().int().nonnegative().safe(), sha256}).strict()).max(60),
}).strict();
export type VerificationSource = z.infer<typeof verificationSourceSchema>;
export const verificationStreamSchema = z.object({
  bytes: z.number().int().nonnegative().safe(), sha256,
  head: z.string().max(32768), tail: z.string().max(32768), truncated: z.boolean(),
}).strict();
export type VerificationStream = z.infer<typeof verificationStreamSchema>;
export const verificationStatusSchema = z.enum(["starting", "running", "stopping", "passed", "failed", "cancelled", "timedOut", "interrupted", "recoveryRequired"]);
export type VerificationStatus = z.infer<typeof verificationStatusSchema>;
export const verificationRecordSchema = z.object({
  version: z.literal(1), id: uuid, previewId: uuid, requestFingerprint: sha256,
  recipe: verificationRecipeInputSchema, association: verificationAssociationSchema.optional(),
  executableSha256: sha256, executableBytes: z.number().int().nonnegative().safe(),
  source: verificationSourceSchema,
  sourceAfter: z.object({status: z.enum(["current", "changed", "untracked", "unverified"]), fingerprint: sha256.optional(), issue: z.string().max(4000).optional()}).strict().optional(),
  status: verificationStatusSchema, createdAt: time, startedAt: time.optional(), finishedAt: time.optional(),
  exitCode: z.number().int().nullable().optional(), signal: z.string().max(100).nullable().optional(),
  timedOut: z.boolean(), cancelled: z.boolean(), outputComplete: z.boolean(),
  stdout: verificationStreamSchema, stderr: verificationStreamSchema,
  issue: z.string().max(4000).optional(), evidenceSha256: sha256.optional(),
}).strict();
export type VerificationRecord = z.infer<typeof verificationRecordSchema>;
export interface VerificationPreview {
  id: string; createdAt: number; expiresAt: number; fingerprint: string;
  recipe: VerificationRecipeInput; association?: VerificationAssociation;
  executableSha256: string; executableBytes: number; source: VerificationSource;
}
export type VerificationSummary = Omit<VerificationRecord, "stdout" | "stderr"> & {
  stdoutBytes: number; stderrBytes: number; integrity: "pending" | "valid" | "invalid";
};
export interface VerificationView {
  available: boolean; recipes: VerificationRecipes; runs: VerificationSummary[];
  activeId?: string; issues: string[]; maxRuns: number;
  dispatchReady: boolean; recoveryDomains: {id: string; directory: string; issue: string}[];
}
export interface VerificationComparison {
  id: string; checkedAt: number; status: "current" | "changed" | "untracked" | "unverified";
  before: string; after?: string; changedPaths: string[]; issue?: string; associationCurrent?: boolean; executableCurrent?: boolean;
}
export const verificationPreviewInputSchema = z.object({recipe: verificationRecipeInputSchema, association: verificationAssociationSchema.optional()}).strict();
export const verificationIdentitySchema = z.object({id: uuid}).strict();
export const verificationEvidenceInputSchema = z.object({id: uuid, evidenceSha256: sha256}).strict();
export function verificationFinished(status: VerificationStatus) {
  return ["passed", "failed", "cancelled", "timedOut", "interrupted"].includes(status);
}
export function verificationOutput(stream: VerificationStream) {
  return stream.truncated ? `${stream.head}\n\n[… output truncated; ${stream.bytes} bytes observed …]\n\n${stream.tail}` : stream.head + stream.tail;
}
export const verificationStatusLabels: Record<VerificationStatus, string> = {
  starting: "正在准备验收", running: "正在运行验收", stopping: "正在停止验收", passed: "退出码符合预期",
  failed: "验收程序失败", cancelled: "验收已取消", timedOut: "验收已超时", interrupted: "验收已中断", recoveryRequired: "验收需要恢复确认",
};
