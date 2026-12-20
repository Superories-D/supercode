import { z } from "zod";
import {
  windowsWorkItemContentSchema,
  windowsWorkExecutionContent,
  type WindowsPlanStep,
  type WindowsRunView,
  type WindowsWorkbenchView,
  type WindowsWorkItem,
  type WindowsWorkItemContent,
} from "../shared/windows-workbench";

export type MissionTab = "brief" | "plan" | "context" | "runs" | "review";
export type MissionStatus = "draft" | "revised" | "ready" | "active" | "attention" | "paused" | "awaiting-review" | "accepted" | "cancelled" | "archived";
export interface MissionLocation { projectId?: string; itemId?: string; runId?: string; tab: MissionTab; }
export interface MissionLocationIntent { requestId: string; itemId?: string; projectId?: string; runId?: string; tab?: MissionTab; projectTool?: import("../shared/windows-navigation").WindowsProjectTool; evidence?: import("../shared/windows-navigation").WindowsEvidenceTab; record?: { id: string; kind?: "note" | "pack" }; }
export const MISSION_LOCATION_KEY = "relay.windows.mission.location.v1";
export const MISSION_DRAFT_PREFIX = "relay.windows.mission.draft.v1:";
export const MISSION_PAGE_SIZE = 20;
const tabs: MissionTab[] = ["brief", "plan", "context", "runs", "review"];

export const missionFieldNames: Record<keyof WindowsWorkItemContent, string> = {
  projectId: "所属项目", title: "工作名称", brief: "目标与背景", scope: "工作范围", exclusions: "范围之外",
  criteria: "完成标准", steps: "执行计划", contextPackIds: "来源资料", priority: "工作优先级", dueAt: "目标日期",
};

export function missionContent(item: WindowsWorkItemContent): WindowsWorkItemContent {
  return structuredClone({ projectId: item.projectId, title: item.title, brief: item.brief, scope: item.scope,
    exclusions: item.exclusions, criteria: item.criteria, steps: item.steps, contextPackIds: item.contextPackIds,
    priority: item.priority, ...(item.dueAt === undefined ? {} : { dueAt: item.dueAt }) });
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]));
  return value;
}
export const missionEqual = (a: unknown, b: unknown): boolean => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** Arrays are one reviewable field. Never silently splice concurrent plans. */
export function mergeMissionContent(base: WindowsWorkItemContent, local: WindowsWorkItemContent, remote: WindowsWorkItemContent) {
  const merged = missionContent(remote), conflicts: Array<keyof WindowsWorkItemContent> = [];
  for (const key of Object.keys(missionFieldNames) as Array<keyof WindowsWorkItemContent>) {
    if (key === "projectId") continue;
    if (missionEqual(local[key], base[key])) continue;
    if (!missionEqual(remote[key], base[key]) && !missionEqual(remote[key], local[key])) conflicts.push(key);
    if (local[key] === undefined) delete (merged as any)[key];
    else (merged as any)[key] = structuredClone(local[key]);
  }
  return { merged, conflicts };
}

export function normalizeMissionContent(content: WindowsWorkItemContent): WindowsWorkItemContent {
  const lines = (values: string[]) => [...new Set(values.map(value => value.trim()).filter(Boolean))];
  return windowsWorkItemContentSchema.parse({ ...content, scope: lines(content.scope), exclusions: lines(content.exclusions) });
}

export function missionStatus(item: WindowsWorkItem, runs: WindowsRunView[]): MissionStatus {
  if (item.archivedAt) return "archived";
  const latest = item.runs.at(-1);
  if (!latest) return "draft";
  const state = runs.find(run => run.itemId === item.id && run.runId === latest.id)?.state ?? latest.state;
  if (state === "accepted" && !missionEqual(windowsWorkExecutionContent(item), windowsWorkExecutionContent(latest.frozen.item))) return "revised";
  return state === "admitting" ? "attention" : state;
}

export function missionPage<T>(values: readonly T[], requested: number, size = MISSION_PAGE_SIZE) {
  const pageSize = Math.max(1, Math.min(100, Math.trunc(size) || MISSION_PAGE_SIZE));
  const pages = Math.max(1, Math.ceil(values.length / pageSize));
  const page = Math.max(0, Math.min(pages - 1, Number.isFinite(requested) ? Math.trunc(requested) : 0));
  return { items: values.slice(page * pageSize, (page + 1) * pageSize), page, pages, total: values.length };
}

export function parseMissionLocation(raw: string | null): MissionLocation {
  try {
    if (!raw || raw.length > 4000) return { tab: "brief" };
    const value = JSON.parse(raw);
    if (value?.version !== 1 || !tabs.includes(value.tab)) return { tab: "brief" };
    const identifier = (v: unknown) => typeof v === "string" && /^[a-f0-9]{8}-[a-f0-9-]{27}$/i.test(v) ? v : undefined;
    return { projectId: identifier(value.projectId), itemId: identifier(value.itemId), runId: identifier(value.runId), tab: value.tab };
  } catch { return { tab: "brief" }; }
}

export function resolveMissionLocation(view: WindowsWorkbenchView, requested: MissionLocation): MissionLocation {
  const project = view.projects.find(value => value.id === requested.projectId && !value.archivedAt) ?? view.projects.find(value => !value.archivedAt);
  const item = view.items.find(value => value.id === requested.itemId && value.projectId === project?.id);
  const run = item?.runs.find(value => value.id === requested.runId) ?? item?.runs.at(-1);
  return { projectId: project?.id, itemId: item?.id, runId: run?.id, tab: item ? requested.tab : "brief" };
}

