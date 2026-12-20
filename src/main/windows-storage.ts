import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { atomicWrite } from "../core/store";
import { redact } from "../core/redact";
import { vaultPathSchema } from "../shared/vault";
import { STORAGE_LIMITS, storageStateSchema, storageObjectSchema, type WindowsStorageState, type WindowsStorageObject, type WindowsStorageScan, type WindowsStoragePreview, type WindowsStorageReceipt, type WindowsStorageView, type WindowsStoragePurgePreview } from "../shared/windows-storage";
import { writeWindowsJson, WindowsUncertainWrite } from "./windows-durable-json";
import { workbenchFingerprint } from "./windows-workbench-store";
import { storageCandidatePath, storageOwnerSnapshot, storageProtected, type StorageOwnerSnapshot } from "./windows-storage-sources";

const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/), revision = z.number().int().nonnegative();
const intentSchema = z.object({ requestId: id, expectedRevision: revision, previewId: id, fingerprint: digest }).strict();
const errorText = (error: unknown) => redact(error instanceof Error ? error.message : String(error)).slice(0, 4000);
const samePath = (left: string, right: string) => process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
const stamp = (value: Awaited<ReturnType<typeof fs.lstat>>) => `${value.dev}:${value.ino}:${value.size}:${value.mtimeMs}:${value.ctimeMs}`;
const exists = async (file: string) => { try { await fs.lstat(file); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; } };
export interface WindowsStorageOptions {
  root: string; now?: () => number; changed?: () => void; write?: typeof atomicWrite;
  testAdapter?: { beforeMove?: (source: string, destination: string) => Promise<void>; beforeUnlink?: (file: string) => Promise<void> };
}
export class WindowsStorage {
  private root: string; private canonicalRoot?: string; private canonicalDataRoot?: string; private indexText?: string;
  private state: WindowsStorageState = { version: 1, revision: 0, receipts: [] }; private issue?: string; private uncertain = false;
  private loaded = false; private loading?: Promise<void>; private closing = false; private chain: Promise<unknown> = Promise.resolve();
  private scanValue?: WindowsStorageScan; private previews = new Map<string, WindowsStoragePreview>(); private purges = new Map<string, WindowsStoragePurgePreview>();
  private active?: { id: string; kind: "scan" | "quarantine" | "restore" | "purge"; path?: string; controller: AbortController };
  constructor(private options: WindowsStorageOptions) { this.root = path.join(options.root, "windows-storage"); }
  private now() { return this.options.now?.() ?? Date.now(); }
  private available() { if (process.platform !== "win32" && !this.options.testAdapter) throw Error("空间管理仅支持 Windows"); }
  private notify() { try { this.options.changed?.(); } catch {} }
  private queue<T>(action: () => Promise<T>) { const result = this.chain.then(action); this.chain = result.catch(() => {}); return result; }
  private writable(expected?: number) { if (this.issue || this.closing || this.uncertain) throw Error(this.issue || "空间管理服务正在关闭"); if (expected !== undefined && expected !== this.state.revision) throw Error("空间回收记录已变化，请刷新后确认"); }
  private get index() { return path.join(this.root, "index.json"); }
  private source(value: WindowsStorageObject) { if (!storageCandidatePath(value.path)) throw Error("此路径不属于可回收的临时存储"); return path.join(this.options.root, ...value.path.split("/")); }
  private holding(receipt: WindowsStorageReceipt, value: WindowsStorageObject) { return path.join(this.root, "quarantine", receipt.id, value.id, "payload"); }
  private async guardRoot() {
    if (!this.canonicalRoot || !this.canonicalDataRoot || !samePath(await fs.realpath(this.root), this.canonicalRoot) || !samePath(await fs.realpath(this.options.root), this.canonicalDataRoot) || (await fs.lstat(this.root)).isSymbolicLink()) throw Error("空间管理目录已变化或被重定向");
  }
  private async canonical(file: string, base: string) {
    const relative = path.relative(base, file); if (relative.startsWith("..") || path.isAbsolute(relative)) throw Error("空间对象超出私有存储边界");
    const expected = path.join(await fs.realpath(base), relative);
    if (!samePath(await fs.realpath(file), expected)) throw Error("空间对象包含链接或目录重定向");
  }
  private async commit(next: WindowsStorageState) {
    const checked = storageStateSchema.parse(next); for (const receipt of checked.receipts) for (const object of receipt.objects) { if (!storageCandidatePath(object.path) || this.objectFingerprint(object) !== object.fingerprint) throw Error("空间回收清单指纹或路径无效"); }
    const text = JSON.stringify(checked); if (Buffer.byteLength(text) > 32 * 1024 * 1024) throw Error("空间回收回执超过容量上限"); await this.guardRoot();
    try { await writeWindowsJson(this.index, text, this.indexText, this.options.write); } catch (error) { if (error instanceof WindowsUncertainWrite) { this.uncertain = true; this.issue = error.message; } throw error; }
    this.state = checked; this.indexText = text; this.notify();
  }
  private async change(action: (state: WindowsStorageState) => void) { const next = structuredClone(this.state); action(next); next.revision++; await this.commit(next); }
  private objectFingerprint(value: Omit<WindowsStorageObject, "fingerprint"> | WindowsStorageObject) { return workbenchFingerprint({ path: value.path, kind: value.kind, bytes: value.bytes, files: value.files, directories: value.directories }); }
  private async inventory(file: string, relative: string, identity: string = randomUUID(), signal?: AbortSignal): Promise<WindowsStorageObject> {
    vaultPathSchema.parse(relative); const rootStat = await fs.lstat(file); if (rootStat.isSymbolicLink() || (!rootStat.isFile() && !rootStat.isDirectory()) || rootStat.nlink > 1 && rootStat.isFile()) throw Error("空间对象包含链接或特殊文件");
    const files: WindowsStorageObject["files"] = [], directories: string[] = []; let bytes = 0, modifiedAt = rootStat.mtimeMs;
    const readFile = async (absolute: string, name: string) => {
      signal?.throwIfAborted(); vaultPathSchema.parse(name); const before = await fs.lstat(absolute);
      if (!before.isFile() || before.isSymbolicLink() || before.nlink > 1) throw Error("空间对象包含链接或特殊文件");
      if (files.length >= STORAGE_LIMITS.files || bytes + before.size > STORAGE_LIMITS.bytes) throw Error("空间对象超过安全扫描容量");
      const handle = await fs.open(absolute, "r"), hash = createHash("sha256"); let count = 0;
      try { if (stamp(await handle.stat()) !== stamp(before)) throw Error("空间对象在扫描期间发生变化"); const chunk = Buffer.alloc(128 * 1024); while (true) { signal?.throwIfAborted(); const result = await handle.read(chunk, 0, chunk.length, null); if (!result.bytesRead) break; hash.update(chunk.subarray(0, result.bytesRead)); count += result.bytesRead; if (bytes + count > STORAGE_LIMITS.bytes) throw Error("空间对象超过安全扫描容量"); } if (stamp(await handle.stat()) !== stamp(before) || stamp(await fs.lstat(absolute)) !== stamp(before) || count !== before.size) throw Error("空间对象在扫描期间发生变化"); }
      finally { await handle.close(); }
      modifiedAt = Math.max(modifiedAt, before.mtimeMs); bytes += count; files.push({ path: name, bytes: count, sha256: hash.digest("hex") });
    };
    const walk = async (directory: string, prefix: string) => {
      signal?.throwIfAborted(); await this.canonical(directory, file); const stat = await fs.lstat(directory); if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("空间对象包含链接或目录重定向"); modifiedAt = Math.max(modifiedAt, stat.mtimeMs);
      const names = (await fs.readdir(directory)).sort(); if (files.length + directories.length + names.length > STORAGE_LIMITS.files) throw Error("空间对象超过安全扫描容量");
      for (const name of names) { const relativeName = prefix ? `${prefix}/${name}` : name; vaultPathSchema.parse(relativeName); const absolute = path.join(directory, name), child = await fs.lstat(absolute); if (child.isSymbolicLink()) throw Error("空间对象包含链接或特殊文件"); if (child.isDirectory()) { directories.push(relativeName); await walk(absolute, relativeName); } else await readFile(absolute, relativeName); }
      if (JSON.stringify((await fs.readdir(directory)).sort()) !== JSON.stringify(names)) throw Error("空间对象在扫描期间发生变化");
    };
    if (rootStat.isDirectory()) await walk(file, ""); else await readFile(file, "payload");
    files.sort((left, right) => left.path.localeCompare(right.path, "en")); directories.sort();
    const base = { id: identity, path: relative, kind: rootStat.isDirectory() ? "directory" as const : "file" as const, bytes, modifiedAt: Math.max(0, modifiedAt), files, directories };
    return storageObjectSchema.parse({ ...base, fingerprint: this.objectFingerprint(base) });
  }
  private async owners() { await this.guardRoot(); const owners = await storageOwnerSnapshot(this.options.root); if (owners.issues.length) throw Error(owners.issues.join("；")); return owners; }
  private assertUnreferenced(value: WindowsStorageObject, owners: StorageOwnerSnapshot) { if (!storageCandidatePath(value.path) || storageProtected(value.path, owners)) throw Error("对象已有持久引用，禁止回收"); }
  private async check(value: WindowsStorageObject, file: string, signal?: AbortSignal) { const actual = await this.inventory(file, value.path, value.id, signal); if (actual.fingerprint !== value.fingerprint) throw Error("空间对象内容与确认清单不一致"); return actual; }
  async load() {
    this.available(); if (this.loaded) return; if (this.loading) return this.loading;
    this.loading = (async () => { try {
      await fs.mkdir(this.root, { recursive: true, mode: 0o700 }); if ((await fs.lstat(this.root)).isSymbolicLink()) throw Error("空间管理目录已变化或被重定向"); this.canonicalRoot = await fs.realpath(this.root); this.canonicalDataRoot = await fs.realpath(this.options.root);
      await fs.mkdir(path.join(this.root, "quarantine"), { recursive: true, mode: 0o700 }); await this.canonical(path.join(this.root, "quarantine"), this.root);
      try { const stat = await fs.lstat(this.index); if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1 || stat.size > 32 * 1024 * 1024) throw Error("空间回收索引无效"); const raw = await fs.readFile(this.index, "utf8"); this.state = storageStateSchema.parse(JSON.parse(raw)); for (const receipt of this.state.receipts) for (const value of receipt.objects) if (!storageCandidatePath(value.path) || this.objectFingerprint(value) !== value.fingerprint) throw Error("空间回收清单指纹或路径无效"); this.indexText = raw; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      for (const receipt of this.state.receipts.filter(value => !["restored", "purged"].includes(value.state))) await this.reconcile(receipt);
    } catch (error) { this.issue = `空间回收记录无法安全读取，原数据已保留：${errorText(error)}`; } this.loaded = true; })(); try { await this.loading; } finally { this.loading = undefined; }
  }
  async read(): Promise<WindowsStorageView> { await this.load(); return { revision: this.state.revision, receipts: structuredClone(this.state.receipts), scan: this.scanValue && structuredClone(this.scanValue), issue: this.issue, active: this.active && { id: this.active.id, kind: this.active.kind, path: this.active.path } }; }
  scan() { return this.queue(async () => {
    await this.load(); this.writable(); const operation = { id: randomUUID(), kind: "scan" as const, controller: new AbortController() }; this.active = operation; this.notify();
    try { await this.guardRoot(); const owners = await storageOwnerSnapshot(this.options.root), candidates: WindowsStorageObject[] = [], protectedPaths = [...owners.protected], issues = [...owners.issues]; let count = 0, bytes = 0, scannedEntries = 0, scannedBytes = 0;
      for (const owner of owners.owners) for (const area of ["staging", "requests"]) {
        const base = path.join(this.options.root, owner, area); if (!await exists(base)) continue;
        try { await this.canonical(base, this.options.root); if (!(await fs.lstat(base)).isDirectory() || (await fs.lstat(base)).isSymbolicLink()) throw Error("空间对象包含链接或目录重定向");
          for (const name of (await fs.readdir(base)).sort()) { operation.controller.signal.throwIfAborted(); if (++count > STORAGE_LIMITS.objects) throw Error("临时对象超过安全扫描数量"); const relative = `${owner}/${area}/${name}`;
            if (!storageCandidatePath(relative)) { protectedPaths.push({ path: relative, reason: "未识别的对象永久保留" }); continue; }
            const protection = storageProtected(relative, owners); if (protection) { protectedPaths.push(protection); continue; }
            try { if (scannedEntries >= STORAGE_LIMITS.files || scannedBytes >= STORAGE_LIMITS.bytes) throw Error("空间对象超过安全扫描容量"); if (this.active === operation) { this.active.path = relative; this.notify(); } const object = await this.inventory(path.join(base, name), relative, undefined, operation.controller.signal); scannedEntries += object.files.length + object.directories.length; scannedBytes += object.bytes; if (scannedEntries > STORAGE_LIMITS.files || scannedBytes > STORAGE_LIMITS.bytes) throw Error("空间对象超过安全扫描容量"); if (object.modifiedAt > this.now() - STORAGE_LIMITS.minimumAgeMs) { protectedPaths.push({ path: relative, reason: "最近 24 小时内发生变化", bytes: object.bytes }); continue; }
              if (bytes + object.bytes > STORAGE_LIMITS.bytes) throw Error("空间对象超过安全扫描容量"); bytes += object.bytes; candidates.push(object);
            } catch (error) { if (operation.controller.signal.aborted) throw error; protectedPaths.push({ path: relative, reason: errorText(error) }); issues.push(`${relative}: 无法完整核对，未允许清理`); }
          }
        } catch (error) { if (operation.controller.signal.aborted) throw error; issues.push(`${owner}/${area}: ${errorText(error)}`); }
      }
      await this.guardRoot(); const after = await storageOwnerSnapshot(this.options.root); if (after.fingerprint !== owners.fingerprint) issues.push("持久引用在扫描期间变化，请重新扫描");
      let freeBytes: number | undefined; try { const stat = await fs.statfs(this.options.root); freeBytes = Number(stat.bavail) * Number(stat.bsize); } catch {}
      const base = { id: operation.id, createdAt: this.now(), expiresAt: this.now() + 15 * 60000, ownerFingerprint: owners.fingerprint, candidates, protected: protectedPaths, issues, freeBytes, candidateBytes: bytes };
      this.scanValue = { ...base, fingerprint: workbenchFingerprint({ ownerFingerprint: base.ownerFingerprint, candidates: candidates.map(value => ({ path: value.path, fingerprint: value.fingerprint })), issues }) }; this.notify(); return structuredClone(this.scanValue);
    } finally { if (this.active === operation) this.active = undefined; this.notify(); }
  }); }
  async preview(input: unknown) {
    await this.load(); this.writable(); const value = z.object({ scanId: id, scanFingerprint: digest, paths: z.array(vaultPathSchema).min(1).max(STORAGE_LIMITS.batch) }).strict().parse(input), scan = this.scanValue;
    if (!scan || scan.id !== value.scanId || scan.fingerprint !== value.scanFingerprint || scan.expiresAt <= this.now() || scan.issues.length) throw Error("空间扫描已过期、变化或存在未解决问题");
    if (new Set(value.paths).size !== value.paths.length) throw Error("空间回收选择重复"); const objects = value.paths.map(relative => { const object = scan.candidates.find(row => row.path === relative); if (!object) throw Error("请选择扫描中已核对的对象"); return object; });
    const owners = await this.owners(); if (owners.fingerprint !== scan.ownerFingerprint) throw Error("持久引用已经变化，请重新扫描");
    for (const object of objects) { this.assertUnreferenced(object, owners); await this.canonical(this.source(object), this.options.root); const actual = await this.check(object, this.source(object)); if (actual.modifiedAt > this.now() - STORAGE_LIMITS.minimumAgeMs) throw Error("对象最近发生变化，暂不允许回收"); }
    const preview = { id: randomUUID(), fingerprint: workbenchFingerprint({ ownerFingerprint: owners.fingerprint, objects }), expiresAt: this.now() + 15 * 60000, scanFingerprint: scan.fingerprint, ownerFingerprint: owners.fingerprint, objects: structuredClone(objects), bytes: objects.reduce((sum, row) => sum + row.bytes, 0) }; while (this.previews.size >= 4) this.previews.delete(this.previews.keys().next().value!); this.previews.set(preview.id, preview); return structuredClone(preview);
  }
  quarantine(input: unknown) { const value = intentSchema.parse(input); return this.queue(async () => {
    await this.load(); const fingerprint = workbenchFingerprint(value), existing = this.state.receipts.find(row => row.requestId === value.requestId); if (existing) { if (existing.intentFingerprint !== fingerprint) throw Error("空间回收请求身份已用于其他内容"); return structuredClone(existing); }
    this.writable(value.expectedRevision); if (this.state.receipts.length >= STORAGE_LIMITS.receipts) throw Error("空间回收回执保留数量已达到上限"); const preview = this.previews.get(value.previewId); if (!preview || preview.fingerprint !== value.fingerprint || preview.expiresAt <= this.now()) throw Error("空间回收预览已过期或变化");
    const owners = await this.owners(); if (owners.fingerprint !== preview.ownerFingerprint) throw Error("持久引用已经变化，请重新扫描");
    const receipt: WindowsStorageReceipt = { id: randomUUID(), requestId: value.requestId, intentFingerprint: fingerprint, createdAt: this.now(), state: "moving", objects: structuredClone(preview.objects), moved: [], restored: [] };
    const operation = { id: receipt.id, kind: "quarantine" as const, controller: new AbortController() }; this.active = operation; this.notify();
    try { await this.change(next => next.receipts.push(receipt)); const home = path.join(this.root, "quarantine", receipt.id); await fs.mkdir(home, { mode: 0o700 }); await this.canonical(home, this.root);
      for (const object of receipt.objects) { operation.controller.signal.throwIfAborted(); this.assertUnreferenced(object, await this.owners()); const source = this.source(object), target = this.holding(receipt, object); await this.canonical(source, this.options.root); const actual = await this.check(object, source, operation.controller.signal); if (actual.modifiedAt > this.now() - STORAGE_LIMITS.minimumAgeMs) throw Error("对象最近发生变化，暂不允许回收");
        await fs.mkdir(path.dirname(target), { mode: 0o700 }); await this.canonical(path.dirname(target), this.root); if (await exists(target)) throw Error("隔离目标已存在，未覆盖"); await this.options.testAdapter?.beforeMove?.(source, target); operation.controller.signal.throwIfAborted(); await this.guardRoot(); this.assertUnreferenced(object, await this.owners()); await fs.rename(source, target); await this.canonical(target, this.root); await this.check(object, target, operation.controller.signal); this.assertUnreferenced(object, await this.owners()); await this.change(next => next.receipts.find(row => row.id === receipt.id)!.moved.push(object.id));
      }
      await this.change(next => Object.assign(next.receipts.find(row => row.id === receipt.id)!, { state: "quarantined", finishedAt: this.now(), issue: undefined })); this.scanValue = undefined; return structuredClone(this.state.receipts.find(row => row.id === receipt.id)!);
    } catch (error) { if (!this.uncertain && this.state.receipts.some(row => row.id === receipt.id)) await this.change(next => Object.assign(next.receipts.find(row => row.id === receipt.id)!, { state: "blocked", issue: errorText(error) })).catch(() => {}); throw error; }
    finally { this.previews.delete(value.previewId); if (this.active === operation) this.active = undefined; this.notify(); }
  }); }
  private async reconcile(receipt: WindowsStorageReceipt) {
    const moved: string[] = [], restored: string[] = []; const problems: string[] = [];
    for (const object of receipt.objects) { const source = this.source(object), target = this.holding(receipt, object); try { const original = await exists(source), held = await exists(target);
      if (original && held) throw Error("原位置与隔离区同时存在内容，需要人工核对");
      if (held) { await this.canonical(target, this.root); if (receipt.state !== "purging") await this.check(object, target); moved.push(object.id); }
      else if (original) { await this.canonical(source, this.options.root); await this.check(object, source); restored.push(object.id); }
      else if (receipt.state !== "purging") throw Error("原位置和隔离区均缺少已记录对象");
    } catch (error) { problems.push(errorText(error)); } }
    const state = receipt.state === "purging" ? "purging" : problems.length ? "blocked" : moved.length === receipt.objects.length ? "quarantined" : restored.length === receipt.objects.length ? "restored" : "blocked";
    const issue = problems.join("；") || (state === "blocked" ? "操作仅完成部分对象，可核对后撤销" : state === "purging" ? "永久移除尚未完成，确认后可继续原操作" : undefined);
    if (state !== receipt.state || JSON.stringify(moved) !== JSON.stringify(receipt.moved) || JSON.stringify(restored) !== JSON.stringify(receipt.restored) || issue !== receipt.issue) await this.change(next => Object.assign(next.receipts.find(row => row.id === receipt.id)!, { state, moved, restored, issue }));
  }
  recover(input: unknown) { const { id: identity } = z.object({ id }).strict().parse(input); return this.queue(async () => { await this.load(); this.writable(); const receipt = this.state.receipts.find(row => row.id === identity); if (!receipt) throw Error("空间回收回执不存在"); if (!["purged", "restored"].includes(receipt.state)) await this.reconcile(receipt); return structuredClone(this.state.receipts.find(row => row.id === identity)!); }); }
  undo(input: unknown) { const value = z.object({ requestId: id, expectedRevision: revision, id }).strict().parse(input); return this.queue(async () => {
    await this.load(); const receipt = this.state.receipts.find(row => row.id === value.id); if (!receipt) throw Error("空间回收回执不存在"); if (receipt.undoRequestId === value.requestId && receipt.state === "restored") return structuredClone(receipt); this.writable(value.expectedRevision); if (receipt.undoRequestId && receipt.undoRequestId !== value.requestId) throw Error("请继续原撤销请求"); if (["purging", "purged"].includes(receipt.state)) throw Error("已开始永久移除的对象不能撤销");
    const operation = { id: receipt.id, kind: "restore" as const, controller: new AbortController() }; this.active = operation; this.notify();
    try { await this.change(next => Object.assign(next.receipts.find(row => row.id === receipt.id)!, { state: "restoring", undoRequestId: value.requestId, issue: undefined }));
      for (const object of receipt.objects) { operation.controller.signal.throwIfAborted(); const source = this.source(object), held = this.holding(receipt, object); if (!await exists(held)) { if (await exists(source)) { await this.canonical(source, this.options.root); await this.check(object, source); continue; } throw Error("缺少需要撤销的隔离对象"); }
        await this.canonical(held, this.root); await this.check(object, held, operation.controller.signal); await this.canonical(path.dirname(source), this.options.root); if (await exists(source)) throw Error("原位置已被占用，撤销不会覆盖现有内容"); await this.options.testAdapter?.beforeMove?.(held, source); operation.controller.signal.throwIfAborted(); await this.guardRoot(); if (await exists(source)) throw Error("原位置已被占用，撤销不会覆盖现有内容"); await fs.rename(held, source); await this.check(object, source); await this.change(next => { const row = next.receipts.find(row => row.id === receipt.id)!; if (!row.restored.includes(object.id)) row.restored.push(object.id); });
      }
      await this.change(next => Object.assign(next.receipts.find(row => row.id === receipt.id)!, { state: "restored", finishedAt: this.now(), issue: undefined })); return structuredClone(this.state.receipts.find(row => row.id === receipt.id)!);
    } catch (error) { if (!this.uncertain) await this.change(next => Object.assign(next.receipts.find(row => row.id === receipt.id)!, { state: "blocked", issue: errorText(error) })).catch(() => {}); throw error; }
    finally { if (this.active === operation) this.active = undefined; this.notify(); }
  }); }
  async purgePreview(input: unknown) {
    await this.load(); this.writable(); const value = z.object({ id }).strict().parse(input), receipt = this.state.receipts.find(row => row.id === value.id); if (!receipt || !["quarantined", "purging"].includes(receipt.state)) throw Error("仅可移除已经隔离且可核对的对象"); const owners = await this.owners();
    for (const object of receipt.objects) { this.assertUnreferenced(object, owners); if (await exists(this.source(object))) throw Error("原位置已有新内容，必须先人工核对"); if (receipt.state !== "purging") { await this.canonical(this.holding(receipt, object), this.root); await this.check(object, this.holding(receipt, object)); } }
    const preview: WindowsStoragePurgePreview = { id: randomUUID(), receiptId: receipt.id, fingerprint: workbenchFingerprint({ receiptId: receipt.id, objects: receipt.objects }), expiresAt: this.now() + 15 * 60000, bytes: receipt.objects.reduce((sum, row) => sum + row.bytes, 0), files: receipt.objects.reduce((sum, row) => sum + row.files.length, 0), paths: receipt.objects.map(row => row.path) }; while (this.purges.size >= 4) this.purges.delete(this.purges.keys().next().value!); this.purges.set(preview.id, preview); return structuredClone(preview);
  }
  private async removeKnown(receipt: WindowsStorageReceipt, object: WindowsStorageObject, signal: AbortSignal) {
    const held = this.holding(receipt, object); if (!await exists(held)) return; await this.canonical(held, this.root);
    for (const file of object.files) { signal.throwIfAborted(); const absolute = object.kind === "file" ? held : path.join(held, ...file.path.split("/")); if (!await exists(absolute)) continue; await this.canonical(absolute, this.root);
      const actual = await this.inventory(absolute, object.path, object.id, signal); if (actual.files.length !== 1 || actual.files[0].sha256 !== file.sha256 || actual.files[0].bytes !== file.bytes) throw Error("隔离内容已变化，停止永久移除"); await this.options.testAdapter?.beforeUnlink?.(absolute); signal.throwIfAborted(); await this.guardRoot(); await this.canonical(absolute, this.root); this.assertUnreferenced(object, await this.owners()); if (await exists(this.source(object))) throw Error("原位置已有新内容，必须先人工核对"); const check = await this.inventory(absolute, object.path, object.id, signal); if (check.fingerprint !== actual.fingerprint) throw Error("隔离内容已变化，停止永久移除"); await this.canonical(absolute, this.root); await fs.unlink(absolute);
    }
    if (object.kind === "directory") { for (const directory of [...object.directories].sort((left, right) => right.split("/").length - left.split("/").length)) { const absolute = path.join(held, ...directory.split("/")); if (await exists(absolute)) { await this.canonical(absolute, this.root); await fs.rmdir(absolute); } } await fs.rmdir(held); }
  }
  purge(input: unknown) { const value = intentSchema.extend({ confirmation: id }).strict().parse(input); return this.queue(async () => {
    await this.load(); const existing = this.state.receipts.find(row => row.purgeRequestId === value.requestId); if (existing?.state === "purged") { if (existing.id !== value.confirmation || existing.purgeFingerprint !== value.fingerprint) throw Error("永久移除请求身份已用于其他内容"); return structuredClone(existing); }
    this.writable(value.expectedRevision); const preview = this.purges.get(value.previewId); if (!preview || preview.fingerprint !== value.fingerprint || preview.expiresAt <= this.now() || preview.receiptId !== value.confirmation) throw Error("永久移除预览已过期或缺少明确确认"); const receipt = this.state.receipts.find(row => row.id === preview.receiptId)!; if (!receipt || !["quarantined", "purging"].includes(receipt.state)) throw Error("仅可移除已经隔离且可核对的对象"); if (receipt.purgeRequestId && receipt.purgeRequestId !== value.requestId) throw Error("请继续原永久移除请求");
    const owners = await this.owners(); for (const object of receipt.objects) { this.assertUnreferenced(object, owners); if (await exists(this.source(object))) throw Error("原位置已有新内容，必须先人工核对"); if (receipt.state !== "purging") { await this.canonical(this.holding(receipt, object), this.root); await this.check(object, this.holding(receipt, object)); } }
    const operation = { id: receipt.id, kind: "purge" as const, controller: new AbortController() }; this.active = operation; this.notify();
    try { await this.change(next => Object.assign(next.receipts.find(row => row.id === receipt.id)!, { state: "purging", purgeRequestId: value.requestId, purgeFingerprint: value.fingerprint, issue: undefined }));
      for (const object of receipt.objects) { this.assertUnreferenced(object, await this.owners()); if (await exists(this.source(object))) throw Error("原位置已有新内容，必须先人工核对"); await this.removeKnown(receipt, object, operation.controller.signal); }
      await this.change(next => Object.assign(next.receipts.find(row => row.id === receipt.id)!, { state: "purged", finishedAt: this.now(), issue: undefined })); return structuredClone(this.state.receipts.find(row => row.id === receipt.id)!);
    } catch (error) { if (!this.uncertain) await this.change(next => Object.assign(next.receipts.find(row => row.id === receipt.id)!, { state: "purging", issue: errorText(error) })).catch(() => {}); throw error; }
    finally { this.purges.delete(value.previewId); if (this.active === operation) this.active = undefined; this.notify(); }
  }); }
  async cancel(identity: string) { this.available(); if (!this.active || this.active.id !== id.parse(identity)) throw Error("空间操作已经结束"); this.active.controller.abort(); return { requested: true }; }
  async drain() { await Promise.allSettled([this.chain, this.loading]); }
  async shutdown() { this.closing = true; this.active?.controller.abort(); await this.drain(); }
}
