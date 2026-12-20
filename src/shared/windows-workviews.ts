import { z } from "zod";
import { windowsNavigationTargetSchema, windowsNavigatorPreferencesSchema, defaultWindowsNavigatorPreferences, windowsNavigationKey, type WindowsNavigationTarget } from "./windows-navigation";
const id = z.string().uuid(), revision = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1);
const time = z.number().finite().min(0).max(8640000000000000);
export const windowsPortfolioStatusSchema = z.enum(["draft", "revised", "ready", "active", "attention", "paused", "awaiting-review", "accepted", "cancelled", "archived"]);
export type WindowsPortfolioStatus = z.infer<typeof windowsPortfolioStatusSchema>;
const unique = <T extends z.ZodType>(schema: T, limit: number) => z.array(schema).max(limit).refine(values => new Set(values).size === values.length, "筛选条件不能重复");
export const windowsPortfolioFilterSchema = z.object({
  query: z.string().max(500), projectIds: unique(id, 100), statuses: unique(windowsPortfolioStatusSchema, 10),
  priorities: unique(z.enum(["high", "normal", "low"]), 3),
  due: z.enum(["any", "overdue", "today", "week", "none"]), includeArchived: z.boolean(),
  sort: z.enum(["updated", "priority", "due", "project", "title"]), direction: z.enum(["asc", "desc"]),
}).strict();
export type WindowsPortfolioFilter = z.infer<typeof windowsPortfolioFilterSchema>;
export const defaultWindowsPortfolioFilter = (): WindowsPortfolioFilter => ({ query: "", projectIds: [], statuses: [], priorities: [], due: "any", includeArchived: false, sort: "updated", direction: "desc" });
export const windowsWorkLocationSchema = z.object({ projectId: id, itemId: id.optional(), runId: id.optional(), tab: z.enum(["brief", "plan", "context", "runs", "review"]) }).strict();
export type WindowsWorkLocation = z.infer<typeof windowsWorkLocationSchema>;
export const windowsPortfolioSessionSchema = z.object({ filter: windowsPortfolioFilterSchema, selectedViewId: id.optional(), focus: windowsWorkLocationSchema.optional(), page: z.number().int().min(0).max(10000) }).strict();
export type WindowsPortfolioSession = z.infer<typeof windowsPortfolioSessionSchema>;
export const windowsAttentionFilterSchema = z.object({ query: z.string().max(500), kind: z.enum(["all", "approval", "gate", "review", "recovery", "failure", "blocked"]), projectId: id.optional(), focusedId: z.string().min(1).max(400).optional() }).strict();
export type WindowsAttentionFilter = z.infer<typeof windowsAttentionFilterSchema>;
export const windowsSavedWorkviewSchema = z.object({ id, revision, name: z.string().trim().min(1).max(60).refine(value => !/[\r\n\x00-\x1f]/.test(value), "视图名称必须为单行文本"), filter: windowsPortfolioFilterSchema, createdAt: time, updatedAt: time }).strict();
export type WindowsSavedWorkview = z.infer<typeof windowsSavedWorkviewSchema>;
export const windowsWorkvisitSchema = z.object({ id, location: windowsWorkLocationSchema.optional(), target: windowsNavigationTargetSchema.optional(), label: z.string().max(200).optional(), detail: z.string().max(500).optional(), at: time }).strict().superRefine((entry, context) => {
  if (!entry.location && !entry.target) context.addIssue({ code: "custom", message: "工作位置记录缺少目标" });
  if (entry.location && entry.target && (entry.target.kind !== "work" || windowsNavigationKey({ kind: "work", ...entry.location }) !== windowsNavigationKey(entry.target))) context.addIssue({ code: "custom", message: "工作位置与导航目标不一致" });
});
export type WindowsWorkvisit = z.infer<typeof windowsWorkvisitSchema>;
export function workvisitTarget(entry: WindowsWorkvisit): WindowsNavigationTarget { return entry.target || { kind: "work", ...entry.location! }; }
export function isPortfolioVisit(entry: WindowsWorkvisit): entry is WindowsWorkvisit & { location: WindowsWorkLocation } { return !!entry.location && (!entry.target || entry.target.kind === "work" && !entry.target.reference); }
const receipt = z.object({ requestId: id, command: z.string().min(1).max(100), fingerprint: z.string().regex(/^[a-f0-9]{64}$/), resultId: id.optional() }).strict();
export const windowsWorkviewsStateSchema = z.object({
  schemaVersion: z.literal(1), revision,
  views: z.array(windowsSavedWorkviewSchema).max(25),
  session: windowsPortfolioSessionSchema,
  attention: windowsAttentionFilterSchema,
  navigator: windowsNavigatorPreferencesSchema.default(defaultWindowsNavigatorPreferences),
  history: z.array(windowsWorkvisitSchema).max(80), historyIndex: z.number().int().min(-1).max(79),
  receipts: z.array(receipt).max(1000),
}).strict().superRefine((value, context) => {
  if ((value.history.length === 0 && value.historyIndex !== -1) || (value.history.length > 0 && (value.historyIndex < 0 || value.historyIndex >= value.history.length))) context.addIssue({ code: "custom", message: "工作位置历史索引无效" });
  if (new Set(value.views.map(view => view.id)).size !== value.views.length || new Set(value.history.map(entry => entry.id)).size !== value.history.length || new Set(value.receipts.map(entry => entry.requestId)).size !== value.receipts.length) context.addIssue({ code: "custom", message: "工作视图记录包含重复身份" });
});
export type WindowsWorkviewsState = z.infer<typeof windowsWorkviewsStateSchema>;
export type WindowsWorkviewsView = Omit<WindowsWorkviewsState, "receipts"> & { issue?: string; resultId?: string };
const mutation = { requestId: id, expectedRevision: revision };
export const windowsWorkviewSaveSchema = z.object({ ...mutation, id: id.optional(), name: windowsSavedWorkviewSchema.shape.name, filter: windowsPortfolioFilterSchema }).strict();
export const windowsWorkviewRemoveSchema = z.object({ ...mutation, id }).strict();
export const windowsWorkviewSessionSaveSchema = z.object({ ...mutation, session: windowsPortfolioSessionSchema }).strict();
export const windowsWorkviewAttentionSaveSchema = z.object({ ...mutation, attention: windowsAttentionFilterSchema }).strict();
export const windowsWorkviewVisitSchema = z.object({ ...mutation, location: windowsWorkLocationSchema }).strict();
export const windowsWorkviewHistoryMoveSchema = z.object({ ...mutation, entryId: id }).strict();
export const windowsWorkviewHistoryRemoveSchema = z.object({ ...mutation, entryId: id }).strict();
