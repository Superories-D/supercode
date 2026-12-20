import { defaultTaskView, parseTaskQuery, taskStates, type TaskAnnotation, type TaskView } from "./windows-task-query";
import { annotationSignature, taskLabels } from "./windows-task-notes";

export const WORKSPACE_STORAGE_KEY = "relay.windows.workspace.v1";
export const WORKSPACE_BACKUP_KEY = `${WORKSPACE_STORAGE_KEY}.previous`;
export const WORKSPACE_STORAGE_LIMIT = 2_000_000;
export const WORKSPACE_LIMITS = { views: 25, sets: 20, setTasks: 50, annotations: 400, labels: 8, labelLength: 32, noteLength: 8000, nameLength: 60 } as const;
export interface SavedTaskView { id: string; name: string; view: TaskView; revision: number; updatedAt: number; }
export interface WorkspaceSet { id: string; name: string; jobIds: string[]; revision: number; updatedAt: number; }
export interface WorkspacePreferences {
  version: 1;
  revision: number;
  views: SavedTaskView[];
  sets: WorkspaceSet[];
  annotations: Record<string, TaskAnnotation>;
}
export interface WorkspaceStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; }
export interface WorkspaceRead { value: WorkspacePreferences; warning?: "recovered" | "corrupt" | "unavailable"; }
const blank = (): WorkspacePreferences => ({ version: 1, revision: 0, views: [], sets: [], annotations: {} });
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const plainText = (value: unknown, max: number): value is string => typeof value === "string" && value.length <= max && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value);
const idText = (value: unknown): value is string => plainText(value, 180) && !!value && !["__proto__", "prototype", "constructor"].includes(value);
const count = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const fold = (value: string) => value.normalize("NFKC").toLowerCase().trim();

export function cleanTaskView(input: unknown): TaskView | undefined {
  if (!object(input)) return undefined;
  const group = input.group;
  if (typeof group !== "string" || !["all", "active", "recovering", "attention", ...taskStates].includes(group)) return undefined;
  if (!plainText(input.query, 512) || parseTaskQuery(input.query).error || !plainText(input.project, 4096)) return undefined;
  if (!Array.isArray(input.states) || input.states.length > taskStates.length || input.states.some(state => !taskStates.includes(state))) return undefined;
  if (typeof input.pinned !== "boolean" || typeof input.archived !== "boolean" || !plainText(input.label, WORKSPACE_LIMITS.labelLength)) return undefined;
  if (!["queue", "updated", "created", "title"].includes(String(input.sort))) return undefined;
  return { ...defaultTaskView(), group: group as TaskView["group"], query: input.query, project: input.project, states: [...new Set(input.states)] as TaskView["states"], pinned: input.pinned, archived: input.archived, label: input.label, sort: input.sort as TaskView["sort"] };
}

