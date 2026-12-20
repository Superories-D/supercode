import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { atomicWrite } from "../core/store";
import { redact } from "../core/redact";
import { copyVerifiedArtifact, verifyVaultFile } from "./vault-file";
import { exportVaultArchive, cleanupVaultExport } from "./vault-archive";
import { sha256 } from "./vault-bundle";
import { workbenchFingerprint } from "./windows-workbench-store";
import { writeWindowsJson, WindowsUncertainWrite } from "./windows-durable-json";
import { assertWindowsLocalFilePath } from "./windows-files";
import { packageFileSchema, packageManifestSchema, packageStateSchema, type WindowsPackageState, type WindowsPackageEntry, type WindowsPackageManifest, type WindowsPackageFile, type WindowsPackagePreview, type WindowsPackageExport, type WindowsPackageExportPreview, type WindowsPackagesView } from "../shared/windows-packages";
import type { VaultProgress } from "../shared/vault";
const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/);
const ref = z.object({id, manifestSha256: digest}).strict();
const exportIntent = z.object({requestId: id, previewId: id, fingerprint: digest}).strict();
const errorText = (error: unknown) => redact(error instanceof Error ? error.message : String(error)).slice(0, 4000);
const samePath = (left: string, right: string) => process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
export interface PackageSourceFile extends WindowsPackageFile {directory: string; relative: string}
export interface WindowsPackageStoreOptions {root: string; namespace: string; kind: WindowsPackageManifest["kind"]; scripts: string; maxContentBytes?: number; maxArchiveBytes?: number; changed?: () => void; now?: () => number; write?: typeof atomicWrite; testAdapter?: {copy?: typeof copyVerifiedArtifact; archive?: typeof exportVaultArchive}}
/** Private byte store. Domain services must validate acceptance/membership and supply
 * allowlisted sources; this class never manufactures a human decision. */
