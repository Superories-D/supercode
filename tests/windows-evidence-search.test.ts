import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { WindowsEvidenceSearch } from "../src/main/windows-evidence-search";
import type { EvidenceSearchDraft } from "../src/shared/windows-evidence-search";
import { atomicWrite } from "../src/core/store";
let root: string, docs: EvidenceSearchDraft[], projectId: string, workId: string, fail: boolean, now: number;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-evidence-search-")); projectId = randomUUID(); workId = randomUUID(); fail = false; now = 1000; docs = [{ key: "one", kind: "goal", projectId, workId, title: "Windows release", body: "Accepted evidence explains the migration decision", updatedAt: 1, archived: false, location: { projectId, itemId: workId, tab: "brief" } }]; });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
function service(write?: typeof atomicWrite) { return new WindowsEvidenceSearch({ root, now: () => now, write, providers: [{ id: "work", label: "Goals", read: async () => structuredClone(docs) }, { id: "other", label: "Additional evidence", read: async () => { if (fail) throw Error("unavailable store"); return []; } }] }); }
it("searches every term, filters exact project/kind/archive scope, and never treats a failed source as empty success", async () => {
  const s = service(); fail = true; const result = await s.query({ query: "release migration" }); expect(result.total).toBe(1); expect(result.complete).toBe(false); expect(result.sources[1].issue).toContain("unavailable");
  expect((await s.query({ query: "release absent" })).total).toBe(0); expect((await s.query({ query: "release", projectId: randomUUID() })).total).toBe(0); expect((await s.query({ query: "release", kinds: ["review"] })).total).toBe(0);
  docs[0].archived = true; expect((await s.query({ query: "release" })).total).toBe(0); expect((await s.query({ query: "release", includeArchived: true })).total).toBe(1);
});
it("re-reads the precise source and reports changed or missing identity without substituting an identically named record", async () => {
  const s = service(), hit = (await s.query({ query: "release" })).hits[0], ref = { key: hit.key, fingerprint: hit.fingerprint };
  expect((await s.detail(ref)).state).toBe("current"); docs[0].body += " revised"; expect((await s.detail(ref)).state).toBe("changed"); docs[0].key = "replacement"; expect((await s.detail(ref)).state).toBe("missing");
});
it("keeps pagination on one bounded search snapshot while later source changes require fresh inspection", async () => {
  docs = Array.from({ length: 95 }, (_, index) => ({ ...docs[0], key: `item-${index}`, updatedAt: index })); const s = service(), first = await s.query({ query: "release" }); expect(first.hits).toHaveLength(40); docs = [];
  const second = s.page({ id: first.id, offset: 40 }); expect(second.total).toBe(95); expect(second.fingerprint).toBe(first.fingerprint); expect(new Set([...first.hits, ...second.hits].map(hit => hit.key)).size).toBe(80);
  now += 600001; expect(() => s.page({ id: first.id, offset: 80 })).toThrow("过期");
});
it("persists exact-source bookmarks, makes lost acknowledgement retry idempotent and rejects competing writes", async () => {
  const s = service(), hit = (await s.query({ query: "release" })).hits[0], command = { requestId: randomUUID(), expectedRevision: 0, key: hit.key, fingerprint: hit.fingerprint, note: "release reason" };
  const saved = await s.bookmark(command); expect(saved.bookmarks).toHaveLength(1); expect((await service().bookmark(command)).resultId).toBe(saved.resultId);
  await expect(s.bookmark({ ...command, note: "changed" })).rejects.toThrow("编号"); await expect(s.bookmark({ ...command, requestId: randomUUID() })).rejects.toThrow("已变化");
  docs[0].body += " changed"; await expect(s.bookmark({ ...command, requestId: randomUUID(), expectedRevision: 1 })).rejects.toThrow("来源已变化");
});
it("exports complete selected text only after rechecking exact identities, including partial-source disclosure", async () => {
  const s = service(); fail = true; const result = await s.query({ query: "release" }), command = { id: result.id, keys: [result.hits[0].key] }, exported = await s.export(command), parsed = JSON.parse(exported.content);
  expect(parsed.documents[0].body).toBe(docs[0].body); expect(parsed.complete).toBe(false); expect(exported.sha256).toHaveLength(64);
  docs[0].body += " changed"; await expect(s.export(command)).rejects.toThrow("已变化"); await expect(s.export({ ...command, keys: ["work:not-in-query"] })).rejects.toThrow("不属于");
});
it("fails a source with duplicate or mismatched target identity without publishing ambiguous matches", async () => {
  const s = service(); docs.push(structuredClone(docs[0])); let result = await s.query({ query: "release" }); expect(result.complete).toBe(false); expect(result.hits).toHaveLength(0); expect(result.sources[0].issue).toContain("重复"); docs.pop(); docs[0].location.itemId = randomUUID(); result = await s.query({ query: "release" }); expect(result.sources[0].issue).toContain("身份");
});
it("reconciles a committed primary write and preserves a corrupt bookmark ledger", async () => {
  const s = service(async (file, text) => { await atomicWrite(file, text); if (file.endsWith("windows-evidence-search.json")) throw Error("ack lost"); }), hit = (await s.query({ query: "release" })).hits[0];
  await s.bookmark({ requestId: randomUUID(), expectedRevision: 0, key: hit.key, fingerprint: hit.fingerprint }); expect((await service().read()).bookmarks).toHaveLength(1);
  const file = path.join(root, "windows-evidence-search.json"); await fs.writeFile(file, "damaged"); await expect(service().read()).rejects.toThrow("原文件已保留"); expect(await fs.readFile(file, "utf8")).toBe("damaged");
});
it("removes a bookmark with a durable replay receipt without modifying its source", async () => {
  const s = service(), hit = (await s.query({ query: "release" })).hits[0], saved = await s.bookmark({ requestId: randomUUID(), expectedRevision: 0, key: hit.key, fingerprint: hit.fingerprint }), command = { id: saved.resultId, requestId: randomUUID(), expectedRevision: 1 };
  expect((await s.remove(command)).bookmarks).toHaveLength(0); expect((await service().remove(command)).revision).toBe(2); expect(docs).toHaveLength(1);
});
it("rejects unbound item or run navigation instead of allowing a document to point at another domain identity", async () => {
  const s = service(); delete docs[0].workId; const result = await s.query({ query: "release" }); expect(result.total).toBe(0); expect(result.sources[0].issue).toContain("身份");
  delete docs[0].location.itemId; docs[0].runId = randomUUID(); docs[0].location.runId = docs[0].runId; expect((await s.query({ query: "release" })).sources[0].issue).toContain("身份");
});
it("reads each selected provider once for an export and preserves one authoritative source snapshot", async () => {
  docs.push({ ...docs[0], key: "two", title: "Another release decision" }); const read = vi.fn(async () => structuredClone(docs));
  const s = new WindowsEvidenceSearch({ root, providers: [{ id: "work", label: "Work", read }] }), page = await s.query({ query: "release" }); read.mockClear();
  const exported = JSON.parse((await s.export({ id: page.id, keys: page.hits.map(value => value.key) })).content); expect(read).toHaveBeenCalledOnce(); expect(exported.documents).toHaveLength(2);
});
it("does not publish identities longer than the bookmark/detail contract can safely address", async () => {
  docs[0].key = "x".repeat(400); const result = await service().query({ query: "release" }); expect(result.hits).toHaveLength(0); expect(result.complete).toBe(false);
});
