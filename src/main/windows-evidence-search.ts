import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { z } from "zod";
import type { atomicWrite } from "../core/store";
import { evidenceSearchInputSchema, evidenceSearchStateSchema, evidenceBookmarkInputSchema, evidenceRemoveInputSchema, evidenceKinds, type EvidenceSearchDraft, type EvidenceSearchDocument, type EvidenceSearchPage, type EvidenceSearchState, type EvidenceSearchHit, type EvidenceSearchDetail } from "../shared/windows-evidence-search";
import { windowsWorkLocationSchema } from "../shared/windows-workviews";
import { workbenchFingerprint as fingerprint } from "./windows-workbench-store";
import { WindowsUncertainWrite, writeWindowsBackup, writeWindowsJson } from "./windows-durable-json";

const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/), key = z.string().min(1).max(400);
const draftSchema = z.object({ key, kind: z.enum(evidenceKinds), projectId: id, workId: id.optional(), runId: id.optional(), title: z.string().min(1).max(300), body: z.string().max(2 * 1024 * 1024), updatedAt: z.number().finite().nonnegative(), archived: z.boolean(), location: windowsWorkLocationSchema }).strict();
export interface EvidenceSearchProvider { id: string; label: string; read: () => Promise<EvidenceSearchDraft[]>; }
type SearchSnapshot = Omit<EvidenceSearchPage, "hits" | "offset" | "total"> & { hits: EvidenceSearchHit[] };

/** Searches only authoritative saved records supplied by explicit domain adapters.
 * It never crawls the project, submits model requests, or treats unavailable
 * sources as a successful empty search. */
