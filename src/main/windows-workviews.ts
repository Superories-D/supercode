import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { atomicWrite } from "../core/store";
import { writeWindowsBackup, writeWindowsJson, WindowsUncertainWrite } from "./windows-durable-json";
import { defaultWindowsPortfolioFilter, windowsWorkviewsStateSchema, windowsWorkviewSaveSchema, windowsWorkviewRemoveSchema, windowsWorkviewSessionSaveSchema, windowsWorkviewAttentionSaveSchema, windowsWorkviewVisitSchema, windowsWorkviewHistoryMoveSchema, windowsWorkviewHistoryRemoveSchema, workvisitTarget, type WindowsWorkviewsState, type WindowsWorkviewsView } from "../shared/windows-workviews";
import { defaultWindowsNavigatorPreferences, windowsNavigationKey, windowsNavigatorVisitSchema, windowsNavigatorPinSchema, windowsNavigatorPreferencesInputSchema } from "../shared/windows-navigation";

const MAX_BYTES = 2 * 1024 * 1024;
const initial = (): WindowsWorkviewsState => ({ schemaVersion: 1, revision: 0, views: [], session: { filter: defaultWindowsPortfolioFilter(), page: 0 }, attention: { query: "", kind: "all" }, navigator: defaultWindowsNavigatorPreferences(), history: [], historyIndex: -1, receipts: [] });
const normalizeName = (value: string) => value.normalize("NFKC").toLocaleLowerCase();
function canonical(value: unknown): unknown { if (Array.isArray(value)) return value.map(canonical); if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)])); return value; }
function fingerprint(value: unknown) { return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex"); }
interface RecordRead { kind: "valid" | "missing" | "invalid"; text?: string; state?: WindowsWorkviewsState; }

/** Windows personal organization only. It never changes a task, admission,
 * review, or recovery intent. Saved view filters are re-evaluated on live data. */
export class WindowsWorkviews {
  readonly file: string; readonly previous: string;
  private state = initial(); private lastGood?: string; private physical?: string; private issue?: string;
  private ready = false; private loading?: Promise<void>; private operations: Promise<unknown> = Promise.resolve();
  constructor(root: string, private readonly options: { platform?: NodeJS.Platform; write?: typeof atomicWrite; now?: () => number } = {}) { this.file = path.join(root, "windows-workviews.json"); this.previous = path.join(root, "windows-workviews.previous.json"); }
  private windows() { if ((this.options.platform ?? process.platform) !== "win32") throw Error("项目组合与事项视图仅在 Windows 可用"); }
  private async readRecord(file: string): Promise<RecordRead> {
    try {
      const info = await fs.lstat(file); if (!info.isFile() || info.isSymbolicLink()) throw Error("工作视图记录必须是本机普通文件");
      if (info.size > MAX_BYTES) throw Error("工作视图记录超过可读取容量，原文件已保留");
      const text = await fs.readFile(file, "utf8"); if (Buffer.byteLength(text) > MAX_BYTES) throw Error("工作视图记录超过可读取容量，原文件已保留");
      const result = windowsWorkviewsStateSchema.safeParse(JSON.parse(text)); return result.success ? { kind: "valid", state: result.data, text } : { kind: "invalid", text };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
      if (error instanceof SyntaxError) return { kind: "invalid", text: await fs.readFile(file, "utf8") };
      throw error;
    }
  }
  private async load(force = false): Promise<void> {
    this.windows(); if (this.ready && !force) return; if (this.loading) return this.loading;
    const work = async () => {
      const primary = await this.readRecord(this.file);
      if (primary.kind === "valid") { this.state = primary.state!; this.lastGood = primary.text; this.physical = primary.text; this.issue = undefined; this.ready = true; return; }
      const previous = await this.readRecord(this.previous);
      if (previous.kind === "valid") { this.state = previous.state!; this.lastGood = previous.text; this.physical = primary.text; this.issue = "已从上一版恢复工作视图；下次保存将修复当前记录。"; this.ready = true; return; }
      if (primary.kind === "missing" && previous.kind === "missing") {
        if (this.lastGood !== undefined) throw Error("已保存的工作视图记录已丢失，内存内容已保留，请恢复文件后重试。");
        this.state = initial(); this.lastGood = undefined; this.physical = undefined; this.issue = undefined; this.ready = true; return;
      }
      throw Error("工作视图与备份无法读取，原记录已保留；请恢复记录后重试。");
    };
    const promise = work(); this.loading = promise; try { await promise; } finally { if (this.loading === promise) this.loading = undefined; }
  }
  private view(resultId?: string): WindowsWorkviewsView { const { receipts: _receipts, ...view } = this.state; return structuredClone({ ...view, ...(this.issue ? { issue: this.issue } : {}), ...(resultId ? { resultId } : {}) }); }
  async read(): Promise<WindowsWorkviewsView> { await this.operations.catch(() => {}); await this.load(); return this.view(); }
  async reload(): Promise<WindowsWorkviewsView> { return this.enqueue(async () => { await this.load(true); return this.view(); }); }
  private enqueue<T>(operation: () => Promise<T>): Promise<T> { const next = this.operations.catch(() => {}).then(operation); this.operations = next; return next; }
  async drain() { await Promise.allSettled([this.operations, this.loading]); }
  private async preserve(file: string) { await fs.copyFile(file, `${file}.invalid-${randomUUID()}.json`, constants.COPYFILE_EXCL); }
  private async commit(next: WindowsWorkviewsState) {
    const serialized = JSON.stringify(windowsWorkviewsStateSchema.parse(next)); if (Buffer.byteLength(serialized) > MAX_BYTES) throw Error("工作视图保存空间已满，请精简视图或位置历史。");
    const current = await this.readRecord(this.file);
    if (current.text !== this.physical) { this.ready = false; throw Error("工作视图文件已被更新，请重新读取后合并个人设置。"); }
    if (current.kind === "invalid") await this.preserve(this.file);
    const backup = await this.readRecord(this.previous); if (backup.kind === "invalid") await this.preserve(this.previous);
    if (this.lastGood !== undefined) await writeWindowsBackup(this.previous, this.lastGood, this.options.write);
    try { await writeWindowsJson(this.file, serialized, this.physical, this.options.write); }
    catch (error) { if (error instanceof WindowsUncertainWrite) this.ready = false; throw error; }
    this.state = next; this.lastGood = serialized; this.physical = serialized; this.issue = undefined;
  }
  private async mutate(command: string, input: { requestId: string; expectedRevision: number }, change: (next: WindowsWorkviewsState) => string | undefined) {
    return this.enqueue(async () => {
      await this.load(); const signature = fingerprint(input), existing = this.state.receipts.find(receipt => receipt.requestId === input.requestId);
      if (existing) { if (existing.command !== command || existing.fingerprint !== signature) throw Error("这个视图请求身份已用于其他内容，请保留原请求后重试。"); return this.view(existing.resultId); }
      if (this.state.revision !== input.expectedRevision) throw Error("个人视图已经更新，请读取最新版本后重新确认修改。");
      const next = structuredClone(this.state), resultId = change(next); next.revision++;
      next.receipts.push({ requestId: input.requestId, command, fingerprint: signature, ...(resultId ? { resultId } : {}) }); next.receipts = next.receipts.slice(-1000);
      await this.commit(next); return this.view(resultId);
    });
  }
  async handle(command: string, args?: unknown): Promise<WindowsWorkviewsView> {
    this.windows();
    if (command === "windows.workviews.read") return this.read();
    if (command === "windows.workviews.reload") return this.reload();
    if (command === "windows.workviews.view.save") {
      const input = windowsWorkviewSaveSchema.parse(args);
      return this.mutate(command, input, next => {
        const old = input.id ? next.views.find(view => view.id === input.id) : undefined;
        if (input.id && !old) throw Error("这个保存视图已不存在，请另存为新视图。");
        if (next.views.some(view => view.id !== input.id && normalizeName(view.name) === normalizeName(input.name))) throw Error("已有同名项目视图，请使用其他名称。");
        if (!old && next.views.length >= 25) throw Error("最多保存 25 个项目组合视图。");
        const at = this.options.now?.() ?? Date.now(), id = old?.id ?? randomUUID();
        const view = { id, revision: (old?.revision ?? 0) + 1, name: input.name, filter: structuredClone(input.filter), createdAt: old?.createdAt ?? at, updatedAt: at };
        if (old) next.views[next.views.indexOf(old)] = view; else next.views.push(view);
        next.session = { ...next.session, filter: structuredClone(input.filter), selectedViewId: id, page: 0 }; return id;
      });
    }
    if (command === "windows.workviews.view.remove") {
      const input = windowsWorkviewRemoveSchema.parse(args); return this.mutate(command, input, next => {
        if (!next.views.some(view => view.id === input.id)) throw Error("这个保存视图已不存在，请刷新列表。");
        next.views = next.views.filter(view => view.id !== input.id); if (next.session.selectedViewId === input.id) delete next.session.selectedViewId; return input.id;
      });
    }
    if (command === "windows.workviews.session.save") {
      const input = windowsWorkviewSessionSaveSchema.parse(args); return this.mutate(command, input, next => {
        if (input.session.selectedViewId && !next.views.some(view => view.id === input.session.selectedViewId)) throw Error("当前选择的保存视图已不存在，请重新选择。");
        next.session = structuredClone(input.session); return input.session.focus?.itemId;
      });
    }
    if (command === "windows.workviews.attention.save") {
      const input = windowsWorkviewAttentionSaveSchema.parse(args); return this.mutate(command, input, next => { next.attention = structuredClone(input.attention); return undefined; });
    }
    if (command === "windows.workviews.visit") {
      const input = windowsWorkviewVisitSchema.parse(args); return this.mutate(command, input, next => {
        const current = next.history[next.historyIndex];
        if (current && windowsNavigationKey(workvisitTarget(current)) === windowsNavigationKey({ kind: "work", ...input.location })) { next.session.focus = structuredClone(input.location); return current.id; }
        const visit = { id: randomUUID(), location: structuredClone(input.location), at: this.options.now?.() ?? Date.now() };
        next.history = [...next.history.slice(0, next.historyIndex + 1), visit].slice(-80); next.historyIndex = next.history.length - 1; next.session.focus = structuredClone(input.location); return visit.id;
      });
    }
    if (command === "windows.workviews.history.move") {
      const input = windowsWorkviewHistoryMoveSchema.parse(args); return this.mutate(command, input, next => {
        const index = next.history.findIndex(entry => entry.id === input.entryId); if (index < 0) throw Error("这个工作位置已不在历史中，请重新选择。");
        next.historyIndex = index; if (next.history[index].location) next.session.focus = structuredClone(next.history[index].location); return input.entryId;
      });
    }
    if (command === "windows.workviews.history.remove") {
      const input = windowsWorkviewHistoryRemoveSchema.parse(args); return this.mutate(command, input, next => {
        const index = next.history.findIndex(entry => entry.id === input.entryId); if (index < 0) throw Error("这个工作位置已不在历史中，请重新选择。");
        const currentId = next.history[next.historyIndex]?.id; next.history.splice(index, 1);
        next.historyIndex = next.history.length ? Math.max(0, currentId === input.entryId ? Math.min(index, next.history.length - 1) : next.history.findIndex(entry => entry.id === currentId)) : -1;
        if (currentId === input.entryId) delete next.session.focus;
        return input.entryId;
      });
    }
    if (command === "windows.workviews.navigator.visit") {
      const input = windowsNavigatorVisitSchema.parse(args); return this.mutate(command, input, next => {
        const current = next.history[next.historyIndex], same = current && windowsNavigationKey(workvisitTarget(current)) === windowsNavigationKey(input.target);
        const location = input.target.kind === "work" && !input.target.reference ? { projectId: input.target.projectId, itemId: input.target.itemId, runId: input.target.runId, tab: input.target.tab } : undefined;
        if (location) next.session.focus = structuredClone(location);
        if (same) { current.label = input.label; current.detail = input.detail; return current.id; }
        const visit = { id: randomUUID(), at: this.options.now?.() ?? Date.now(), target: input.target, label: input.label, detail: input.detail, ...(location ? { location } : {}) };
        next.history = [...next.history.slice(0, next.historyIndex + 1), visit].slice(-80); next.historyIndex = next.history.length - 1; return visit.id;
      });
    }
    if (command === "windows.workviews.navigator.pin") {
      const input = windowsNavigatorPinSchema.parse(args); return this.mutate(command, input, next => {
        const key = windowsNavigationKey(input.target), old = next.navigator.pins.findIndex(pin => windowsNavigationKey(pin.target) === key);
        if (!input.pinned) { next.navigator.pins = next.navigator.pins.filter(pin => windowsNavigationKey(pin.target) !== key); return undefined; }
        if (old < 0 && next.navigator.pins.length >= 30) throw Error("最多固定 30 个工作入口，请先取消其他固定入口。");
        const pin = { target: input.target, label: input.label, detail: input.detail, at: this.options.now?.() ?? Date.now() };
        if (old < 0) next.navigator.pins.push(pin); else next.navigator.pins[old] = pin; return undefined;
      });
    }
    if (command === "windows.workviews.navigator.preferences") {
      const input = windowsNavigatorPreferencesInputSchema.parse(args); return this.mutate(command, input, next => { next.navigator = { ...next.navigator, query: input.query, group: input.group, ...(input.focusedKey ? { focusedKey: input.focusedKey } : { focusedKey: undefined }) }; return undefined; });
    }
    throw Error("不支持的个人工作视图命令");
  }
}
