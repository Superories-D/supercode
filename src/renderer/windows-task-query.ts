import type { Job, JobState, Snapshot } from "../shared/types";
import { projectKey } from "../shared/dispatch";
import { orderTasks } from "../shared/task-order";
import { workspaceActive, workspaceAttention } from "./windows-workspace";

export const taskStates: JobState[] = ["queued", "preparing", "running", "pausing", "rotating", "waiting", "watching", "paused", "needs_attention", "completed", "cancelled"];
export type TaskGroup = "all" | "active" | "recovering" | "attention" | JobState;
export type TaskSort = "queue" | "updated" | "created" | "title";
export interface TaskView {
  group: TaskGroup;
  query: string;
  project: string;
  states: JobState[];
  pinned: boolean;
  archived: boolean;
  label: string;
  sort: TaskSort;
}
export const defaultTaskView = (): TaskView => ({ group: "active", query: "", project: "", states: [], pinned: false, archived: false, label: "", sort: "queue" });
export interface TaskAnnotation { labels: string[]; notes: string; updatedAt: number; }
export interface TaskQueryError { kind: "length" | "quote" | "operator" | "value" | "empty"; value?: string; }
export interface TaskQueryTerm { key: "text" | "state" | "project" | "title" | "label" | "is" | "has"; value: string; exclude: boolean; }
const fold = (value: string) => value.normalize("NFKC").toLowerCase();

/** Quotes group values; backslashes are literal so pasted Windows paths remain intact. */
export function parseTaskQuery(query: string): { terms: TaskQueryTerm[]; error?: TaskQueryError } {
  if (query.length > 512) return { terms: [], error: { kind: "length" } };
  const raw: string[] = [];
  let current = "", quoted = false;
  for (const char of query.trim()) {
    if (char === '"') { quoted = !quoted; continue; }
    if (/\s/.test(char) && !quoted) { if (current) raw.push(current); current = ""; }
    else current += char;
  }
  if (quoted) return { terms: [], error: { kind: "quote" } };
  if (current) raw.push(current);
  const terms: TaskQueryTerm[] = [];
  for (let token of raw) {
    const exclude = token.startsWith("-") && token.length > 1;
    if (exclude) token = token.slice(1);
    const match = token.match(/^([a-zA-Z]+):(.*)$/s);
    // A drive-qualified Windows path is a text term, not an unknown operator.
    if (!match || /^[a-zA-Z]:[\\/]/.test(token)) { terms.push({ key: "text", value: token, exclude }); continue; }
    const key = match[1].toLowerCase(), value = match[2];
    if (!["state", "project", "title", "label", "is", "has"].includes(key)) return { terms: [], error: { kind: "operator", value: key } };
    if (!value) return { terms: [], error: { kind: "empty", value: key } };
    if (key === "state" && value.split(",").some(state => !taskStates.includes(state.toLowerCase() as JobState))) return { terms: [], error: { kind: "value", value: token } };
    if (key === "is" && !["pinned", "attention", "recovering", "archived", "active"].includes(value.toLowerCase())) return { terms: [], error: { kind: "value", value: token } };
    if (key === "has" && value.toLowerCase() !== "notes") return { terms: [], error: { kind: "value", value: token } };
    terms.push({ key: key as TaskQueryTerm["key"], value, exclude });
  }
  return { terms };
}

export function filterWorkspaceTasks(snapshot: Pick<Snapshot, "jobs" | "approvals" | "platform">, view: TaskView, annotations: Record<string, TaskAnnotation> = {}): { jobs: Job[]; error?: TaskQueryError } {
  const parsed = parseTaskQuery(view.query);
  if (parsed.error) return { jobs: [], error: parsed.error };
  const attention = workspaceAttention(snapshot);
  const includeArchived = view.archived || parsed.terms.some(term => term.key === "is" && term.value.toLowerCase() === "archived" && !term.exclude);
  const jobs = snapshot.jobs.filter(job => {
    if (job.archived && !includeArchived) return false;
    if (view.project && projectKey(job.projectCwd || job.cwd, snapshot.platform) !== projectKey(view.project, snapshot.platform)) return false;
    if (view.group !== "all" && !(view.group === "active" ? workspaceActive(job) : view.group === "attention" ? attention.has(job.id) : view.group === "recovering" ? !!job.autoRecovery : job.state === view.group)) return false;
    if (view.states.length && !view.states.includes(job.state)) return false;
    if (view.pinned && !job.pinned) return false;
    const note = Object.hasOwn(annotations, job.id) ? annotations[job.id] : undefined;
    const taskLabels = (note?.labels || []).map(fold);
    if (view.label && !taskLabels.includes(fold(view.label))) return false;
    return parsed.terms.every(term => {
      const value = fold(term.value);
      let match = false;
      switch (term.key) {
        case "text": match = fold(`${job.title} ${job.projectCwd || ""} ${job.cwd} ${note?.labels.join(" ") || ""}`).replaceAll("\\", "/").includes(value.replaceAll("\\", "/")); break;
        case "title": match = fold(job.title).includes(value); break;
        case "project": match = projectKey(job.projectCwd || job.cwd, snapshot.platform).includes(projectKey(term.value, snapshot.platform)); break;
        case "state": match = value.split(",").includes(job.state); break;
        case "label": match = taskLabels.includes(value); break;
        case "has": match = !!note?.notes.trim(); break;
        case "is": match = value === "pinned" ? !!job.pinned : value === "attention" ? attention.has(job.id) : value === "recovering" ? !!job.autoRecovery : value === "archived" ? !!job.archived : workspaceActive(job); break;
      }
      return term.exclude ? !match : match;
    });
  });
  if (view.sort === "updated") jobs.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  else if (view.sort === "created") jobs.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
  else if (view.sort === "title") jobs.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  return { jobs: view.sort === "queue" ? orderTasks(jobs) : jobs };
}

export function taskQueryError(error: TaskQueryError): string {
  return error.kind === "quote" ? "搜索条件中的双引号尚未闭合" : error.kind === "length" ? "搜索条件最多 512 个字符" : error.kind === "operator" ? "不支持的搜索字段" : error.kind === "empty" ? "搜索字段缺少值" : "搜索条件的值无效";
}