export function parseWorkspacePreferences(raw: string | null): WorkspacePreferences | undefined {
  if (raw === null) return blank();
  if (raw.length > WORKSPACE_STORAGE_LIMIT) return undefined;
  try {
    const data: unknown = JSON.parse(raw);
    if (!object(data) || data.version !== 1 || !count(data.revision) || !Array.isArray(data.views) || data.views.length > WORKSPACE_LIMITS.views || !Array.isArray(data.sets) || data.sets.length > WORKSPACE_LIMITS.sets || !object(data.annotations)) return undefined;
    const views: SavedTaskView[] = [], sets: WorkspaceSet[] = [], annotations: Record<string, TaskAnnotation> = Object.create(null);
    const ids = new Set<string>(), names = new Set<string>();
    for (const item of data.views) {
      if (!object(item) || !idText(item.id) || ids.has(item.id) || !plainText(item.name, WORKSPACE_LIMITS.nameLength) || !item.name.trim() || names.has(fold(item.name)) || !count(item.revision) || !count(item.updatedAt)) return undefined;
      const view = cleanTaskView(item.view);
      if (!view) return undefined;
      ids.add(item.id); names.add(fold(item.name));
      views.push({ id: item.id, name: item.name, revision: item.revision, updatedAt: item.updatedAt, view });
    }
    ids.clear(); names.clear();
    for (const item of data.sets) {
      if (!object(item) || !idText(item.id) || ids.has(item.id) || !plainText(item.name, WORKSPACE_LIMITS.nameLength) || !item.name.trim() || names.has(fold(item.name)) || !count(item.revision) || !count(item.updatedAt) || !Array.isArray(item.jobIds) || !item.jobIds.length || item.jobIds.length > WORKSPACE_LIMITS.setTasks || item.jobIds.some(id => !idText(id)) || new Set(item.jobIds).size !== item.jobIds.length) return undefined;
      ids.add(item.id); names.add(fold(item.name));
      sets.push({ id: item.id, name: item.name, revision: item.revision, updatedAt: item.updatedAt, jobIds: [...item.jobIds] as string[] });
    }
    const rows = Object.entries(data.annotations);
    if (rows.length > WORKSPACE_LIMITS.annotations) return undefined;
    for (const [id, item] of rows) {
      if (!idText(id) || !object(item) || !plainText(item.notes, WORKSPACE_LIMITS.noteLength) || !count(item.updatedAt) || !Array.isArray(item.labels) || item.labels.length > WORKSPACE_LIMITS.labels || item.labels.some(label => !plainText(label, WORKSPACE_LIMITS.labelLength) || !label.trim())) return undefined;
      annotations[id] = { notes: item.notes, labels: [...new Map((item.labels as string[]).map(label => [fold(label), label.trim()])).values()], updatedAt: item.updatedAt };
    }
    return { version: 1, revision: data.revision, views, sets, annotations };
  } catch { return undefined; }
}

export function readWorkspacePreferences(storage: WorkspaceStorage): WorkspaceRead {
  try {
    const raw = storage.getItem(WORKSPACE_STORAGE_KEY);
    const current = parseWorkspacePreferences(raw);
    if (current) return { value: current };
    const previousRaw = storage.getItem(WORKSPACE_BACKUP_KEY);
    const previous = previousRaw === null ? undefined : parseWorkspacePreferences(previousRaw);
    if (previous) return { value: previous, warning: "recovered" };
    return { value: blank(), warning: "corrupt" };
  } catch { return { value: blank(), warning: "unavailable" }; }
}

const nameOf = (name: string) => {
  const value = name.trim();
  if (!plainText(value, WORKSPACE_LIMITS.nameLength) || !value || /[\r\n\t]/.test(value)) throw new Error("名称需要 1–60 个字符，且不能包含换行");
  return value;
};