export class WindowsPackageStore {
  private root: string; private canonicalRoot?: string; private canonicalDataRoot?: string; private indexText?: string; private loaded = false; private loading?: Promise<void>; private issue?: string; private uncertain = false; private closing = false;
  private state: WindowsPackageState = {version: 1, revision: 0, entries: [], exports: []}; private chain: Promise<unknown> = Promise.resolve();
  private active?: {id: string; kind: "capture" | "verify" | "export"; controller: AbortController}; private progress?: VaultProgress;
  private previews = new Map<string, {view: WindowsPackagePreview; sources: PackageSourceFile[]}>(); private exports = new Map<string, WindowsPackageExportPreview>();
  constructor(private options: WindowsPackageStoreOptions) { if (!/^windows-[a-z-]+$/.test(options.namespace)) throw Error("Invalid package namespace"); this.root = path.join(options.root, options.namespace); }
  private get index() { return path.join(this.root, "index.json"); }
  private get manifestLimit() { return (this.options.kind === "project-backup" ? 24 : 8) * 1024 * 1024; }
  private now() { return this.options.now?.() ?? Date.now(); }
  private available() { if (process.platform !== "win32" && !this.options.testAdapter) throw Error("封存包功能仅支持 Windows"); }
  private notify() { try { this.options.changed?.(); } catch {} }
  private queue<T>(action: () => Promise<T>) { const task = this.chain.then(action); this.chain = task.catch(() => {}); return task; }
  private directory(identity: string) { return path.join(this.root, "versions", id.parse(identity)); }
  private entry(identity: string) { const entry = this.state.entries.find(value => value.id === id.parse(identity)); if (!entry) throw Error("封存包不存在"); return entry; }
  private writable() { if (this.issue || this.closing || this.uncertain) throw Error(this.issue || "封存包服务正在关闭"); }
  private async guard(directory = this.root) {
    const relative = path.relative(this.root, directory), stat = await fs.lstat(directory), dataRoot = await fs.lstat(this.options.root);
    if (!this.canonicalDataRoot || !dataRoot.isDirectory() || dataRoot.isSymbolicLink() || !samePath(await fs.realpath(this.options.root), this.canonicalDataRoot) || !this.canonicalRoot || !stat.isDirectory() || stat.isSymbolicLink() || relative.startsWith("..") || path.isAbsolute(relative) || !samePath(await fs.realpath(this.root), this.canonicalRoot) || !samePath(await fs.realpath(directory), path.join(this.canonicalRoot, relative))) throw Error("封存包存储目录已变化或被重定向");
  }
  private async readIndex(): Promise<string | undefined> {
    await this.guard();
    try {
      const before = await fs.lstat(this.index);
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > 32 * 1024 * 1024) throw Error("封存包索引不是可核对的普通文件或超过容量上限");
      const handle = await fs.open(this.index, "r");
      try {
        const opened = await handle.stat();
        const equal = (left: typeof before, right: typeof before) => left.dev === right.dev && left.ino === right.ino && left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs && left.nlink === right.nlink;
        if (!opened.isFile() || !equal(before, opened)) throw Error("封存包索引在读取期间发生变化");
        const buffer = Buffer.alloc(before.size + 1); let offset = 0;
        while (offset < buffer.length) { const result = await handle.read(buffer, offset, buffer.length - offset, offset); if (!result.bytesRead) break; offset += result.bytesRead; }
        const current = await fs.lstat(this.index);
        if (offset !== before.size || current.isSymbolicLink() || !equal(opened, await handle.stat()) || !equal(opened, current) || !samePath(await fs.realpath(this.index), path.join(this.canonicalRoot!, "index.json"))) throw Error("封存包索引在读取期间发生变化");
        await this.guard(); return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, offset));
      } finally { await handle.close(); }
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
  }
  private async commit(next: WindowsPackageState) {
    if (this.uncertain) throw Error(this.issue); const checked = packageStateSchema.parse(next), text = JSON.stringify(checked); if (Buffer.byteLength(text) > 32 * 1024 * 1024) throw Error("封存包索引超过容量上限");
    await this.guard();
    if (await this.readIndex() !== this.indexText) { this.uncertain = true; this.issue = "封存包索引已被其他写入改变，请重新启动后读取原记录"; throw Error(this.issue); }
    try { await writeWindowsJson(this.index, text, this.indexText, this.options.write); } catch (error) { if (error instanceof WindowsUncertainWrite) { this.uncertain = true; this.issue = error.message; } throw error; }
    this.state = checked; this.indexText = text; this.notify();
  }
  private async change(action: (state: WindowsPackageState) => void) { const next = structuredClone(this.state); action(next); next.revision++; await this.commit(next); }
  async load() {
    this.available(); if (this.loaded) return; if (this.loading) return this.loading;
    this.loading = (async () => {
      try {
        await fs.mkdir(this.options.root, {recursive: true, mode: 0o700});
        const dataRoot = await fs.lstat(this.options.root); if (!dataRoot.isDirectory() || dataRoot.isSymbolicLink()) throw Error("封存包应用数据目录被重定向，未创建任何封存子目录");
        this.canonicalDataRoot = await fs.realpath(this.options.root);
        await fs.mkdir(this.root, {recursive: true, mode: 0o700}); if ((await fs.lstat(this.root)).isSymbolicLink()) throw Error("storage redirected"); this.canonicalRoot = await fs.realpath(this.root);
        for (const name of ["versions", "staging", "requests"]) { const directory = path.join(this.root, name); await fs.mkdir(directory, {recursive: true, mode: 0o700}); await this.guard(directory); }
        const raw = await this.readIndex(); if (raw !== undefined) { this.state = packageStateSchema.parse(JSON.parse(raw)); this.indexText = raw; }
        const next = structuredClone(this.state); let changed = false;
        for (const entry of next.entries) if (entry.status === "copying") { changed = true; try { await this.stored(entry, true); entry.status = "ready"; entry.issue = "已核对完整封存内容并恢复确认，未重放来源操作"; } catch { entry.status = "interrupted"; entry.issue = "上次封存包未完成，原暂存文件已保留"; } }
        for (const exported of next.exports) if (["packing", "publishing"].includes(exported.state)) { changed = true;
          try { if (exported.state !== "publishing" || !exported.files) throw Error("unpublished"); await this.verifyExport(exported); exported.state = "ready"; exported.finishedAt = this.now(); }
          catch { exported.state = "interrupted"; exported.issue = "上次导出未确认完成，未自动覆盖目标文件"; }
          if (exported.temporary) await cleanupVaultExport(exported.temporary, exported.destination, path.join(this.root, "requests")).catch(() => {});
        }
        if (changed) { next.revision++; await this.commit(next); }
      } catch (error) { this.issue ??= `封存包存储无法恢复，原数据已保留：${errorText(error)}`; }
      this.loaded = true;
    })();
    try { await this.loading; } finally { this.loading = undefined; }
  }
  async read(projectId?: string): Promise<WindowsPackagesView> { await this.load(); if (projectId) id.parse(projectId); const entries = this.state.entries.filter(entry => !projectId || entry.projectId === projectId); return {revision: this.state.revision, entries: structuredClone(entries).sort((a,b) => b.createdAt - a.createdAt), exports: structuredClone(this.state.exports.filter(value => entries.some(entry => entry.id === value.packageId))), issue: this.issue, active: this.active && {id: this.active.id, kind: this.active.kind}, progress: structuredClone(this.progress)}; }
  async preview(input: {projectId: string; ownerId: string; title: string; payload: unknown; files: PackageSourceFile[]}): Promise<WindowsPackagePreview> {
    await this.load(); this.writable(); const files = input.files.map(file => packageFileSchema.parse({path: file.path, bytes: file.bytes, sha256: file.sha256}));
    const manifest = packageManifestSchema.parse({format: "codex-relay-sealed-package", version: 1, kind: this.options.kind, id: randomUUID(), projectId: input.projectId, ownerId: input.ownerId, title: input.title, createdAt: this.now(), payload: input.payload, files, totalBytes: files.reduce((sum,file) => sum + file.bytes,0)});
    if (Buffer.byteLength(JSON.stringify(manifest,null,2)) + 1 > this.manifestLimit) throw Error(this.options.kind === "project-backup" ? "项目备份清单超过 24 MiB 上限" : "封存包清单超过 8 MiB 上限");
    if (this.options.maxContentBytes !== undefined && manifest.totalBytes + this.metadata(manifest).reduce((sum,file) => sum + Buffer.byteLength(file.content),0) > this.options.maxContentBytes) throw Error("封存包包含清单后的总量超过容量上限");
    for (const file of input.files) { if (!path.isAbsolute(file.directory)) throw Error("封存来源目录无效"); await verifyVaultFile(file.directory, {path: file.relative, bytes: file.bytes, sha256: file.sha256}); }
    const view = {id: randomUUID(), fingerprint: workbenchFingerprint(manifest), expiresAt: this.now() + 15 * 60000, manifest}; while (this.previews.size >= 8) this.previews.delete(this.previews.keys().next().value!); this.previews.set(view.id, {view, sources: structuredClone(input.files)}); return structuredClone(view);
  }
  private metadata(manifest: WindowsPackageManifest) {
    const files = [{path: "manifest.json", content: JSON.stringify(manifest,null,2)+"\n"}, {path: "README.md", content: `# ${manifest.title}\n\nImmutable ${manifest.kind} package ${manifest.id}\n\nThe manifest lists exact included files and their full SHA256 values. This package does not run tasks or publish remotely. Authored content and included artifact bytes are preserved.\n`}];
    files.push({path: "SHA256SUMS.txt", content: [...files.map(file => `${sha256(file.content)}  ${file.path}`), ...manifest.files.map(file => `${file.sha256}  ${file.path}`)].join("\n")+"\n"}); return files;
  }
  async receipt(input: {requestId: string; previewId: string; fingerprint: string; intentFingerprint: string}) { await this.load(); id.parse(input.requestId); digest.parse(input.intentFingerprint); const previous = this.state.entries.find(value => value.requestId === input.requestId); if (previous && previous.intentFingerprint !== input.intentFingerprint) throw Error("封存请求身份已用于其他内容"); return previous && structuredClone(previous); }
  capture(input: {requestId: string; previewId: string; fingerprint: string; intentFingerprint: string}, guard?: () => Promise<void>) {
    id.parse(input.requestId); id.parse(input.previewId); digest.parse(input.fingerprint); digest.parse(input.intentFingerprint);
    return this.queue(async () => {
      await this.load(); const previous = await this.receipt(input); if (previous) return previous; this.writable(); if (this.state.entries.length >= 500) throw Error("封存包保留数量已达到上限");
      const selected = this.previews.get(input.previewId); if (!selected || selected.view.expiresAt <= this.now() || selected.view.fingerprint !== input.fingerprint) throw Error("封存包预览已过期或变化，请重新预览");
      await guard?.(); const {manifest} = selected.view, identity = manifest.id, operation = {id: identity, kind: "capture" as const, controller: new AbortController()}; this.active = operation; this.notify(); let admitted = false, owned = false, published = false;
      const staging = path.join(this.root, "staging", identity);
      try {
        const metadata = this.metadata(manifest), files = [...metadata.map(file => ({path: file.path, bytes: Buffer.byteLength(file.content), sha256: sha256(file.content)})), ...manifest.files];
        const entry: WindowsPackageEntry = {id: identity, requestId: input.requestId, intentFingerprint: input.intentFingerprint, projectId: manifest.projectId, ownerId: manifest.ownerId, title: manifest.title, createdAt: this.now(), status: "copying", manifestSha256: files[0].sha256, files, totalBytes: files.reduce((sum,file) => sum + file.bytes,0)};
        operation.controller.signal.throwIfAborted(); await this.change(next => next.entries.push(entry)); admitted = true; await this.guard(path.dirname(staging)); await fs.mkdir(staging,{mode:0o700}); owned = true;
        let bytes = 0, count = 0;
        for (const source of selected.sources) { await (this.options.testAdapter?.copy ?? copyVerifiedArtifact)({cwd: source.directory, relative: source.relative, stagingRoot: staging, output: source.path, bytes: source.bytes, sha256: source.sha256, signal: operation.controller.signal, progress: progress => {this.progress = {id: identity, path: source.path, phase: progress.phase, bytes: bytes + progress.bytes, totalBytes: manifest.totalBytes, files: count, totalFiles: selected.sources.length}; this.notify(); }}); bytes += source.bytes; count++; }
        await guard?.(); for (const file of metadata) {operation.controller.signal.throwIfAborted(); await atomicWrite(path.join(staging,file.path),file.content);}
        for (const file of files) await verifyVaultFile(staging,file,operation.controller.signal); await this.guard(path.join(this.root,"versions"));
        try {await fs.lstat(this.directory(identity)); throw Error("封存包目标已存在，未覆盖任何文件");} catch(error) {if((error as NodeJS.ErrnoException).code!=="ENOENT") throw error;}
        operation.controller.signal.throwIfAborted(); await fs.rename(staging,this.directory(identity)); owned=false; published=true;
        await this.change(next=>{const saved=next.entries.find(value=>value.id===identity)!;saved.status="ready";saved.verification={at:this.now(),valid:true};}); this.previews.delete(input.previewId); return structuredClone(this.entry(identity));
      } catch(error) {
        if(admitted&&!this.uncertain){let ready=false;if(published)try{await this.stored(this.entry(identity),true);ready=true;}catch{}
          await this.change(next=>{const saved=next.entries.find(value=>value.id===identity)!;saved.status=ready?"ready":operation.controller.signal.aborted?"interrupted":"failed";saved.issue=ready?undefined:errorText(error);}).catch(()=>{});
          if(ready&&this.entry(identity).status==="ready")return structuredClone(this.entry(identity));}
        if(owned)await fs.rm(staging,{recursive:true}).catch(()=>{});throw error;
      } finally {if(this.active===operation)this.active=undefined;this.progress=undefined;this.notify();}
    });
  }
  private async stored(entry: WindowsPackageEntry, all: boolean, signal?: AbortSignal) {
    const directory=this.directory(entry.id);await this.guard(path.dirname(directory));await this.guard(directory);
    const manifestFile=entry.files.find(file=>file.path==="manifest.json");if(!manifestFile||manifestFile.sha256!==entry.manifestSha256||manifestFile.bytes>this.manifestLimit)throw Error("封存包清单引用无效");
    await verifyVaultFile(directory,manifestFile,signal);const bytes=await fs.readFile(path.join(directory,"manifest.json"));if(bytes.length!==manifestFile.bytes||sha256(bytes)!==entry.manifestSha256)throw Error("封存包清单完整性检查失败");
    const manifest=packageManifestSchema.parse(JSON.parse(bytes.toString("utf8")));
    if(manifest.kind!==this.options.kind||manifest.id!==entry.id||manifest.projectId!==entry.projectId||manifest.ownerId!==entry.ownerId||workbenchFingerprint([...this.metadata(manifest).map(file=>({path:file.path,bytes:Buffer.byteLength(file.content),sha256:sha256(file.content)})),...manifest.files])!==workbenchFingerprint(entry.files)||entry.totalBytes!==entry.files.reduce((sum,file)=>sum+file.bytes,0))throw Error("封存包清单与持久索引不一致");
    if(all)for(const file of entry.files)await verifyVaultFile(directory,file,signal);return manifest;
  }
  async detail(input: unknown) {await this.load();const value=z.object({id,manifestSha256:digest.optional()}).strict().parse(input),entry=this.entry(value.id);if(entry.status!=="ready"||value.manifestSha256&&value.manifestSha256!==entry.manifestSha256)throw Error("封存包未完成或清单已变化");return {entry:structuredClone(entry),manifest:await this.stored(entry,false)};}
  async source(input: unknown) {const value=ref.parse(input),result=await this.detail(value);await this.stored(result.entry,true);return {...result,directory:this.directory(value.id),files:structuredClone(result.entry.files)};}
  verify(input: unknown) {const value=ref.parse(input);return this.queue(async()=>{await this.load();this.writable();const {entry}=await this.detail(value),operation={id:entry.id,kind:"verify" as const,controller:new AbortController()};this.active=operation;this.notify();let valid=true,issue:string|undefined;
    try{await this.stored(entry,true,operation.controller.signal);}catch(error){valid=false;issue=errorText(error);}try{await this.change(next=>{next.entries.find(value=>value.id===entry.id)!.verification={at:this.now(),valid,issue};});return {id:entry.id,valid,issue};}finally{this.active=undefined;this.notify();}});}
  async exportPreview(input: unknown) {await this.load();this.writable();const value=ref.parse(input),{entry}=await this.source(value),preview:WindowsPackageExportPreview={id:randomUUID(),packageId:entry.id,manifestSha256:entry.manifestSha256,fingerprint:workbenchFingerprint({id:entry.id,manifestSha256:entry.manifestSha256,files:entry.files}),expiresAt:this.now()+10*60000,fileName:`${this.options.kind}-${entry.id}.zip`,files:entry.files,totalBytes:entry.totalBytes};while(this.exports.size>=8)this.exports.delete(this.exports.keys().next().value!);this.exports.set(preview.id,preview);return structuredClone(preview);}
  async exportStatus(input: unknown) {await this.load();const value=exportIntent.parse(input),previous=this.state.exports.find(record=>record.requestId===value.requestId);if(previous&&previous.intentFingerprint!==workbenchFingerprint(value))throw Error("导出请求身份已用于其他封存包");return previous&&structuredClone(previous);}
  private async verifyExport(record: WindowsPackageExport) {if(record.bytes===undefined||!record.sha256)throw Error("完整导出回执缺失");await verifyVaultFile(path.dirname(record.destination),{path:path.basename(record.destination),bytes:record.bytes,sha256:record.sha256});}
  export(input: unknown) {const value=exportIntent.extend({destination:z.string().min(1).max(32700)}).strict().parse(input);return this.queue(async()=>{
    await this.load();const intent=exportIntent.parse({requestId:value.requestId,previewId:value.previewId,fingerprint:value.fingerprint}),previous=await this.exportStatus(intent);if(previous){if(!samePath(previous.destination,value.destination))throw Error("导出请求已绑定另一保存位置");return previous;}this.writable();if(this.state.exports.length>=2000)throw Error("导出回执保留数量已达到上限");
    const preview=this.exports.get(value.previewId);if(!preview||preview.fingerprint!==value.fingerprint||preview.expiresAt<=this.now())throw Error("封存包导出预览已过期或变化");assertWindowsLocalFilePath(value.destination);if(!/\.zip$/i.test(value.destination))throw Error("请选择 ZIP 文件保存位置");
    try{await fs.lstat(value.destination);throw Error("导出位置已存在文件，未覆盖；请选择新的文件名");}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
    const entry=this.entry(preview.packageId);if(entry.manifestSha256!==preview.manifestSha256||entry.status!=="ready")throw Error("封存包已经变化");await this.stored(entry,true);await this.guard(path.join(this.root,"requests"));
    const operation={id:value.requestId,kind:"export" as const,controller:new AbortController()},record:WindowsPackageExport={requestId:value.requestId,intentFingerprint:workbenchFingerprint(intent),packageId:entry.id,previewId:preview.id,fingerprint:preview.fingerprint,destination:value.destination,createdAt:this.now(),state:"packing"};this.active=operation;this.notify();
    try{await this.change(next=>next.exports.push(record));const result=await (this.options.testAdapter?.archive??exportVaultArchive)({directory:this.directory(entry.id),destination:value.destination,requestRoot:path.join(this.root,"requests"),script:path.join(this.options.scripts,"vault-archive.ps1"),files:preview.files,createOnly:true,signal:operation.controller.signal,publishing:()=>{},progress:progress=>{this.progress={id:value.requestId,...progress};this.notify();},prepared:async temporary=>{await this.change(next=>{next.exports.find(record=>record.requestId===value.requestId)!.temporary=temporary;});},validated:async result=>{if(this.options.maxArchiveBytes!==undefined&&result.bytes>this.options.maxArchiveBytes)throw Error("压缩包超过迁移容量上限");await this.change(next=>{Object.assign(next.exports.find(record=>record.requestId===value.requestId)!,{state:"publishing",bytes:result.bytes,sha256:result.sha256,files:result.files});});}});
      if(result.path!==value.destination||result.files!==preview.files.length)throw Error("导出回执与固定清单不一致");await this.verifyExport({...record,...result});await this.change(next=>Object.assign(next.exports.find(record=>record.requestId===value.requestId)!,{state:"ready",bytes:result.bytes,sha256:result.sha256,files:result.files,finishedAt:this.now(),temporary:undefined}));return structuredClone(this.state.exports.find(record=>record.requestId===value.requestId)!);
    }catch(error){const saved=this.state.exports.find(record=>record.requestId===value.requestId);let ready=false;if(saved?.state==="publishing")try{await this.verifyExport(saved);ready=true;}catch{}
      if(saved&&!this.uncertain)await this.change(next=>{const record=next.exports.find(record=>record.requestId===value.requestId)!;record.state=ready?"ready":operation.controller.signal.aborted?"interrupted":"failed";record.issue=ready?undefined:errorText(error);if(ready)record.finishedAt=this.now();}).catch(()=>{});
      if(ready&&this.state.exports.find(record=>record.requestId===value.requestId)?.state==="ready")return structuredClone(this.state.exports.find(record=>record.requestId===value.requestId)!);throw error;
    }finally{if(this.active===operation)this.active=undefined;this.progress=undefined;this.notify();}
  });}
  async cancel(identity: string) {this.available();if(!this.active||this.active.id!==id.parse(identity))throw Error("此封存操作已经结束");this.active.controller.abort();return {requested:true};}
  async drain() {await Promise.allSettled([this.chain,this.loading]);}
  async shutdown() {this.closing=true;this.active?.controller.abort();await this.drain();}
}
