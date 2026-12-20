import { beforeEach, afterEach, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { WindowsContext } from "../src/main/windows-context";
import { contextPrompt, contextPath } from "../src/shared/windows-context";
import { atomicWrite } from "../src/core/store";

let root: string, cwd: string, projectId: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-context-")); cwd = path.join(root, "project"); await fs.mkdir(cwd); projectId = randomUUID(); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
const service = (extra: Partial<ConstructorParameters<typeof WindowsContext>[0]> = {}) => new WindowsContext({ root: path.join(root, "state"), project: id => id === projectId ? { id, cwd } : undefined, ...extra });
const note = () => ({ projectId, kind: "decision" as const, title: "Delivery decision", body: "Use stable IDs and verify results", tags: ["acceptance"], sources: [] });
async function pack(s = service()) {
  await fs.writeFile(path.join(cwd, "spec.md"), "# Requirement\nStable IDs\n");
  const preview = await s.preview({ projectId, title: "Specification", paths: ["spec.md"], noteIds: [] });
  return { s, result: await s.capture({ revision: 0, previewId: preview.id }) };
}
it("persists selected files and explicit decisions, restores exact bytes, and detects later source changes", async () => {
  const s = service(), saved = await s.saveNote({ revision: 0, note: note() });
  await fs.writeFile(path.join(cwd, "spec.md"), "\ufeff# Chinese 中文\r\n");
  const preview = await s.preview({ projectId, title: "Brief", paths: ["spec.md"], noteIds: [saved.note.id] });
  expect(preview.files[0].content).toBe("\ufeff# Chinese 中文\r\n");
  const captured = await s.capture({ revision: 1, previewId: preview.id });
  expect((await service().list()).packs[0]).toEqual(captured.pack);
  expect((await s.compare(captured.pack.id)).current).toBe(true);
  await fs.writeFile(path.join(cwd, "spec.md"), "changed");
  const comparison = await s.compare(captured.pack.id);
  expect(comparison.current).toBe(false); expect(comparison.files[0].status).toBe("changed");
  expect(contextPrompt([captured.pack])).toContain("Chinese 中文");
  expect(contextPrompt([captured.pack])).toContain("Use stable IDs");
  expect((await s.get(captured.pack.id)).files[0].content).not.toBe("changed");
});
it("rejects a stale preview without recording a changed file as the previewed version", async () => {
  const s = service(); await fs.writeFile(path.join(cwd, "spec.md"), "v1");
  const preview = await s.preview({ projectId, title: "Snapshot", paths: ["spec.md"], noteIds: [] });
  await fs.writeFile(path.join(cwd, "spec.md"), "v2");
  await expect(s.capture({ revision: 0, previewId: preview.id })).rejects.toThrow("已变化");
  expect((await s.list()).packs).toHaveLength(0);
});
it("does not publish failed writes and retries with the same revision", async () => {
  let fail = true;
  const s = service({ write: async (file, value) => { if (fail && !file.endsWith(".previous")) throw Error("disk full"); await atomicWrite(file, value); } });
  await expect(s.saveNote({ revision: 0, note: note() })).rejects.toThrow("disk full");
  expect((await s.list()).notes).toHaveLength(0); fail = false;
  expect((await s.saveNote({ revision: 0, note: note() })).view.revision).toBe(1);
  await expect(s.saveNote({ revision: 0, note: note() })).rejects.toThrow("其他窗口");
  await s.drain();
});
it("expires previews and rejects archived or edited selected decisions", async () => {
  let now = 1_700_000_000_000;
  const s = service({ now: () => now }), saved = await s.saveNote({ revision: 0, note: note() });
  const preview = await s.preview({ projectId, title: "Decision", paths: [], noteIds: [saved.note.id] });
  now += 16 * 60_000;
  await expect(s.capture({ revision: 1, previewId: preview.id })).rejects.toThrow("过期");
  const second = await s.preview({ projectId, title: "Decision", paths: [], noteIds: [saved.note.id] });
  await s.archive({ revision: 1, id: saved.note.id, kind: "note", archived: true });
  await expect(s.capture({ revision: 2, previewId: second.id })).rejects.toThrow("已变化");
});
it("rejects traversal, Windows device names, credentials, binary, oversized and invalid UTF-8 sources", async () => {
  for (const value of ["../outside", "CON.txt", "spec.md:secret", "a/../b", "C:\\outside", "a/.", ".git/config"]) expect(contextPath.safeParse(value).success).toBe(false);
  const s = service();
  for (const [name, data] of [[".env", "SECRET=value"], ["binary.txt", Buffer.from([0, 1])], ["large.txt", Buffer.alloc(512 * 1024 + 1, 65)], ["legacy.txt", Buffer.from([255, 255])]] as const) {
    await fs.writeFile(path.join(cwd, name), data);
    await expect(s.preview({ projectId, title: "Bad", paths: [name], noteIds: [] })).rejects.toThrow();
  }
  if (process.platform !== "win32") {
    await fs.writeFile(path.join(root, "outside.txt"), "outside"); await fs.symlink(path.join(root, "outside.txt"), path.join(cwd, "link.txt"));
    await expect(s.preview({ projectId, title: "Bad", paths: ["link.txt"], noteIds: [] })).rejects.toThrow("超出");
    await fs.writeFile(path.join(cwd, "auth.json"), '{"credential":"private"}');
    await fs.symlink(path.join(cwd, "auth.json"), path.join(cwd, "reference.md"));
    await expect(s.preview({ projectId, title: "Alias", paths: ["reference.md"], noteIds: [] })).rejects.toThrow("凭据");
    await fs.mkdir(path.join(cwd, ".git")); await fs.writeFile(path.join(cwd, ".git", "config"), "private git configuration");
    await fs.symlink(path.join(cwd, ".git", "config"), path.join(cwd, "guide.md"));
    await expect(s.preview({ projectId, title: "Alias", paths: ["guide.md"], noteIds: [] })).rejects.toThrow("凭据");
  }
});
it("exports a bounded portable capsule, validates integrity, and imports without reusing source identities", async () => {
  const { s, result } = await pack(); const capsule = await s.export(result.pack.id);
  const exported = JSON.stringify(capsule); expect(exported).not.toContain(cwd); expect(exported).not.toContain(projectId);
  const preview = await s.previewImport(projectId, exported);
  const imported = await s.import({ revision: 1, previewId: preview.previewId });
  expect(imported.pack.id).not.toBe(result.pack.id); expect(imported.pack.origin).toBe("imported");
  expect(imported.pack.files).toEqual(result.pack.files);
  capsule.files[0].content = "tampered";
  await expect(s.previewImport(projectId, JSON.stringify(capsule))).rejects.toThrow("校验失败");
});
it("searches explicit project knowledge with snippets and excludes archives by default", async () => {
  const s = service(), saved = await s.saveNote({ revision: 0, note: note() });
  const results = await s.search({ query: "stable acceptance", projectId });
  expect(results).toHaveLength(1); expect(results[0].id).toBe(saved.note.id);
  await s.archive({ revision: 1, id: saved.note.id, kind: "note", archived: true });
  expect(await s.search({ query: "stable" })).toHaveLength(0);
  expect(await s.search({ query: "stable", archived: true })).toHaveLength(1);
});
it("never replaces a corrupt authoritative store with empty data", async () => {
  await fs.mkdir(path.join(root, "state")); await fs.writeFile(path.join(root, "state", "windows-context.json"), "{broken");
  const s = service(); await expect(s.saveNote({ revision: 0, note: note() })).rejects.toThrow("原文件已保留");
  expect(await fs.readFile(path.join(root, "state", "windows-context.json"), "utf8")).toBe("{broken");
});
it("reconciles lost save acknowledgements for notes, captures and imports without duplicates", async () => {
  const s = service(), command = { revision: 0, requestId: randomUUID(), note: note() };
  const saved = await s.saveNote(command); expect((await s.saveNote(command)).note.id).toBe(saved.note.id);
  await expect(s.saveNote({ ...command, note: { ...command.note, title: "Different" } })).rejects.toThrow("其他内容");
  await fs.writeFile(path.join(cwd, "spec.md"), "\ufeffSnapshot\r\n");
  const preview = await s.preview({ projectId, title: "BOM roundtrip", paths: ["spec.md"], noteIds: [] });
  const first = await s.capture({ revision: 1, previewId: preview.id });
  expect((await service().capture({ revision: 1, previewId: preview.id })).pack.id).toBe(first.pack.id);
  const capsule = await s.export(first.pack.id), importedPreview = await s.previewImport(projectId, JSON.stringify(capsule));
  const imported = await s.import({ revision: 2, previewId: importedPreview.previewId });
  expect((await service().import({ revision: 2, previewId: importedPreview.previewId })).pack.id).toBe(imported.pack.id);
  expect(imported.pack.files[0].content).toBe("\ufeffSnapshot\r\n"); expect((await s.list()).packs).toHaveLength(2);
});