/** An explicit external destination must never silently become another goal. */
export function resolveMissionIntent(view: WindowsWorkbenchView, requested: MissionLocationIntent): MissionLocation {
  const item = requested.itemId ? view.items.find(value => value.id === requested.itemId) : undefined;
  if (requested.itemId && !item) throw Error("工作目标已不可用，请刷新列表后重新选择。");
  if (item && requested.projectId && item.projectId !== requested.projectId) throw Error("工作目标不属于所选项目，请重新选择。");
  const project = view.projects.find(value => value.id === (item?.projectId ?? requested.projectId));
  if (!project) throw Error("项目已不可用，请刷新列表后重新选择。");
  if (project.archivedAt !== undefined) throw Error("这个项目已经归档，请先从项目管理恢复后再打开。");
  const run = requested.runId ? item?.runs.find(value => value.id === requested.runId) : item?.runs.at(-1);
  if (requested.runId && !run) throw Error("这次执行已不可用，请重新选择运行记录。");
  if (requested.evidence && !item) throw Error("成果入口需要明确的工作目标。");
  if (requested.record && !requested.projectTool && (!item || requested.tab !== "context" || !requested.record.kind)) throw Error("资料记录需要明确的目标资料入口。");
  if (requested.projectTool && requested.evidence) throw Error("一次只能打开一个工作入口。");
  return { projectId: project.id, itemId: item?.id, runId: run?.id, tab: item ? requested.tab ?? "brief" : "brief" };
}

export function canMissionStepDependOn(steps: WindowsPlanStep[], stepId: string, parentId: string): boolean {
  if (stepId === parentId || !steps.some(step => step.id === stepId) || !steps.some(step => step.id === parentId)) return false;
  const visited = new Set<string>(), pending = [parentId];
  while (pending.length) {
    const id = pending.pop()!;
    if (id === stepId) return false;
    if (visited.has(id)) continue;
    visited.add(id);
    pending.push(...(steps.find(step => step.id === id)?.dependsOn ?? []));
  }
  return true;
}

export function removeMissionStep(steps: WindowsPlanStep[], id: string): WindowsPlanStep[] {
  if (steps.length <= 1) throw Error("至少保留一个执行阶段");
  if (steps.some(step => step.dependsOn.includes(id))) throw Error("请先移除其他阶段对这个阶段的依赖");
  return steps.filter(step => step.id !== id);
}

export function moveMissionStep(steps: WindowsPlanStep[], id: string, direction: -1 | 1): WindowsPlanStep[] {
  const index = steps.findIndex(step => step.id === id), target = index + direction;
  if (index < 0 || target < 0 || target >= steps.length) return steps;
  const next = [...steps]; [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function missionDateValue(value?: number): string {
  if (value === undefined) return "";
  const date = new Date(value);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
export function missionDateInput(value: string): number | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T12:00:00`);
  return Number.isFinite(date.getTime()) && missionDateValue(date.getTime()) === value ? date.getTime() : undefined;
}

// An incomplete editor value is valuable recovery data, even when it cannot yet
// pass the stricter submission schema (for example an unfinished file path).
const text = z.string().max(48000), identifier = z.string().uuid();
const checkDraft = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("file"), path: text, label: text, minBytes: z.number().finite() }),
  z.object({ kind: z.literal("contains"), path: text, label: text, text }),
  z.object({ kind: z.literal("sha256"), path: text, label: text, sha256: text }),
  z.object({ kind: z.literal("json"), path: text, label: text, pointer: text, equals: z.union([z.string(), z.number().finite(), z.boolean(), z.null()]) }),
]);
const criterionDraft = z.discriminatedUnion("kind", [
  z.object({ id: identifier, kind: z.literal("manual"), text, required: z.boolean() }),
  z.object({ id: identifier, kind: z.literal("delivery"), text, required: z.boolean(), deliveryCheck: checkDraft }),
]);
const contentDraft = windowsWorkItemContentSchema.extend({
  title: text, brief: text, scope: z.array(text).max(50), exclusions: z.array(text).max(50), criteria: z.array(criterionDraft).max(30),
  steps: z.array(z.object({ id: identifier, title: text, prompt: text, dependsOn: z.array(identifier).max(11), criteria: z.array(criterionDraft).max(30), gate: z.enum(["automatic", "approval-before-start"]), access: z.enum(["readOnly", "workspaceWrite"]), model: text.optional(), effort: text.optional() })).min(1).max(12),
});
export interface MissionDraftRecord { version: 1; itemId: string; baseRevision: number; base: WindowsWorkItemContent; draft: WindowsWorkItemContent; updatedAt: number; }
const recordSchema = z.object({ version: z.literal(1), itemId: identifier, baseRevision: z.number().int().nonnegative(), base: contentDraft, draft: contentDraft, updatedAt: z.number().finite() }).strict();
export function parseMissionDraft(raw: string | null, itemId: string, projectId: string): MissionDraftRecord | undefined {
  try {
    if (!raw || raw.length > 1800000) return;
    const record = recordSchema.parse(JSON.parse(raw));
    if (record.itemId !== itemId || record.base.projectId !== projectId || record.draft.projectId !== projectId) return;
    return record as MissionDraftRecord;
  } catch { return; }
}
