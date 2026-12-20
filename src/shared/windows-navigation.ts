import { z } from "zod";
const id = z.string().uuid();
export const windowsProjectToolSchema = z.enum(["readiness", "blueprints", "playbooks", "routines", "deliveries", "milestones", "handoffs", "decisions", "migration", "retention", "reviews", "health", "execution", "knowledge"]);
export type WindowsProjectTool = z.infer<typeof windowsProjectToolSchema>;
/** A tool becomes discoverable only when its real renderer and IPC path are wired. */
export const windowsImplementedProjectTools: readonly WindowsProjectTool[] = ["readiness", "playbooks", "routines", "deliveries", "milestones", "handoffs", "decisions", "migration", "retention", "reviews", "health", "execution", "knowledge"];
export const windowsEvidenceTabSchema = z.enum(["baselines", "traceability", "comparisons"]);
export type WindowsEvidenceTab = z.infer<typeof windowsEvidenceTabSchema>;
export const windowsRecordIntentSchema = z.object({ requestId: id, id, kind: z.enum(["note", "pack"]).optional() }).strict();
export type WindowsRecordIntent = z.infer<typeof windowsRecordIntentSchema>;
export type WindowsRecordHandled = (requestId: string, result: "opened" | "missing" | "failed") => void;
const reference = z.object({ kind: z.enum(["note", "pack"]), id }).strict();
export const windowsNavigationTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("screen"), screen: z.enum(["work", "portfolio", "attention", "search"]) }).strict(),
  z.object({ kind: z.literal("work"), projectId: id, itemId: id.optional(), runId: id.optional(), tab: z.enum(["brief", "plan", "context", "runs", "review"]), reference: reference.optional() }).strict(),
  z.object({ kind: z.literal("projectTool"), projectId: id, tab: windowsProjectToolSchema, recordId: id.optional(), recordKind: z.enum(["note", "pack"]).optional() }).strict(),
  z.object({ kind: z.literal("evidence"), projectId: id, itemId: id, tab: windowsEvidenceTabSchema, runId: id.optional() }).strict(),
  z.object({ kind: z.literal("job"), jobId: id }).strict(),
]).superRefine((target, context) => {
  if (target.kind === "work" && (target.runId && !target.itemId || target.reference && (!target.itemId || target.tab !== "context"))) context.addIssue({ code: "custom", message: "运行与资料导航需要明确的原工作目标" });
  if (target.kind === "projectTool" && target.recordId && !["handoffs", "decisions", "knowledge"].includes(target.tab)) context.addIssue({ code: "custom", message: "这个工具尚未提供具体记录的定位回执" });
  if (target.kind === "projectTool" && ((target.tab === "knowledge" && !!target.recordId !== !!target.recordKind) || (target.tab !== "knowledge" && target.recordKind))) context.addIssue({ code: "custom", message: "知识导航需要匹配的资料类型与身份" });
});
export type WindowsNavigationTarget = z.infer<typeof windowsNavigationTargetSchema>;
export const windowsNavigationGroupSchema = z.enum(["all", "projects", "goals", "runs", "sessions", "handoffs", "decisions", "references", "tools", "pinned", "history"]);
export type WindowsNavigationGroup = z.infer<typeof windowsNavigationGroupSchema>;
export const windowsNavigatorPreferencesSchema = z.object({ query: z.string().max(500), group: windowsNavigationGroupSchema, focusedKey: z.string().max(1000).optional(), pins: z.array(z.object({ target: windowsNavigationTargetSchema, label: z.string().trim().min(1).max(200), detail: z.string().max(500), at: z.number().finite().nonnegative() }).strict()).max(30) }).strict();
export type WindowsNavigatorPreferences = z.infer<typeof windowsNavigatorPreferencesSchema>;
export const defaultWindowsNavigatorPreferences = (): WindowsNavigatorPreferences => ({ query: "", group: "all", pins: [] });
export interface WindowsNavigationCandidate { key: string; group: Exclude<WindowsNavigationGroup, "all" | "pinned" | "history">; title: string; subtitle: string; keywords: string; target: WindowsNavigationTarget; at?: number; archived?: boolean; unavailable?: string; }
export interface WindowsNavigationCatalog { at: number; records: WindowsNavigationCandidate[]; issues: { source: string; message: string }[]; }
export interface WindowsNavigationResolution { target: WindowsNavigationTarget; title: string; subtitle: string; checkedAt: number; }
export const windowsNavigationResolveSchema = z.object({ target: windowsNavigationTargetSchema }).strict();
const mutation = { requestId: id, expectedRevision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1) };
export const windowsNavigatorVisitSchema = z.object({ ...mutation, target: windowsNavigationTargetSchema, label: z.string().trim().min(1).max(200), detail: z.string().max(500) }).strict();
export const windowsNavigatorPinSchema = z.object({ ...mutation, target: windowsNavigationTargetSchema, label: z.string().trim().min(1).max(200), detail: z.string().max(500), pinned: z.boolean() }).strict();
export const windowsNavigatorPreferencesInputSchema = z.object({ ...mutation, query: z.string().max(500), group: windowsNavigationGroupSchema, focusedKey: z.string().max(1000).optional() }).strict();
export function windowsNavigationKey(target: WindowsNavigationTarget): string {
  if (target.kind === "screen") return `screen:${target.screen}`;
  if (target.kind === "job") return `job:${target.jobId}`;
  if (target.kind === "projectTool") return `tool:${target.projectId}:${target.tab}:${target.recordKind || ""}:${target.recordId || ""}`;
  if (target.kind === "evidence") return `evidence:${target.projectId}:${target.itemId}:${target.tab}:${target.runId || ""}`;
  return `work:${target.projectId}:${target.itemId || ""}:${target.runId || ""}:${target.tab}:${target.reference?.kind || ""}:${target.reference?.id || ""}`;
}
export const windowsProjectToolLabels: Record<WindowsProjectTool, string> = { readiness: "项目准备", blueprints: "专业计划", playbooks: "工作规程", routines: "周期工作", deliveries: "交付归档", milestones: "项目里程碑", handoffs: "工作交接", decisions: "关键决策", migration: "项目迁移", retention: "空间与保留", reviews: "外部审阅", health: "工作域一致性", execution: "预算与批次执行", knowledge: "项目知识与资料" };
export const windowsEvidenceLabels: Record<WindowsEvidenceTab, string> = { baselines: "工作区变更", traceability: "标准与证据覆盖", comparisons: "运行对比" };
