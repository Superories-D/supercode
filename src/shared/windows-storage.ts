import { z } from "zod";
import { vaultPathSchema } from "./vault";

const id = z.string().uuid();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const timestamp = z.number().finite().nonnegative();
export const STORAGE_LIMITS = { files: 4000, bytes: 1024 * 1024 * 1024, objects: 500, batch: 20, receipts: 200, minimumAgeMs: 24 * 60 * 60 * 1000 } as const;
export const storageFileSchema = z.object({ path: vaultPathSchema, bytes: z.number().int().nonnegative(), sha256: digest }).strict();
export type WindowsStorageFile = z.infer<typeof storageFileSchema>;
export const storageObjectSchema = z.object({
  id, path: vaultPathSchema, kind: z.enum(["directory", "file"]), bytes: z.number().int().nonnegative(),
  modifiedAt: timestamp, files: z.array(storageFileSchema).max(STORAGE_LIMITS.files),
  directories: z.array(vaultPathSchema).max(STORAGE_LIMITS.files), fingerprint: digest,
}).strict().superRefine((value, ctx) => {
  const paths = [...value.files.map(row => row.path), ...value.directories].map(row => row.toLowerCase());
  const files = new Set(value.files.map(row => row.path.toLowerCase()));
  if (value.bytes !== value.files.reduce((sum, row) => sum + row.bytes, 0) || value.bytes > STORAGE_LIMITS.bytes ||
    paths.length > STORAGE_LIMITS.files || new Set(paths).size !== paths.length ||
    paths.some(name => name.split("/").slice(0, -1).some((_, index, parts) => files.has(parts.slice(0, index + 1).join("/")))) ||
    value.kind === "file" && (value.files.length !== 1 || value.files[0].path !== "payload" || value.directories.length !== 0))
    ctx.addIssue({ code: "custom", message: "空间对象清单不完整或包含重复路径" });
});
export type WindowsStorageObject = z.infer<typeof storageObjectSchema>;
export interface WindowsStorageProtection { path: string; reason: string; bytes?: number }
export interface WindowsStorageScan {
  id: string; createdAt: number; expiresAt: number; fingerprint: string; ownerFingerprint: string;
  candidates: WindowsStorageObject[]; protected: WindowsStorageProtection[]; issues: string[];
  freeBytes?: number; candidateBytes: number;
}
export interface WindowsStoragePreview {
  id: string; fingerprint: string; expiresAt: number; scanFingerprint: string; ownerFingerprint: string;
  objects: WindowsStorageObject[]; bytes: number;
}
export const storageReceiptSchema = z.object({
  id, requestId: id, intentFingerprint: digest, createdAt: timestamp, finishedAt: timestamp.optional(),
  state: z.enum(["moving", "quarantined", "restoring", "restored", "purging", "purged", "blocked"]),
  objects: z.array(storageObjectSchema).min(1).max(STORAGE_LIMITS.batch),
  moved: z.array(id).max(STORAGE_LIMITS.batch), restored: z.array(id).max(STORAGE_LIMITS.batch),
  undoRequestId: id.optional(), purgeRequestId: id.optional(), purgeFingerprint: digest.optional(),
  issue: z.string().max(4000).optional(),
}).strict().superRefine((value, ctx) => {
  const identities = new Set(value.objects.map(row => row.id));
  if (identities.size !== value.objects.length || new Set(value.objects.map(row => row.path.toLowerCase())).size !== value.objects.length ||
    value.moved.some(identity => !identities.has(identity)) || value.restored.some(identity => !identities.has(identity)) ||
    new Set(value.moved).size !== value.moved.length || new Set(value.restored).size !== value.restored.length) ctx.addIssue({ code: "custom", message: "空间回收回执身份不一致" });
});
export type WindowsStorageReceipt = z.infer<typeof storageReceiptSchema>;
export const storageStateSchema = z.object({ version: z.literal(1), revision: z.number().int().nonnegative(), receipts: z.array(storageReceiptSchema).max(STORAGE_LIMITS.receipts) }).strict().superRefine((value, ctx) => {
  if (new Set(value.receipts.map(row => row.id)).size !== value.receipts.length || new Set(value.receipts.map(row => row.requestId)).size !== value.receipts.length) ctx.addIssue({ code: "custom", message: "空间回收请求身份重复" });
});
export type WindowsStorageState = z.infer<typeof storageStateSchema>;
export interface WindowsStoragePurgePreview { id: string; receiptId: string; fingerprint: string; expiresAt: number; bytes: number; files: number; paths: string[] }
export interface WindowsStorageView {
  revision: number; receipts: WindowsStorageReceipt[]; scan?: WindowsStorageScan; issue?: string;
  active?: { id: string; kind: "scan" | "quarantine" | "restore" | "purge"; path?: string };
}
