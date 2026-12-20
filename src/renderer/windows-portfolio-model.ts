import { windowsWorkExecutionContent, type WindowsWorkbenchView, type WindowsWorkItem, type WindowsWorkRun } from "../shared/windows-workbench";
import type { WindowsPortfolioFilter, WindowsPortfolioStatus, WindowsWorkLocation } from "../shared/windows-workviews";
import { missionEqual } from "./windows-mission-model";
export interface PortfolioRow { item: WindowsWorkItem; project: WindowsWorkbenchView["projects"][number] | undefined; run?: WindowsWorkRun; state: WindowsPortfolioStatus; blockers: WindowsWorkbenchView["runViews"][number]["blockers"]; overdue: boolean; }
export function portfolioRunMatchesGoal(item: WindowsWorkItem, run: WindowsWorkRun): boolean {
  return missionEqual(windowsWorkExecutionContent(item), windowsWorkExecutionContent(run.frozen.item));
}
function day(value: number): string { const date = new Date(value); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; }
export function portfolioRows(view: WindowsWorkbenchView, now = Date.now()): PortfolioRow[] {
  const projects = new Map(view.projects.map(project => [project.id, project])), runs = new Map(view.runViews.map(run => [`${run.itemId}:${run.runId}`, run]));
  return view.items.map(item => {
    const project = projects.get(item.projectId), run = item.runs.at(-1), projection = run && runs.get(`${item.id}:${run.id}`);
    const raw = projection?.state ?? run?.state;
    const state: WindowsPortfolioStatus = item.archivedAt !== undefined || project?.archivedAt !== undefined ? "archived" : !run ? "draft" : raw === "admitting" ? "attention" : raw === "accepted" && !portfolioRunMatchesGoal(item, run) ? "revised" : raw ?? "draft";
    const overdue = item.dueAt !== undefined && !["accepted", "cancelled", "archived"].includes(state) && day(item.dueAt) < day(now);
    return { item, project, run, state, blockers: projection?.blockers ?? [], overdue };
  });
}
const priorities = { high: 0, normal: 1, low: 2 };
export function filterPortfolioRows(rows: PortfolioRow[], filter: WindowsPortfolioFilter, now = Date.now()): PortfolioRow[] {
  const query = filter.query.normalize("NFKC").toLocaleLowerCase().trim(), today = day(now), end = new Date(now); end.setDate(end.getDate() + 6);
  return rows.filter(row => {
    if (!filter.includeArchived && row.state === "archived") return false;
    if (filter.projectIds.length && !filter.projectIds.includes(row.item.projectId)) return false;
    if (filter.statuses.length && !filter.statuses.includes(row.state)) return false;
    if (filter.priorities.length && !filter.priorities.includes(row.item.priority)) return false;
    if (query && !`${row.item.title}\n${row.item.brief}\n${row.project?.name ?? ""}\n${row.project?.cwd ?? ""}`.normalize("NFKC").toLocaleLowerCase().includes(query)) return false;
    if (filter.due === "none" && row.item.dueAt !== undefined) return false;
    if (filter.due === "overdue" && !row.overdue) return false;
    if (filter.due === "today" && (row.item.dueAt === undefined || day(row.item.dueAt) !== today)) return false;
    if (filter.due === "week" && (row.item.dueAt === undefined || day(row.item.dueAt) < today || day(row.item.dueAt) > day(end.getTime()))) return false;
    return true;
  }).sort((a, b) => {
    const direction = filter.direction === "asc" ? 1 : -1;
    if (filter.sort === "due" && (a.item.dueAt === undefined || b.item.dueAt === undefined)) {
      if (a.item.dueAt === undefined && b.item.dueAt !== undefined) return 1;
      if (b.item.dueAt === undefined && a.item.dueAt !== undefined) return -1;
    }
    const result = filter.sort === "updated" ? a.item.updatedAt - b.item.updatedAt : filter.sort === "priority" ? priorities[a.item.priority] - priorities[b.item.priority] : filter.sort === "due" ? (a.item.dueAt ?? 0) - (b.item.dueAt ?? 0) : filter.sort === "project" ? (a.project?.name ?? "").localeCompare(b.project?.name ?? "", undefined, { numeric: true, sensitivity: "base" }) : a.item.title.localeCompare(b.item.title, undefined, { numeric: true, sensitivity: "base" });
    return result * direction || a.item.id.localeCompare(b.item.id);
  });
}
export function resolvePortfolioFocus(view: WindowsWorkbenchView, location?: WindowsWorkLocation) {
  if (!location) return { status: "none" as const };
  const project = view.projects.find(project => project.id === location.projectId);
  if (!project) return { status: "missing-project" as const, location };
  if (project.archivedAt !== undefined) return { status: "archived-project" as const, location, project };
  const item = location.itemId ? view.items.find(item => item.id === location.itemId && item.projectId === location.projectId) : undefined;
  if (location.itemId && !item) return { status: "missing-goal" as const, location, project };
  if (location.runId && !item?.runs.some(run => run.id === location.runId)) return { status: "missing-run" as const, location, project, item };
  return { status: item?.archivedAt !== undefined ? "archived-goal" as const : "ready" as const, location, project, item };
}
export const portfolioStateLabels: Record<WindowsPortfolioStatus, string> = { draft: "工作草稿", revised: "有新修改待执行", ready: "准备就绪", active: "正在执行", attention: "需要处理", paused: "执行已暂停", "awaiting-review": "等待审阅", accepted: "成果已接受", cancelled: "执行已取消", archived: "已归档" };

/** A durable visit means the destination acknowledged opening, not just that a
 * button was clicked. Recording must finish even if opening unmounts the UI. */
export async function navigatePortfolioLocation(options: { saveSelection?: () => Promise<boolean>; open: () => Promise<void>; record?: () => Promise<boolean> }) {
  if (options.saveSelection && !await options.saveSelection()) return { opened: false, selectionUnconfirmed: true, recorded: false };
  await options.open();
  const recorded = options.record ? await options.record() : undefined;
  return { opened: true, selectionUnconfirmed: false, recorded };
}