export class WindowsEvidenceSearch {
  private state: EvidenceSearchState = { version: 1, revision: 0, bookmarks: [], receipts: [] };
  private loaded?: Promise<void>; private chain: Promise<unknown> = Promise.resolve(); private uncertain?: Error;
  private snapshots = new Map<string, SearchSnapshot>();
  constructor(private options: { root: string; providers: EvidenceSearchProvider[]; now?: () => number; write?: typeof atomicWrite }) {
    if (new Set(options.providers.map(source => source.id)).size !== options.providers.length || options.providers.some(source => !/^[a-z][a-z0-9-]{0,39}$/.test(source.id))) throw Error("检索来源身份无效");
  }
  private now() { return (this.options.now ?? Date.now)(); }
  private get file() { return path.join(this.options.root, "windows-evidence-search.json"); }
  private load() { this.loaded ??= (async () => { try { const info = await fs.lstat(this.file); if (!info.isFile() || info.isSymbolicLink() || info.size > 8 * 1024 * 1024) throw Error("size"); const state = evidenceSearchStateSchema.parse(JSON.parse(await fs.readFile(this.file, "utf8"))); if (new Set(state.bookmarks.map(bookmark => bookmark.id)).size !== state.bookmarks.length || new Set(state.bookmarks.map(bookmark => bookmark.key)).size !== state.bookmarks.length || new Set(state.receipts.map(receipt => receipt.requestId)).size !== state.receipts.length) throw Error("identity"); this.state = state; } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw Error("证据收藏记录无法校验，原文件已保留。"); } })(); return this.loaded; }
  private queue<T>(action: () => Promise<T>) { const pending = this.chain.catch(() => {}).then(async () => { await this.load(); if (this.uncertain) throw this.uncertain; return action(); }); this.chain = pending; return pending; }
  private async commit(next: EvidenceSearchState) { const parsed = evidenceSearchStateSchema.parse(next), raw = JSON.stringify(parsed); if (Buffer.byteLength(raw) > 8 * 1024 * 1024) throw Error("证据收藏已达到容量上限，请先精简不再使用的收藏。"); if (this.state.revision) await writeWindowsBackup(this.file + ".previous", JSON.stringify(this.state), this.options.write); try { await writeWindowsJson(this.file, raw, this.state.revision ? JSON.stringify(this.state) : undefined, this.options.write); } catch (error) { if (error instanceof WindowsUncertainWrite) this.uncertain = error; throw error; } this.state = parsed; }
  async read() { await this.chain.catch(() => {}); await this.load(); return { ...structuredClone(this.state), ...(this.uncertain ? { issue: this.uncertain.message } : {}) }; }
  private async documents(provider: EvidenceSearchProvider) {
    const source = await provider.read(); if (source.length > 20000) throw Error("此来源记录过多，本次未完整检索");
    const documents: EvidenceSearchDocument[] = [], keys = new Set<string>(); let bytes = 0;
    for (const item of source) { const doc = draftSchema.parse(item); if (keys.has(doc.key)) throw Error("此来源存在重复身份，无法可靠定位"); keys.add(doc.key); bytes += Buffer.byteLength(doc.body); if (bytes > 64 * 1024 * 1024) throw Error("此来源文字超过本次检索容量"); if (doc.location.projectId !== doc.projectId || doc.location.itemId !== doc.workId || doc.location.runId !== doc.runId || doc.runId && !doc.workId) throw Error("检索来源位置与身份不一致"); const body = { ...doc, key: key.parse(`${provider.id}:${doc.key}`), source: provider.id }; documents.push({ ...body, fingerprint: fingerprint(body) }); }
    return documents;
  }
  async query(value: unknown): Promise<EvidenceSearchPage> {
    const input = evidenceSearchInputSchema.parse(value), terms = input.query.toLocaleLowerCase().split(/\s+/).filter(Boolean); if (terms.length > 8) throw Error("请使用最多八个检索词，以空格分隔。");
    const results = await Promise.allSettled(this.options.providers.map(source => this.documents(source))), sources: EvidenceSearchPage["sources"] = [], hits: EvidenceSearchHit[] = [];
    for (const [index, result] of results.entries()) {
      const provider = this.options.providers[index]; sources.push({ id: provider.id, label: provider.label, count: result.status === "fulfilled" ? result.value.length : 0, ...(result.status === "rejected" ? { issue: result.reason instanceof Error ? result.reason.message : "此来源尚无法读取" } : {}) });
      if (result.status === "rejected") continue;
      for (const doc of result.value) {
        if (input.projectId && doc.projectId !== input.projectId || !input.includeArchived && doc.archived || input.kinds.length && !input.kinds.includes(doc.kind)) continue;
        const searchable = `${doc.title}\n${doc.body}`.toLocaleLowerCase(); if (!terms.every(term => searchable.includes(term))) continue;
        const score = terms.reduce((total, term) => total + (doc.title.toLocaleLowerCase().includes(term) ? 10 : 1), 0), first = Math.max(0, Math.min(...terms.map(term => doc.body.toLocaleLowerCase().indexOf(term)).filter(index => index >= 0)));
        const start = Number.isFinite(first) ? Math.max(0, first - 100) : 0, end = Math.min(doc.body.length, start + 450), { body, ...metadata } = doc;
        hits.push({ ...metadata, score, excerpt: `${start ? "…" : ""}${body.slice(start, end)}${end < body.length ? "…" : ""}` });
      }
    }
    hits.sort((left, right) => right.score - left.score || right.updatedAt - left.updatedAt || left.key.localeCompare(right.key));
    if (hits.length > 20000) throw Error("匹配结果过多，请指定项目或缩小检索范围。");
    const snapshot: SearchSnapshot = { id: randomUUID(), input, checkedAt: this.now(), fingerprint: fingerprint({ input, sources, hits: hits.map(hit => [hit.key, hit.fingerprint]) }), pageSize: 40, hits, sources, complete: sources.every(source => !source.issue) };
    this.snapshots.set(snapshot.id, snapshot); while (this.snapshots.size > 8) this.snapshots.delete(this.snapshots.keys().next().value!); return this.page({ id: snapshot.id, offset: 0 });
  }
  page(value: unknown): EvidenceSearchPage { const input = z.object({ id, offset: z.number().int().min(0).max(20000) }).strict().parse(value), snapshot = this.snapshots.get(input.id); if (!snapshot || this.now() - snapshot.checkedAt > 10 * 60_000) throw Error("检索结果已过期，请重新检索。"); if (input.offset > snapshot.hits.length) throw Error("检索页位置超出结果范围"); return structuredClone({ ...snapshot, offset: input.offset, total: snapshot.hits.length, hits: snapshot.hits.slice(input.offset, input.offset + snapshot.pageSize) }); }
  async detail(value: unknown): Promise<EvidenceSearchDetail> { const input = z.object({ key, fingerprint: digest }).strict().parse(value), provider = this.options.providers.find(source => input.key.startsWith(source.id + ":")); if (!provider) throw Error("此证据来源尚不可用"); const document = (await this.documents(provider)).find(document => document.key === input.key); return { state: !document ? "missing" : document.fingerprint === input.fingerprint ? "current" : "changed", document, expectedFingerprint: input.fingerprint }; }
  bookmark(value: unknown) { const input = evidenceBookmarkInputSchema.parse(value); return this.queue(async () => {
    const receipt = this.state.receipts.find(receipt => receipt.requestId === input.requestId); if (receipt) { if (receipt.fingerprint !== fingerprint(input)) throw Error("证据收藏请求编号已用于其他内容"); return this.readResult(receipt.resultId); }
    if (input.expectedRevision !== this.state.revision) throw Error("证据收藏已变化，请刷新后重新确认。"); const detail = await this.detail({ key: input.key, fingerprint: input.fingerprint }); if (detail.state !== "current" || !detail.document) throw Error("证据来源已变化，请读取当前内容后再收藏。");
    const doc = detail.document, next = structuredClone(this.state), previous = next.bookmarks.find(bookmark => bookmark.key === doc.key), now = this.now(), bookmark = { id: previous?.id ?? randomUUID(), key: doc.key, projectId: doc.projectId, title: doc.title, fingerprint: doc.fingerprint, kind: doc.kind, location: doc.location, note: input.note, createdAt: previous?.createdAt ?? now, updatedAt: now };
    if (previous) next.bookmarks = next.bookmarks.map(value => value.id === previous.id ? bookmark : value); else next.bookmarks.push(bookmark);
    next.revision++; next.receipts.push({ requestId: input.requestId, fingerprint: fingerprint(input), resultId: bookmark.id }); await this.commit(next); return this.readResult(bookmark.id);
  }); }
  private readResult(resultId?: string) { return { ...structuredClone(this.state), resultId }; }
  remove(value: unknown) { const input = evidenceRemoveInputSchema.parse(value); return this.queue(async () => { const receipt = this.state.receipts.find(receipt => receipt.requestId === input.requestId); if (receipt) { if (receipt.fingerprint !== fingerprint(input)) throw Error("证据收藏请求编号已用于其他内容"); return this.readResult(); } if (input.expectedRevision !== this.state.revision) throw Error("证据收藏已变化，请刷新后重新确认。"); const next = structuredClone(this.state); next.bookmarks = next.bookmarks.filter(bookmark => bookmark.id !== input.id); next.receipts.push({ requestId: input.requestId, fingerprint: fingerprint(input) }); next.revision++; await this.commit(next); return this.readResult(); }); }
  async export(value: unknown) {
    const input = z.object({ id, keys: z.array(key).min(1).max(50) }).strict().parse(value); if (new Set(input.keys).size !== input.keys.length) throw Error("导出证据不能重复"); const snapshot = this.snapshots.get(input.id); if (!snapshot || this.now() - snapshot.checkedAt > 10 * 60_000) throw Error("检索结果已过期，请重新检索。");
    const documents: EvidenceSearchDocument[] = [], sources = new Map<string, EvidenceSearchDocument[]>();
    for (const key of input.keys) { const hit = snapshot.hits.find(hit => hit.key === key); if (!hit) throw Error("导出项不属于本次检索"); let docs = sources.get(hit.source); if (!docs) { const provider = this.options.providers.find(value => value.id === hit.source); if (!provider) throw Error("此证据来源尚不可用"); docs = await this.documents(provider); sources.set(hit.source, docs); } const document = docs.find(value => value.key === key); if (!document || document.fingerprint !== hit.fingerprint) throw Error("待导出证据已变化，请重新检索并选择。"); documents.push(document); }
    const content = JSON.stringify({ format: "codex-relay-evidence-selection", version: 1, query: snapshot.input, searchedAt: snapshot.checkedAt, exportedAt: this.now(), sources: snapshot.sources, complete: snapshot.complete, documents }, null, 2) + "\n";
    return { fileName: `relay-evidence-${input.id}.json`, content, sha256: createHash("sha256").update(content).digest("hex") };
  }
  async drain() { await this.chain.catch(() => {}); }
}