export class WindowsWorkspaceStore {
  private state: WorkspaceRead;
  private readonly listeners = new Set<() => void>();
  constructor(private readonly storage: WorkspaceStorage, private readonly uuid: () => string = () => crypto.randomUUID(), private readonly now: () => number = Date.now) {
    this.state = readWorkspacePreferences(storage);
  }
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  refresh = () => { this.state = readWorkspacePreferences(this.storage); this.listeners.forEach(listener => listener()); };
  private commit(change: (current: WorkspacePreferences) => WorkspacePreferences) {
    const read = readWorkspacePreferences(this.storage);
    if (read.warning === "corrupt") throw new Error("本机工作台数据无法读取，原数据已保留，请恢复数据后再保存");
    if (read.warning === "unavailable") throw new Error("本机存储暂不可用，修改尚未保存");
    const next = change(read.value);
    next.revision = read.value.revision + 1;
    const serialized = JSON.stringify(next);
    if (serialized.length > WORKSPACE_STORAGE_LIMIT) throw new Error("本机工作台数据已达容量上限，请精简备注或删除不再需要的记录");
    const validated = parseWorkspacePreferences(serialized);
    if (!validated) throw new Error("工作台数据格式无效，修改尚未保存");
    try {
      // Save only verified data as the fallback generation; never back up corrupt bytes.
      this.storage.setItem(WORKSPACE_BACKUP_KEY, JSON.stringify(read.value));
      this.storage.setItem(WORKSPACE_STORAGE_KEY, serialized);
    } catch { throw new Error("本机存储写入失败，修改尚未保存，请保留输入并重试"); }
    this.state = { value: validated };
    this.listeners.forEach(listener => listener());
  }
  saveView(name: string, view: TaskView, edit?: { id: string; revision: number }): SavedTaskView {
    const cleanName = nameOf(name), clean = cleanTaskView(view);
    if (!clean) throw new Error("请先修正搜索条件，再保存视图");
    let saved!: SavedTaskView;
    this.commit(current => {
      const old = edit && current.views.find(item => item.id === edit.id);
      if (edit && (!old || old.revision !== edit.revision)) throw new Error("视图已被修改，请重新打开后再保存");
      if (!edit && current.views.length >= WORKSPACE_LIMITS.views) throw new Error("最多保存 25 个任务视图");
      if (current.views.some(item => item.id !== edit?.id && fold(item.name) === fold(cleanName))) throw new Error("已有同名视图，请换一个名称");
      saved = { id: edit?.id || this.uuid(), name: cleanName, view: clean, updatedAt: this.now(), revision: (old?.revision || 0) + 1 };
      return { ...current, views: old ? current.views.map(item => item.id === old.id ? saved : item) : [...current.views, saved] };
    });
    return saved;
  }
  removeView(id: string, revision: number) {
    this.commit(current => {
      const previous = current.views.find(item => item.id === id);
      if (!previous || previous.revision !== revision) throw new Error("视图已被修改，请重新打开后再保存");
      return { ...current, views: current.views.filter(item => item.id !== id) };
    });
  }
  saveSet(name: string, jobIds: string[], edit?: { id: string; revision: number }): WorkspaceSet {
    const cleanName = nameOf(name), unique = [...new Set(jobIds)];
    if (!unique.length || unique.length > WORKSPACE_LIMITS.setTasks || unique.some(id => !idText(id))) throw new Error("工作集需要 1–50 个有效会话");
    let saved!: WorkspaceSet;
    this.commit(current => {
      const old = edit && current.sets.find(item => item.id === edit.id);
      if (edit && (!old || old.revision !== edit.revision)) throw new Error("工作集已被修改，请重新打开后再保存");
      if (!edit && current.sets.length >= WORKSPACE_LIMITS.sets) throw new Error("最多保存 20 个工作集");
      if (current.sets.some(item => item.id !== edit?.id && fold(item.name) === fold(cleanName))) throw new Error("已有同名工作集，请换一个名称");
      saved = { id: edit?.id || this.uuid(), name: cleanName, jobIds: unique, updatedAt: this.now(), revision: (old?.revision || 0) + 1 };
      return { ...current, sets: old ? current.sets.map(item => item.id === old.id ? saved : item) : [...current.sets, saved] };
    });
    return saved;
  }
  removeSet(id: string, revision: number) {
    this.commit(current => {
      const old = current.sets.find(item => item.id === id);
      if (!old || old.revision !== revision) throw new Error("工作集已被修改，请重新打开后再保存");
      return { ...current, sets: current.sets.filter(item => item.id !== id) };
    });
  }
  saveAnnotation(id: string, input: { notes: string; labels: string[] }, base: string): TaskAnnotation | undefined {
    if (!idText(id) || !plainText(input.notes, WORKSPACE_LIMITS.noteLength)) throw new Error("备注最多 8000 个字符，且需要有效会话");
    const labels = taskLabels(input.labels);
    let saved: TaskAnnotation | undefined;
    this.commit(current => {
      const old = Object.hasOwn(current.annotations, id) ? current.annotations[id] : undefined;
      if (annotationSignature(old) !== base) throw new Error("这条备注已更新，当前草稿已保留，请对照已保存版本后重试");
      const annotations = { ...current.annotations };
      if (!input.notes.trim() && !labels.length) delete annotations[id];
      else {
        if (!old && Object.keys(annotations).length >= WORKSPACE_LIMITS.annotations) throw new Error("最多为 400 个会话保存备注，请清理不再需要的记录");
        saved = { notes: input.notes, labels, updatedAt: this.now() };
        annotations[id] = saved;
      }
      return { ...current, annotations };
    });
    return saved;
  }
}

export function sameTaskView(left: TaskView, right: TaskView) {
  const a = cleanTaskView(left), b = cleanTaskView(right);
  return !!a && !!b && JSON.stringify({ ...a, states: [...a.states].sort() }) === JSON.stringify({ ...b, states: [...b.states].sort() });
}
