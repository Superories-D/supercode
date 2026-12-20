import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { atomicWrite } from "../core/store";
import { migrationReserveSchema, type ContextMigrationReceipt } from "../shared/windows-migration-transaction";
import { workbenchFingerprint } from "./windows-workbench-store";
import { WindowsUncertainWrite, writeWindowsJson, writeWindowsBackup } from "./windows-durable-json";
import { contextStateSchema, contextPath, knowledgeSaveInputSchema, contextCapsuleSchema,
  type ContextState, type ContextView, type ContextPack, type ContextFile, type ContextPreview,
  type ContextComparison, type KnowledgeNote, type KnowledgeSearchResult } from "../shared/windows-context";

const id = z.string().uuid(), revision = z.number().int().nonnegative();
const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const sensitive = /(?:^|[/\\])(?:\.env(?:\..*)?|auth\.json|credentials?(?:\.[^/\\]*)?|id_(?:rsa|ed25519)|[^/\\]*\.(?:pem|key|pfx|p12))$/i;
const MAX_PACK_BYTES = 2 * 1024 * 1024, MAX_STATE_BYTES = 24 * 1024 * 1024;

/** Explicit file selection, immutable snapshots, and provenance-aware knowledge.
 * There is no recursive crawl, background upload, or automatic model submission. */
