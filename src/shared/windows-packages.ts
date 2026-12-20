import { z } from "zod";
import { vaultPathSchema, vaultExportAttemptSchema, type VaultProgress } from "./vault";
const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/), time = z.number().finite().nonnegative();
export const packageFileSchema = z.object({path: vaultPathSchema, bytes: z.number().int().nonnegative().max(1024 * 1024 * 1024), sha256: digest}).strict();
export type WindowsPackageFile = z.infer<typeof packageFileSchema>;
export const packageManifestSchema = z.object({format: z.literal("codex-relay-sealed-package"), version: z.literal(1), kind: z.enum(["milestone", "project-backup", "external-review"]),
  id, projectId: id, ownerId: id, title: z.string().min(1).max(200), createdAt: time, payload: z.json(), files: z.array(packageFileSchema).max(2000), totalBytes: z.number().int().nonnegative().max(1024 * 1024 * 1024),
}).strict().superRefine((value, context) => {
  if (value.totalBytes !== value.files.reduce((sum, file) => sum + file.bytes, 0) || new Set(value.files.map(file => file.path.toLowerCase())).size !== value.files.length || value.files.some(file => ["manifest.json", "SHA256SUMS.txt", "README.md"].some(name => name.toLowerCase() === file.path.toLowerCase()))) context.addIssue({code: "custom", message: "封存包文件清单存在冲突或总量不一致"});
});
export type WindowsPackageManifest = z.infer<typeof packageManifestSchema>;
export const packageEntrySchema = z.object({id, requestId: id, intentFingerprint: digest, projectId: id, ownerId: id, title: z.string().min(1).max(200), createdAt: time,
  status: z.enum(["copying", "ready", "failed", "interrupted"]), manifestSha256: digest, files: z.array(packageFileSchema).min(3).max(2003), totalBytes: z.number().int().nonnegative(),
  issue: z.string().max(4000).optional(), verification: z.object({at: time, valid: z.boolean(), issue: z.string().max(4000).optional()}).strict().optional(),
}).strict();
export type WindowsPackageEntry = z.infer<typeof packageEntrySchema>;
export const packageExportSchema = z.object({requestId: id, intentFingerprint: digest, packageId: id, previewId: id, fingerprint: digest, destination: z.string().min(1).max(32700), createdAt: time,
  finishedAt: time.optional(), state: z.enum(["packing", "publishing", "ready", "failed", "interrupted"]), bytes: z.number().int().nonnegative().safe().optional(), sha256: digest.optional(), files: z.number().int().min(3).max(2003).optional(),
  temporary: vaultExportAttemptSchema.shape.temporary, issue: z.string().max(4000).optional(),
}).strict();
export type WindowsPackageExport = z.infer<typeof packageExportSchema>;
export const packageStateSchema = z.object({version: z.literal(1), revision: z.number().int().nonnegative(), entries: z.array(packageEntrySchema).max(500), exports: z.array(packageExportSchema).max(2000)}).strict().superRefine((state, context) => {
  if (new Set(state.entries.map(value => value.id)).size !== state.entries.length || new Set(state.entries.map(value => value.requestId)).size !== state.entries.length || new Set(state.exports.map(value => value.requestId)).size !== state.exports.length || state.exports.some(value => !state.entries.some(entry => entry.id === value.packageId))) context.addIssue({code: "custom", message: "封存包身份或持久回执关联无效"});
});
export type WindowsPackageState = z.infer<typeof packageStateSchema>;
export interface WindowsPackagePreview {id: string; fingerprint: string; expiresAt: number; manifest: WindowsPackageManifest}
export interface WindowsPackageExportPreview {id: string; packageId: string; fingerprint: string; expiresAt: number; manifestSha256: string; fileName: string; files: WindowsPackageFile[]; totalBytes: number}
export interface WindowsPackagesView {revision: number; entries: WindowsPackageEntry[]; exports: WindowsPackageExport[]; issue?: string; active?: {id: string; kind: "capture" | "verify" | "export"}; progress?: VaultProgress}
