import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { atomicWrite } from "../core/store";
import { WindowsUncertainWrite, writeWindowsBackup, writeWindowsJson } from "./windows-durable-json";
import { continuityStateSchema, type ContinuityState } from "../shared/windows-continuity";

export function continuityFingerprint(value: unknown): string {
  const canonical = (entry: unknown): unknown => Array.isArray(entry) ? entry.map(canonical) : entry && typeof entry === "object" ? Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => [key, canonical(value)])) : entry;
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
const initial = (): ContinuityState => ({ schemaVersion: 1, revision: 0, handoffs: [], decisions: [], versions: [], publications: [], receipts: [] });
const MAX_BYTES = 32 * 1024 * 1024;
type Disk = { kind: "missing" | "invalid" | "valid"; text?: string; state?: ContinuityState };
export class WindowsContinuityStore {
  readonly file: string; readonly previous: string;
  state = initial(); issue?: string;
  private ready = false; private loading?: Promise<void>; private physical?: string; private valid?: string; private chain: Promise<unknown> = Promise.resolve();
  constructor(root: string, private options: { platform?: NodeJS.Platform; write?: typeof atomicWrite } = {}) { this.file = path.join(root, "windows-continuity.json"); this.previous = path.join(root, "windows-continuity.previous.json"); }
  windows() { if ((this.options.platform ?? process.platform) !== "win32") throw Error("工作交接与决策管理仅在 Windows 可用"); }
  private async disk(file: string): Promise<Disk> {
    try {
      const info = await fs.lstat(file); if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_BYTES) throw Error("交接与决策记录必须是容量范围内的本机普通文件");
      const text = await fs.readFile(file, "utf8"); if (Buffer.byteLength(text) > MAX_BYTES) throw Error("交接与决策记录超过容量，原记录已保留");
      try {
        const state = continuityStateSchema.parse(JSON.parse(text));
        for (const handoff of state.handoffs) { const { fingerprint, capturedAt: _at, ...body } = handoff.frame; if (continuityFingerprint(body) !== fingerprint || handoff.projectId !== handoff.frame.selection.projectId || handoff.itemId !== handoff.frame.selection.itemId) throw Error("handoff integrity"); }
        if (state.versions.some(version => !state.decisions.some(decision => decision.id === version.decisionId)) || state.publications.some(publication => !state.decisions.some(decision => decision.id === publication.decisionId))) throw Error("reference integrity");
        return { kind: "valid", text, state };
      } catch { return { kind: "invalid", text }; }
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" }; throw error; }
  }
  async load(force = false) {
    this.windows(); if (this.ready && !force) return; if (this.loading) return this.loading;
    const load = async () => {
      const primary = await this.disk(this.file);
      if (primary.kind === "valid") { this.state = primary.state!; this.physical = primary.text; this.valid = primary.text; this.issue = undefined; this.ready = true; return; }
      const previous = await this.disk(this.previous);
      if (previous.kind === "valid") { this.state = previous.state!; this.physical = primary.text; this.valid = previous.text; this.issue = "已从上一版恢复交接与决策记录，原异常文件将在再次保存前保留。"; this.ready = true; return; }
      if (primary.kind === "missing" && previous.kind === "missing") { if (this.valid !== undefined) throw Error("已保存的交接与决策文件已丢失，内存记录已保留。"); this.state = initial(); this.physical = undefined; this.valid = undefined; this.issue = undefined; this.ready = true; return; }
      throw Error("交接与决策记录和备份无法读取，原文件已保留；请恢复后重试。");
    };
    this.loading = load(); try { await this.loading; } finally { this.loading = undefined; }
  }
  enqueue<T>(action: () => Promise<T>) { const next = this.chain.catch(() => {}).then(async () => { await this.load(); return action(); }); this.chain = next; return next; }
  async read() { await this.chain.catch(() => {}); await this.load(); return this.state; }
  async reload() { return this.enqueue(async () => { await this.load(true); return this.state; }); }
  async drain() { await Promise.allSettled([this.chain, this.loading]); }
  async commit(next: ContinuityState) {
    const checked = continuityStateSchema.parse(next), text = JSON.stringify(checked); if (Buffer.byteLength(text) > MAX_BYTES) throw Error("交接与决策存储已满，请导出并检查保留记录。");
    const current = await this.disk(this.file); if (current.text !== this.physical) { this.ready = false; throw Error("交接与决策文件已在其他窗口更新，请重新读取后核对。"); }
    if (current.kind === "invalid") await fs.copyFile(this.file, `${this.file}.invalid-${randomUUID()}.json`, constants.COPYFILE_EXCL);
    const previous = await this.disk(this.previous); if (previous.kind === "invalid") await fs.copyFile(this.previous, `${this.previous}.invalid-${randomUUID()}.json`, constants.COPYFILE_EXCL);
    if (this.valid !== undefined) await writeWindowsBackup(this.previous, this.valid, this.options.write);
    try { await writeWindowsJson(this.file, text, this.physical, this.options.write); }
    catch (error) { if (error instanceof WindowsUncertainWrite) this.ready = false; throw error; }
    this.state = checked; this.physical = text; this.valid = text; this.issue = undefined;
  }
}