export class WindowsContext {
  private state: ContextState = { version: 1, revision: 0, notes: [], packs: [], receipts: [] };
  private loaded?: Promise<void>;
  private chain: Promise<unknown> = Promise.resolve();
  private previews = new Map<string, ContextPreview>();
  private imports = new Map<string, { pack: ContextPack; expiresAt: number }>();
  private issue?: string;
  private uncertain?: Error;
  constructor(private options: {
    root: string; project: (id: string) => { id: string; cwd: string; migration?: {requestId:string;fingerprint:string;phase:"reserved"|"published"} } | undefined;
    write?: typeof atomicWrite; now?: () => number;
  }) {}
  private get file() { return path.join(this.options.root, "windows-context.json"); }
  private now() { return (this.options.now ?? Date.now)(); }
  async load() {
    this.loaded ??= (async () => {
      try {
        const stat = await fs.stat(this.file);
        if (!stat.isFile() || stat.size > MAX_STATE_BYTES) throw Error("size");
        const state = contextStateSchema.parse(JSON.parse(await fs.readFile(this.file, "utf8")));
        if (new Set(state.notes.map(note => note.id)).size !== state.notes.length || new Set(state.packs.map(pack => pack.id)).size !== state.packs.length ||
            new Set(state.receipts.map(receipt => receipt.requestId)).size !== state.receipts.length || state.receipts.some(receipt => !state.notes.some(note => note.id === receipt.noteId))) throw Error("identity");
        if (state.migrationReceipts && (new Set(state.migrationReceipts.map(row => row.requestId)).size !== state.migrationReceipts.length || new Set(state.migrationReceipts.map(row => row.sourceRequestId)).size !== state.migrationReceipts.length || state.migrationReceipts.some(row => row.noteIds.some(id => !state.notes.some(note => note.id === id && note.projectId === row.projectId)) || row.packIds.some(id => !state.packs.some(pack => pack.id === id && pack.projectId === row.projectId))))) throw Error("migration identity");
        for (const pack of state.packs) {
          if (pack.fingerprint !== fingerprint({ projectId: pack.projectId, title: pack.title, files: pack.files, notes: pack.notes }) ||
              pack.files.some(file => sensitive.test(file.path) || Buffer.byteLength(file.content) !== file.bytes || createHash("sha256").update(file.content).digest("hex") !== file.sha256) ||
              pack.notes.some(note => note.projectId !== pack.projectId) || new Set(pack.files.map(file => file.path.toLowerCase())).size !== pack.files.length) throw Error("integrity");
        }
        this.state = state;
      } catch (error: any) {
        if (error.code !== "ENOENT") {
          this.issue = "上下文记录无法读取，原文件已保留。请恢复有效备份后重试。";
          throw Error(this.issue);
        }
      }
    })();
    return this.loaded;
  }
  private queue<T>(fn: () => Promise<T>) {
    const result = this.chain.catch(() => {}).then(fn); this.chain = result; return result;
  }
  private async commit(next: ContextState) {
    if (this.uncertain) throw this.uncertain;
    const parsed = contextStateSchema.parse(next), text = JSON.stringify(parsed);
    if (Buffer.byteLength(text) > MAX_STATE_BYTES) throw Error("上下文存储已达到容量上限，请先导出记录并检查保留空间。");
    // The previous valid state remains available if the process stops mid-write.
    if (this.state.revision) await writeWindowsBackup(this.file + ".previous", JSON.stringify(this.state), this.options.write);
    try { await writeWindowsJson(this.file, text, this.state.revision ? JSON.stringify(this.state) : undefined, this.options.write); }
    catch (error) { if (error instanceof WindowsUncertainWrite) { this.uncertain = error; this.issue = error.message; } throw error; }
    this.state = parsed; this.issue = undefined;
    return this.view();
  }
  private view(): ContextView { return { ...structuredClone(this.state), ...(this.issue ? { issue: this.issue } : {}) }; }
  async list() { await this.chain.catch(() => {}); await this.load(); return this.view(); }
  private expect(value: number) {
    if (this.uncertain) throw this.uncertain;
    if (value !== this.state.revision) throw Error("上下文已在其他窗口更新，请刷新后重试。原输入仍可保留。");
  }
  private project(projectId: string) {
    const project = this.options.project(projectId);
    if (project?.migration?.phase === "reserved") throw Error("项目迁移尚未发布，请先完成原恢复");
    if (!project) throw Error("关联项目不存在，请重新选择项目。");
    return project;
  }
  saveNote(value: unknown) {
    const input = knowledgeSaveInputSchema.parse(value);
    return this.queue(async () => {
      await this.load();
      const receipt = input.requestId ? this.state.receipts.find(receipt => receipt.requestId === input.requestId) : undefined;
      if (receipt) {
        if (receipt.fingerprint !== fingerprint(input)) throw Error("该资料保存请求已经用于其他内容");
        const note = this.state.notes.find(note => note.id === receipt.noteId)!; return { view: this.view(), note: structuredClone(note) };
      }
      this.expect(input.revision); this.project(input.note.projectId);
      const next = structuredClone(this.state), previous = input.id ? next.notes.find(note => note.id === input.id) : undefined;
      if (input.id && !previous) throw Error("知识记录不存在");
      if (previous && previous.projectId !== input.note.projectId) throw Error("请复制记录到新项目，不能移动既有来源。");
      if (previous && previous.workId !== input.note.workId) throw Error("知识记录的原工作归属需要保留，请复制为新记录后重新关联。");
      const now = this.now(), note: KnowledgeNote = { ...input.note, id: previous?.id ?? randomUUID(),
        revision: (previous?.revision ?? 0) + 1, createdAt: previous?.createdAt ?? now, updatedAt: now };
      next.notes = previous ? next.notes.map(item => item.id === note.id ? note : item) : [...next.notes, note];
      if (input.requestId) next.receipts.push({ requestId: input.requestId, fingerprint: fingerprint(input), noteId: note.id });
      next.revision++; await this.commit(next); return { view: this.view(), note };
    });
  }
  archive(value: unknown) {
    const input = z.object({ revision, id, kind: z.enum(["note", "pack"]), archived: z.boolean() }).strict().parse(value);
    return this.queue(async () => {
      await this.load(); this.expect(input.revision);
      const next = structuredClone(this.state), item = (input.kind === "note" ? next.notes : next.packs).find(item => item.id === input.id);
      if (!item) throw Error("知识记录不存在");
      this.project(item.projectId);
      if (input.archived) item.archivedAt = this.now(); else delete item.archivedAt;
      if ("revision" in item) { item.revision++; item.updatedAt = this.now(); }
      next.revision++; return this.commit(next);
    });
  }
  private async readFile(cwd: string, relative: string): Promise<ContextFile> {
    const normalized = contextPath.parse(relative).replaceAll("\\", "/");
    if (sensitive.test(normalized)) throw Error("凭据和密钥文件不能加入上下文包，请选择项目资料文件。");
    const root = await fs.realpath(cwd), target = await fs.realpath(path.join(root, normalized));
    const rel = path.relative(root, target);
    if (rel.startsWith(".." + path.sep) || rel === ".." || path.isAbsolute(rel)) throw Error("上下文文件超出项目目录");
    // A harmless alias must not hide a credentials file or Git internals.
    if (!contextPath.safeParse(rel.replaceAll(path.sep, "/")).success || sensitive.test(rel)) throw Error("凭据和密钥文件不能加入上下文包，请选择项目资料文件。");
    const handle = await fs.open(target, "r");
    try {
      const before = await handle.stat();
      if (!before.isFile() || before.size > 512 * 1024) throw Error("上下文仅支持不超过 512 KiB 的 UTF-8 文本文件");
      const bytes = await handle.readFile(), after = await handle.stat();
      if (bytes.length > 512 * 1024 || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs ||
          await fs.realpath(path.join(root, normalized)) !== target) throw Error("文件在读取时已变化，请重新预览");
      const current = await fs.stat(target);
      if (current.ino !== before.ino || current.dev !== before.dev || current.size !== before.size || current.mtimeMs !== before.mtimeMs) throw Error("文件在读取时已变化，请重新预览");
      if (bytes.includes(0)) throw Error("上下文仅支持不超过 512 KiB 的 UTF-8 文本文件");
      let content: string;
      try { content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
      catch { throw Error("上下文仅支持不超过 512 KiB 的 UTF-8 文本文件"); }
      return { path: normalized, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), modifiedAt: before.mtimeMs, content };
    } finally { await handle.close(); }
  }
  async preview(value: unknown): Promise<ContextPreview> {
    const input = z.object({ projectId: id, title: z.string().trim().min(1).max(160), paths: z.array(contextPath).max(30), noteIds: z.array(id).max(30) }).strict().parse(value);
    await this.chain.catch(() => {}); await this.load();
    const project = this.project(input.projectId), paths = [...new Set(input.paths.map(file => file.replaceAll("\\", "/")))];
    if (new Set(paths.map(p => p.toLowerCase())).size !== paths.length) throw Error("上下文路径在 Windows 上发生名称冲突");
    const notes = [...new Set(input.noteIds)].map(noteId => {
      const note = this.state.notes.find(note => note.id === noteId && note.projectId === input.projectId && !note.archivedAt);
      if (!note) throw Error("所选知识记录已变化，请重新选择。"); return structuredClone(note);
    });
    const files: ContextFile[] = []; let bytes = Buffer.byteLength(JSON.stringify(notes));
    for (const relative of paths) {
      const file = await this.readFile(project.cwd, relative); bytes += file.bytes;
      if (bytes > MAX_PACK_BYTES) throw Error("一个上下文包最多包含 2 MiB 文本，请缩小选择范围。");
      files.push(file);
    }
    if (!files.length && !notes.length) throw Error("请至少选择一个文件或一条知识记录。");
    const now = this.now(), result: ContextPreview = { id: randomUUID(), ...input, files, notes, createdAt: now, expiresAt: now + 15 * 60_000,
      fingerprint: fingerprint({ projectId: input.projectId, title: input.title, files, notes }), bytes };
    this.previews.set(result.id, result);
    while (this.previews.size > 8) this.previews.delete(this.previews.keys().next().value!);
    return structuredClone(result);
  }
  capture(value: unknown) {
    const input = z.object({ revision, previewId: id }).strict().parse(value);
    return this.queue(async () => {
      await this.load();
      const already = this.state.packs.find(pack => pack.id === input.previewId && pack.origin === "local");
      if (already) return { view: this.view(), pack: structuredClone(already) };
      this.expect(input.revision);
      const preview = this.previews.get(input.previewId);
      if (!preview || preview.expiresAt < this.now()) throw Error("上下文预览已过期，请重新预览后保存。");
      const project = this.project(preview.projectId);
      for (const previous of preview.files) {
        const current = await this.readFile(project.cwd, previous.path);
        if (current.sha256 !== previous.sha256) throw Error("所选文件已变化，请重新预览后保存。");
      }
      for (const previous of preview.notes) {
        const current = this.state.notes.find(note => note.id === previous.id);
        if (!current || current.revision !== previous.revision || current.archivedAt) throw Error("所选知识记录已变化，请重新选择。");
      }
      const pack: ContextPack = { id: preview.id, projectId: preview.projectId, title: preview.title, createdAt: this.now(), files: preview.files,
        notes: preview.notes, fingerprint: preview.fingerprint, origin: "local" };
      const next = structuredClone(this.state); next.packs.push(pack); next.revision++;
      await this.commit(next); this.previews.delete(input.previewId); return { view: this.view(), pack: structuredClone(pack) };
    });
  }
  async get(packId: string) {
    id.parse(packId); await this.chain.catch(() => {}); await this.load();
    const pack = this.state.packs.find(pack => pack.id === packId);
    if (!pack) throw Error("上下文包不存在"); return structuredClone(pack);
  }
  async compare(packId: string): Promise<ContextComparison> {
    const pack = await this.get(packId), project = this.project(pack.projectId), files: ContextComparison["files"] = [];
    for (const file of pack.files) {
      try { const current = await this.readFile(project.cwd, file.path); files.push({ path: file.path, before: file.sha256, after: current.sha256, status: current.sha256 === file.sha256 ? "current" : "changed" }); }
      catch (error: any) { files.push({ path: file.path, before: file.sha256, status: error.code === "ENOENT" ? "missing" : "unverified" }); }
    }
    const notes: ContextComparison["notes"] = pack.notes.map(note => {
      const current = this.state.notes.find(item => item.id === note.id);
      return { id: note.id, title: note.title, status: !current ? "missing" : current.archivedAt ? "archived" : current.revision === note.revision ? "current" : "changed" };
    });
    return { id: pack.id, checkedAt: this.now(), current: files.every(f => f.status === "current") && notes.every(n => n.status === "current"), files, notes };
  }
  async export(packId: string) {
    const pack = await this.get(packId), payload = { format: "codex-relay-context" as const, version: 1 as const, createdAt: this.now(), title: pack.title,
      files: pack.files, notes: pack.notes.map(({ kind, title, body, tags }) => ({ kind, title, body, tags })) };
    return { ...payload, sha256: fingerprint(payload) };
  }
  async previewImport(projectId: string, raw: string) {
    id.parse(projectId); this.project(projectId); await this.load();
    if (Buffer.byteLength(raw) > MAX_PACK_BYTES * 2) throw Error("上下文包文件过大");
    const { sha256, ...payload } = contextCapsuleSchema.parse(JSON.parse(raw));
    if (sha256 !== fingerprint(payload)) throw Error("上下文包校验失败，文件可能已损坏或修改。");
    if (payload.files.some(file => sensitive.test(file.path) || createHash("sha256").update(file.content).digest("hex") !== file.sha256 || Buffer.byteLength(file.content) !== file.bytes))
      throw Error("上下文包文件证据不一致，未导入。");
    if (new Set(payload.files.map(f => f.path.toLowerCase())).size !== payload.files.length) throw Error("上下文路径在 Windows 上发生名称冲突");
    const now = this.now(), notes = payload.notes.map(note => ({ ...note, id: randomUUID(), projectId, revision: 1, sources: [], createdAt: now, updatedAt: now }));
    const pack: ContextPack = { id: randomUUID(), projectId, title: payload.title, createdAt: now, files: payload.files, notes,
      fingerprint: fingerprint({ projectId, title: payload.title, files: payload.files, notes }), origin: "imported" };
    const previewId = pack.id; this.imports.set(previewId, { pack, expiresAt: now + 15 * 60_000 });
    while (this.imports.size > 8) this.imports.delete(this.imports.keys().next().value!);
    return { previewId, expiresAt: now + 15 * 60_000, pack: structuredClone(pack) };
  }
  import(value: unknown) {
    const input = z.object({ revision, previewId: id }).strict().parse(value);
    return this.queue(async () => {
      await this.load();
      const already = this.state.packs.find(pack => pack.id === input.previewId && pack.origin === "imported");
      if (already) return { view: this.view(), pack: structuredClone(already) };
      this.expect(input.revision);
      const value = this.imports.get(input.previewId);
      if (!value || value.expiresAt < this.now()) throw Error("上下文预览已过期，请重新预览后保存。");
      this.project(value.pack.projectId);
      const next = structuredClone(this.state); next.packs.push(value.pack); next.notes.push(...value.pack.notes); next.revision++;
      await this.commit(next); this.imports.delete(input.previewId); return { view: this.view(), pack: structuredClone(value.pack) };
    });
  }
  async search(value: unknown): Promise<KnowledgeSearchResult[]> {
    const input = z.object({ query: z.string().trim().min(1).max(200), projectId: id.optional(), archived: z.boolean().default(false) }).strict().parse(value);
    await this.chain.catch(() => {}); await this.load();
    const tokens = input.query.toLocaleLowerCase().split(/\s+/).filter(Boolean), result: KnowledgeSearchResult[] = [];
    const excerpt = (text: string) => { const position = Math.max(0, text.toLocaleLowerCase().indexOf(tokens[0]) - 60); return text.slice(position, position + 240); };
    for (const note of this.state.notes) {
      if (input.projectId && note.projectId !== input.projectId || note.archivedAt && !input.archived) continue;
      const text = `${note.title}\n${note.tags.join(" ")}\n${note.body}`;
      if (tokens.every(token => text.toLocaleLowerCase().includes(token))) result.push({ kind: "note", id: note.id, projectId: note.projectId, workId: note.workId,
        title: note.title, excerpt: excerpt(text), at: note.updatedAt, matched: tokens });
    }
    for (const pack of this.state.packs) {
      if (input.projectId && pack.projectId !== input.projectId || pack.archivedAt && !input.archived) continue;
      for (const file of pack.files) {
        const text = `${file.path}\n${file.content}`;
        if (tokens.every(token => text.toLocaleLowerCase().includes(token))) result.push({ kind: "file", id: file.path, packId: pack.id, projectId: pack.projectId,
          title: file.path, excerpt: excerpt(text), at: pack.createdAt, matched: tokens });
      }
    }
    return result.sort((a, b) => b.at - a.at).slice(0, 100);
  }
  /** Main-only fixed-identity append used by the durable project restore journal. */
  importMigration(value: unknown) {
    const input=migrationReserveSchema.parse(value);
    return this.queue(async()=>{
      await this.load();const inputFingerprint=workbenchFingerprint(input),existing=this.state.migrationReceipts?.find(row=>row.requestId===input.requestId);
      if(existing){if(existing.inputFingerprint!==inputFingerprint||existing.fingerprint!==input.fingerprint||existing.sourceRequestId!==input.plan.requestId)throw Error("上下文迁移请求身份已用于其他内容");return structuredClone(existing);}
      this.expect(input.expectedRevision);if(workbenchFingerprint(input.plan)!==input.fingerprint)throw Error("迁移计划指纹无效");
      const project=this.options.project(input.plan.project.id);
      if(!project?.migration||project.migration.phase!=="reserved"||project.migration.requestId!==input.plan.requestId||project.migration.fingerprint!==input.fingerprint)throw Error("上下文迁移缺少工作域占位");
      if(this.state.migrationReceipts?.some(row=>row.sourceRequestId===input.plan.requestId)||this.state.notes.some(note=>input.plan.notes.some(row=>row.id===note.id))||this.state.packs.some(pack=>input.plan.packs.some(row=>row.id===pack.id)))throw Error("上下文迁移身份已被占用");
      for(const pack of input.plan.packs)if(pack.fingerprint!==fingerprint({projectId:pack.projectId,title:pack.title,files:pack.files,notes:pack.notes})||pack.files.some(file=>sensitive.test(file.path)||Buffer.byteLength(file.content)!==file.bytes||createHash("sha256").update(file.content).digest("hex")!==file.sha256)||pack.notes.some(note=>note.projectId!==pack.projectId)||new Set(pack.files.map(file=>file.path.toLowerCase())).size!==pack.files.length)throw Error("上下文迁移内容校验失败");
      const receipt:ContextMigrationReceipt={requestId:input.requestId,sourceRequestId:input.plan.requestId,fingerprint:input.fingerprint,inputFingerprint,projectId:input.plan.project.id,noteIds:input.plan.notes.map(row=>row.id),packIds:input.plan.packs.map(row=>row.id)};
      const next=structuredClone(this.state);next.notes.push(...structuredClone(input.plan.notes));next.packs.push(...structuredClone(input.plan.packs));next.migrationReceipts=[...(next.migrationReceipts??[]),receipt];next.revision++;await this.commit(next);return structuredClone(receipt);
    });
  }
  async migrationStatus(requestId:string):Promise<ContextMigrationReceipt|undefined>{id.parse(requestId);const view=await this.list();if(view.issue)throw Error(view.issue);return structuredClone(view.migrationReceipts?.find(row=>row.requestId===requestId));}
  async drain() { await this.chain.catch(() => {}); }
}
