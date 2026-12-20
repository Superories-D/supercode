import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { WindowsBaselines } from "../src/main/windows-baselines";
import { readProjectFile } from "../src/main/windows-project-files";
import { baselineLineDiff } from "../src/shared/windows-baselines";
import { atomicWrite } from "../src/core/store";
import type { WindowsWorkItemView } from "../src/shared/windows-workbench";
import { itemContent, projectContent } from "./windows-workbench-fixture";

let root: string, cwd: string, stateRoot: string, view: WindowsWorkItemView;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-baselines-")); cwd = path.join(root, "project"); stateRoot = path.join(root, "data"); await fs.mkdir(cwd);
  const projectId = randomUUID(); view = { project: { ...projectContent(cwd), id: projectId, revision: 1, createdAt: 1, updatedAt: 1 },
    item: { ...itemContent(projectId), id: randomUUID(), revision: 1, createdAt: 1, updatedAt: 1, runs: [], reviews: [], decisions: [] }, runs: [] };
  await fs.writeFile(path.join(cwd, "source.ts"), "\ufeffconst value = 1;\r\n");
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
const service = (options: Partial<ConstructorParameters<typeof WindowsBaselines>[0]> = {}) => new WindowsBaselines({ root: stateRoot, item: async id => { if (id !== view.item.id) throw Error("missing"); return structuredClone(view); }, ...options });
async function capture(s = service(), paths = ["source.ts", "result.json"]) { const preview = await s.preview({ itemId: view.item.id, title: "Before implementation", paths }); return { s, preview, baseline: await s.capture({ previewId: preview.id, expectedRevision: 0 }) }; }
it("captures exactly selected files, preserves UTF-8 BOM bytes and records proposed outputs as absent", async () => {
  const s = service(), preview = await s.preview({ itemId: view.item.id, title: "Baseline", paths: ["source.ts", "result.json"] });
  expect((await s.list()).baselines).toHaveLength(0); expect(preview.baseline.files[0].content).toBe("\ufeffconst value = 1;\r\n"); expect(preview.baseline.files[1].status).toBe("missing");
  const baseline = await s.capture({ previewId: preview.id, expectedRevision: 0 }); expect((await service().detail(baseline.id))).toEqual(baseline);
  expect((await service().capture({ previewId: preview.id, expectedRevision: 0 })).id).toBe(baseline.id);
});
it("shows complete digest evidence for binary or large files without presenting them as decoded source text", async () => {
  await fs.writeFile(path.join(cwd, "binary.dat"), Buffer.from([0, 255, 1])); await fs.writeFile(path.join(cwd, "large.txt"), Buffer.alloc(200000, 65));
  const binary = await readProjectFile(cwd, "binary.dat"), large = await readProjectFile(cwd, "large.txt");
  expect(binary.representation).toBe("binary"); expect(binary.content).toBeUndefined(); expect(binary.sha256).toHaveLength(64);
  expect(large.representation).toBe("hash-only"); expect(large.bytes).toBe(200000); expect(large.content).toBeUndefined();
});
it("rejects a changed file or changed work agreement between preview and capture", async () => {
  const s = service(), first = await s.preview({ itemId: view.item.id, title: "Baseline", paths: ["source.ts"] });
  await fs.writeFile(path.join(cwd, "source.ts"), "changed"); await expect(s.capture({ previewId: first.id, expectedRevision: 0 })).rejects.toThrow("已经变化");
  const second = await s.preview({ itemId: view.item.id, title: "Baseline", paths: ["source.ts"] }); view.project.revision++;
  await expect(s.capture({ previewId: second.id, expectedRevision: 0 })).rejects.toThrow("约定已变化"); expect((await s.list()).baselines).toHaveLength(0);
});
it("compares changed, added and removed files against the fixed contents and retains meaningful text lines", async () => {
  await fs.writeFile(path.join(cwd, "removed.md"), "old text\n"); const { s, baseline } = await capture(service(), ["source.ts", "result.json", "removed.md"]);
  await fs.writeFile(path.join(cwd, "source.ts"), "\ufeffconst value = 2;\r\n"); await fs.writeFile(path.join(cwd, "result.json"), '{"ready":true}'); await fs.rm(path.join(cwd, "removed.md"));
  const result = await s.compare({ id: baseline.id }); expect(result.files.map(file => file.status)).toEqual(["changed", "added", "removed"]);
  expect(result.files[0].diff.some(line => line.kind === "added" && line.text.includes("2"))).toBe(true); expect((await s.detail(baseline.id)).files[0].content).toContain("1");
});
it("re-reads the workspace before persisting a conclusion and preserves immutable observation receipts", async () => {
  const { s, baseline } = await capture(); const compared = await s.compare({ id: baseline.id }); await fs.writeFile(path.join(cwd, "source.ts"), "later change");
  const command = { comparisonId: compared.id, requestId: randomUUID(), expectedRevision: 1, outcome: "expected", note: "I inspected the selected changes." };
  await expect(s.decision(command)).rejects.toThrow("审阅期间已变化");
  const current = await s.compare({ id: baseline.id }), valid = { ...command, comparisonId: current.id }; const accepted = await s.decision(valid);
  expect((await s.decision(valid)).id).toBe(accepted.id); expect((await service().list()).decisions).toHaveLength(1);
  expect((await s.export({ id: baseline.id })).content).toContain("I inspected");
});
it("holds an independent project lease and releases it after both successful and rejected reads", async () => {
  const releases = vi.fn(), acquire = vi.fn(async () => releases), s = service({ acquireLease: acquire });
  await s.preview({ itemId: view.item.id, title: "Readable", paths: ["source.ts"] }); expect(releases).toHaveBeenCalledTimes(1);
  await fs.mkdir(path.join(cwd, "directory"));
  await expect(s.preview({ itemId: view.item.id, title: "Blocked", paths: ["directory"] })).rejects.toThrow();
  expect(releases).toHaveBeenCalledTimes(2);
  const blocked = service({ acquireLease: async () => { throw Error("project still executing"); } });
  await expect(blocked.preview({ itemId: view.item.id, title: "Blocked", paths: ["source.ts"] })).rejects.toThrow("still executing"); expect((await blocked.list()).baselines).toHaveLength(0);
});
it("rejects credentials, traversal, device paths and symlinks hiding an external or sensitive source", async () => {
  for (const value of ["../outside", "a:stream", "NUL.txt", ".git/config", ".env", "auth.json"]) await expect(readProjectFile(cwd, value)).rejects.toThrow();
  if (process.platform !== "win32") {
    await fs.writeFile(path.join(cwd, "auth.json"), "private"); await fs.symlink(path.join(cwd, "auth.json"), path.join(cwd, "guide.md"));
    await expect(readProjectFile(cwd, "guide.md")).rejects.toThrow("凭据");
    await fs.mkdir(path.join(root, "outside")); await fs.symlink(path.join(root, "outside"), path.join(cwd, "redirect"));
    await expect(readProjectFile(cwd, "redirect/not-created.txt")).rejects.toThrow("超出");
  }
});
it("keeps exact Git status columns and detects changes between preview and capture", async () => {
  const git = promisify(execFile), command = (...args: string[]) => git("git", ["-C", cwd, ...args]);
  await command("init", "-q"); await command("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid.test", "add", "source.ts");
  await command("-c", "user.name=Fixture", "-c", "user.email=fixture@invalid.test", "commit", "-qm", "baseline");
  await fs.writeFile(path.join(cwd, "source.ts"), "modified\n"); const s = service(), preview = await s.preview({ itemId: view.item.id, title: "Git snapshot", paths: ["source.ts"] });
  expect(preview.baseline.git?.files[0].index).toBe(" "); expect(preview.baseline.git?.files[0].worktree).toBe("M");
  await command("add", "source.ts"); await expect(s.capture({ previewId: preview.id, expectedRevision: 0 })).rejects.toThrow("Git 状态已变化");
});
it("reconciles writes that committed before losing acknowledgement and rejects a tampered baseline", async () => {
  const { baseline } = await capture(service({ write: async (file, data) => { await atomicWrite(file, data); throw Error("acknowledgement lost"); } }));
  expect((await service().detail(baseline.id)).fingerprint).toBe(baseline.fingerprint);
  const file = path.join(stateRoot, "windows-baselines.json"), state = JSON.parse(await fs.readFile(file, "utf8")); state.baselines[0].files[0].content = "tampered"; await fs.writeFile(file, JSON.stringify(state));
  await expect(service().list()).rejects.toThrow("原文件已保留");
});
it("keeps text diff bounded while preserving insertions, deletions, context and full-file integrity separately", () => {
  const result = baselineLineDiff("same\nold\nlast", "same\nnew\nlast"); expect(result.lines.map(line => line.kind)).toEqual(["same", "removed", "added", "same"]);
  const large = baselineLineDiff(Array.from({ length: 2000 }, (_, index) => `before ${index}`).join("\n"), Array.from({ length: 2000 }, (_, index) => `after ${index}`).join("\n"));
  expect(large.truncated).toBe(true); expect(large.lines.length).toBeLessThanOrEqual(400);
});
it("binds a comparison to the observed work agreement and rejects changes during or after reading", async () => {
  const { baseline } = await capture(); let change = false; const s = service({ acquireLease: async () => { if (change) view.item.brief += " changed during comparison"; return () => {}; } });
  change = true; await expect(s.compare({ id: baseline.id })).rejects.toThrow("比较期间"); change = false;
  const compared = await s.compare({ id: baseline.id }); view.item.brief += " changed after comparison";
  await expect(s.decision({ comparisonId: compared.id, requestId: randomUUID(), expectedRevision: 1, outcome: "expected", note: "Old purpose" })).rejects.toThrow("审阅期间"); expect((await s.list()).decisions).toHaveLength(0);
});
it("keeps archive receipts authoritative after reopening and rejects mismatched reused requests", async () => {
  const { s, baseline } = await capture(), command = { id: baseline.id, requestId: randomUUID(), expectedRevision: 1, archived: true };
  await s.archive(command); await s.archive({ ...command, requestId: randomUUID(), expectedRevision: 2, archived: false });
  expect((await service().archive(command)).revision).toBe(3); expect((await service().detail(baseline.id)).archivedAt).toBeUndefined();
  await expect(s.archive({ ...command, archived: false })).rejects.toThrow("请求编号");
});
it("fails closed for a receipt without its referenced decision and keeps the damaged record for recovery", async () => {
  const { s, baseline } = await capture(), compared = await s.compare({ id: baseline.id }); await s.decision({ comparisonId: compared.id, requestId: randomUUID(), expectedRevision: 1, outcome: "expected", note: "Confirmed evidence" });
  const file = path.join(stateRoot, "windows-baselines.json"), data = JSON.parse(await fs.readFile(file, "utf8")); data.decisions = []; await fs.writeFile(file, JSON.stringify(data));
  await expect(service().list()).rejects.toThrow("原文件已保留"); expect(JSON.parse(await fs.readFile(file, "utf8")).receipts).toHaveLength(1);
});
