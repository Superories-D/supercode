import { z } from "zod";
import { deliveryReportSchema } from "./delivery";
import { contextPath } from "./windows-context";
import { windowsCriterionSchema, windowsPlanStepSchema, windowsReviewDecisionSchema } from "./windows-workbench";
import { vaultExportAttemptSchema, vaultPathSchema, type VaultProgress } from "./vault";

const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/), at = z.number().finite().nonnegative();
const revision = z.number().int().nonnegative();
const bytes = z.number().int().min(0).max(1024 * 1024 * 1024);
export const DELIVERY_LIMITS = {versions: 500, receipts: 2000, artifacts: 400, bytes: 1024 * 1024 * 1024, fileBytes: 256 * 1024 * 1024, manifestBytes: 8 * 1024 * 1024} as const;
export const windowsDeliveryArtifactSchema = z.object({
  key: z.string().min(1).max(4200), scope: z.enum(["goal", "stage"]), stepId: id.optional(), jobId: id.optional(),
  relative: contextPath, path: vaultPathSchema.refine(value => value.startsWith("artifacts/")), bytes, sha256: digest,
  checkIndices: z.array(z.number().int().min(0).max(29)).min(1).max(30),
}).strict();
export type WindowsDeliveryArtifact = z.infer<typeof windowsDeliveryArtifactSchema>;
const evidence = z.object({scope: z.enum(["goal", "stage"]), stepId: id.optional(), jobId: id.optional(), report: deliveryReportSchema}).strict();
const sourceFile = z.object({path: contextPath, bytes, sha256: digest}).strict();
const verification = z.object({
  id, evidenceSha256: digest, executableName: z.string().max(1000), executableSha256: digest, sourceFingerprint: digest,
  source: z.array(sourceFile).max(60), expectedExitCode: z.number().int(), exitCode: z.number().int(),
  timedOut: z.literal(false), cancelled: z.literal(false), outputComplete: z.literal(true),
  startedAt: at.optional(), finishedAt: at,
  stdout: z.object({bytes: z.number().int().nonnegative(), sha256: digest}).strict(),
  stderr: z.object({bytes: z.number().int().nonnegative(), sha256: digest}).strict(),
}).strict();
export const windowsDeliveryManifestSchema = z.object({
  format: z.literal("codex-relay-accepted-delivery"), version: z.literal(1), id, title: z.string().trim().min(1).max(200), sealedAt: at,
  project: z.object({id, name: z.string().max(120)}).strict(),
  work: z.object({id, title: z.string().max(160), brief: z.string().max(24000), scope: z.array(z.string()).max(30), exclusions: z.array(z.string()).max(30),
    criteria: z.array(windowsCriterionSchema).max(30), steps: z.array(windowsPlanStepSchema).min(1).max(12)}).strict(),
  run: z.object({id, fingerprint: digest, workItemRevision: revision, projectRevision: revision, createdAt: at, acceptedAt: at, evidenceFingerprint: digest}).strict(),
  acceptance: windowsReviewDecisionSchema,
  stageAcceptance: z.array(windowsReviewDecisionSchema).max(12),
  criteriaEvidence: z.array(evidence).max(13),
  context: z.object({fingerprint: digest, packs: z.array(z.object({
    id, title: z.string().max(160), fingerprint: digest, files: z.array(sourceFile).max(30),
    notes: z.array(z.object({id, title: z.string().max(160), kind: z.string().max(40), revision, bodySha256: digest}).strict()).max(30),
  }).strict()).max(10)}).strict(),
  verification: z.array(verification).max(20), artifacts: z.array(windowsDeliveryArtifactSchema).min(1).max(DELIVERY_LIMITS.artifacts), totalBytes: bytes,
}).strict().superRefine((manifest, ctx) => {
  if (manifest.acceptance.runId !== manifest.run.id || manifest.acceptance.stepId || manifest.acceptance.outcome !== "accept" || manifest.acceptance.evidenceFingerprint !== manifest.run.evidenceFingerprint)
    ctx.addIssue({code: "custom", message: "交付版本缺少本轮目标的人工接受依据"});
  const names = new Set<string>(), keys = new Set<string>(); let total = 0;
  for (const artifact of manifest.artifacts) {
    const name = artifact.path.toLowerCase(); total += artifact.bytes;
    if (names.has(name) || keys.has(artifact.key)) ctx.addIssue({code: "custom", message: "交付产物身份或路径重复"});
    names.add(name); keys.add(artifact.key);
    const report = manifest.criteriaEvidence.find(item => item.scope === artifact.scope && item.stepId === artifact.stepId && item.jobId === artifact.jobId)?.report;
    if (!report || artifact.checkIndices.some(index => {
      const finding = report.findings[index];
      return !finding || finding.status !== "passed" || finding.sha256 !== artifact.sha256 || finding.bytes !== artifact.bytes ||
        finding.check.path.replaceAll("\\", "/").toLowerCase() !== artifact.relative.toLowerCase();
    })) ctx.addIssue({code: "custom", message: "交付产物与接受时的完整文件证据不一致"});
  }
  if (total !== manifest.totalBytes) ctx.addIssue({code: "custom", message: "交付版本总字节数不一致"});
  for (const item of manifest.criteriaEvidence) if (item.report.status !== "passed" || item.report.findings.some((finding, index) => finding.status !== "passed" || !manifest.artifacts.some(artifact => artifact.scope === item.scope && artifact.stepId === item.stepId && artifact.jobId === item.jobId && artifact.checkIndices.includes(index))))
    ctx.addIssue({code: "custom", message: "交付版本未覆盖全部接受的文件检查"});
});
export type WindowsDeliveryManifest = z.infer<typeof windowsDeliveryManifestSchema>;
const storedFile = z.object({path: vaultPathSchema, bytes, sha256: digest}).strict();
export const windowsDeliveryEntrySchema = z.object({
  id, requestId: id, projectId: id, workId: id, runId: id, title: z.string().max(200), createdAt: at, sealedAt: at.optional(),
  status: z.enum(["copying", "ready", "failed", "interrupted"]), totalBytes: bytes, artifactCount: z.number().int().min(1).max(DELIVERY_LIMITS.artifacts),
  manifestSha256: digest, metadata: z.array(storedFile).min(1).max(5), issue: z.string().max(4000).optional(),
  verification: z.object({at, valid: z.boolean(), issue: z.string().max(4000).optional()}).strict().optional(),
}).strict();
export type WindowsDeliveryEntry = z.infer<typeof windowsDeliveryEntrySchema>;
export const windowsDeliveryExportSchema = z.object({
  requestId: id, intentFingerprint: digest, deliveryId: id, previewId: id, fingerprint: digest,
  destination: z.string().min(1).max(32700), createdAt: at, finishedAt: at.optional(),
  state: z.enum(["packing", "publishing", "ready", "interrupted", "failed"]), bytes: bytes.optional(), sha256: digest.optional(), files: z.number().int().positive().optional(),
  temporary: vaultExportAttemptSchema.shape.temporary, issue: z.string().max(4000).optional(),
}).strict();
export type WindowsDeliveryExport = z.infer<typeof windowsDeliveryExportSchema>;
export const windowsDeliveryStateSchema = z.object({
  version: z.literal(1), revision, entries: z.array(windowsDeliveryEntrySchema).max(DELIVERY_LIMITS.versions),
  receipts: z.array(z.object({requestId: id, fingerprint: digest, entryId: id}).strict()).max(DELIVERY_LIMITS.receipts),
  exports: z.array(windowsDeliveryExportSchema).max(DELIVERY_LIMITS.receipts),
}).strict();
export type WindowsDeliveryState = z.infer<typeof windowsDeliveryStateSchema>;
export interface WindowsDeliveriesView {revision: number; entries: WindowsDeliveryEntry[]; exports: WindowsDeliveryExport[]; issue?: string; active?: {id: string; kind: "capture" | "verify" | "export"}; progress?: VaultProgress}
export interface WindowsDeliveryPreview {id: string; fingerprint: string; createdAt: number; expiresAt: number; manifest: WindowsDeliveryManifest}
export interface WindowsDeliveryExportPreview {id: string; deliveryId: string; fingerprint: string; manifestSha256: string; expiresAt: number; fileName: string; files: {path: string; bytes: number; sha256: string}[]; totalBytes: number}
export const windowsDeliveryCompareInputSchema = z.object({leftId: id, leftSha256: digest, rightId: id, rightSha256: digest}).strict();
export type WindowsDeliveryCompareInput = z.infer<typeof windowsDeliveryCompareInputSchema>;
export interface WindowsDeliveryComparison {leftId: string; rightId: string; rows: {key: string; relative: string; scope: "goal" | "stage"; status: "added" | "removed" | "changed" | "same"; before?: WindowsDeliveryArtifact; after?: WindowsDeliveryArtifact}[]; counts: {added: number; removed: number; changed: number; same: number}}
export interface WindowsDeliveryDiff {key: string; kind: "text" | "binary" | "tooLarge"; truncated: boolean; lines: {kind: "same" | "add" | "remove"; text: string}[]}
export interface WindowsDeliveryRework {projectId: string; workId: string; runId: string; deliveryId: string; manifestSha256: string; title: string; prompt: string}
