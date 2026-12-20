import { z } from "zod";
import { contextPath } from "./windows-context";
const id = z.string().uuid(), time = z.number().finite().nonnegative(), digest = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.number().int().nonnegative();
export const baselineCaptureInputSchema = z.object({ previewId: id, expectedRevision: revision }).strict();
export const baselineDecisionInputSchema = z.object({ comparisonId: id, requestId: id, expectedRevision: revision, outcome: z.enum(["expected", "needs-review", "rework"]), note: z.string().trim().min(1).max(8000) }).strict();
export const baselineArchiveInputSchema = z.object({ id, requestId: id, expectedRevision: revision, archived: z.boolean() }).strict();
export const baselineFileSchema = z.object({
  path: contextPath, status: z.enum(["present", "missing"]), bytes: z.number().int().nonnegative().max(64 * 1024 * 1024).optional(),
  sha256: digest.optional(), modifiedAt: time.optional(), content: z.string().max(128 * 1024).optional(),
  representation: z.enum(["utf8", "binary", "hash-only", "missing"]),
}).strict().superRefine((file, context) => {
  if (file.status === "present" && (!file.sha256 || file.bytes === undefined || file.representation === "missing")) context.addIssue({ code: "custom", message: "工作区文件基线证据不完整" });
  if (file.status === "missing" && (file.sha256 || file.bytes !== undefined || file.content !== undefined || file.representation !== "missing")) context.addIssue({ code: "custom", message: "缺失文件不能携带内容证据" });
});
export type BaselineFile = z.infer<typeof baselineFileSchema>;
export const baselineGitSchema = z.object({ root: z.string(), head: z.string().optional(), branch: z.string(),
  files: z.array(z.object({ path: z.string().max(4000), previousPath: z.string().max(4000).optional(), index: z.string().length(1), worktree: z.string().length(1) }).strict()).max(5000),
}).strict();
export const workspaceBaselineSchema = z.object({
  id, projectId: id, itemId: id, runId: id.optional(), title: z.string().trim().min(1).max(160), createdAt: time,
  projectRevision: z.number().int().nonnegative(), itemFingerprint: digest, cwd: z.string().min(1).max(32700),
  files: z.array(baselineFileSchema).min(1).max(30), git: baselineGitSchema.optional(), gitIssue: z.string().max(2000).optional(),
  fingerprint: digest, archivedAt: time.optional(),
}).strict();
export type WorkspaceBaseline = z.infer<typeof workspaceBaselineSchema>;
export const baselineDecisionSchema = z.object({ id, requestId: id, comparisonFingerprint: digest, baselineId: id, createdAt: time,
  sourceFingerprint: digest.optional(),
  outcome: z.enum(["expected", "needs-review", "rework"]), note: z.string().trim().min(1).max(8000),
  observed: z.array(z.object({ path: contextPath, status: z.enum(["unchanged", "added", "removed", "changed", "missing", "unverified"]), before: digest.optional(), after: digest.optional() }).strict()).max(30),
}).strict();
export const baselineStateSchema = z.object({ version: z.literal(1), revision: z.number().int().nonnegative(), baselines: z.array(workspaceBaselineSchema).max(150), decisions: z.array(baselineDecisionSchema).max(1500),
  receipts: z.array(z.object({ requestId: id, fingerprint: digest, id, kind: z.enum(["decision", "archive"]).optional() }).strict()).max(2000),
}).strict();
export type BaselineState = z.infer<typeof baselineStateSchema>;
export interface BaselinePreview { id: string; expiresAt: number; baseline: WorkspaceBaseline; }
export interface BaselineFileComparison { path: string; status: "unchanged" | "added" | "removed" | "changed" | "missing" | "unverified"; before: BaselineFile; after?: BaselineFile; issue?: string; diff: LineDifference[]; truncated: boolean; }
export interface BaselineComparison { id: string; baselineId: string; checkedAt: number; fingerprint: string; sourceFingerprint?: string; files: BaselineFileComparison[];
  git?: z.infer<typeof baselineGitSchema>; gitIssue?: string; baselineHead?: string; headChanged: boolean; }
export interface LineDifference { kind: "same" | "added" | "removed"; text: string; before?: number; after?: number; }

/** Bounded line diff. Hashes still cover complete files when the textual view is
 * shortened; the UI must keep that distinction visible. */
export function baselineLineDiff(before: string, after: string, limit = 400): { lines: LineDifference[]; truncated: boolean } {
  if (before === after) return { lines: [], truncated: false };
  const left = before.split(/\r?\n/), right = after.split(/\r?\n/); let prefix = 0, suffix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix++;
  while (suffix < left.length - prefix && suffix < right.length - prefix && left[left.length - 1 - suffix] === right[right.length - 1 - suffix]) suffix++;
  const a = left.slice(prefix, left.length - suffix), b = right.slice(prefix, right.length - suffix), lines: LineDifference[] = [];
  for (let index = Math.max(0, prefix - 3); index < prefix; index++) lines.push({ kind: "same", text: left[index], before: index + 1, after: index + 1 });
  let shortened = false;
  if (a.length * b.length <= 150000 && a.length + b.length <= 1500) {
    const table = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
    for (let x = a.length - 1; x >= 0; x--) for (let y = b.length - 1; y >= 0; y--) table[x][y] = a[x] === b[y] ? table[x + 1][y + 1] + 1 : Math.max(table[x + 1][y], table[x][y + 1]);
    let x = 0, y = 0;
    while (x < a.length || y < b.length) {
      if (x < a.length && y < b.length && a[x] === b[y]) { lines.push({ kind: "same", text: a[x], before: prefix + ++x, after: prefix + ++y }); }
      else if (x < a.length && (y >= b.length || table[x + 1][y] >= table[x][y + 1])) lines.push({ kind: "removed", text: a[x], before: prefix + ++x });
      else lines.push({ kind: "added", text: b[y], after: prefix + ++y });
      if (lines.length >= limit) { shortened = true; break; }
    }
  } else {
    for (const [index, text] of a.slice(0, Math.floor(limit / 2)).entries()) lines.push({ kind: "removed", text, before: prefix + index + 1 });
    for (const [index, text] of b.slice(0, Math.floor(limit / 2)).entries()) lines.push({ kind: "added", text, after: prefix + index + 1 });
    shortened = a.length + b.length > limit;
  }
  for (let index = 0; index < Math.min(3, suffix) && lines.length < limit; index++) lines.push({ kind: "same", text: right[right.length - suffix + index], before: left.length - suffix + index + 1, after: right.length - suffix + index + 1 });
  return { lines: lines.slice(0, limit), truncated: shortened || lines.length > limit };
}
