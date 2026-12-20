import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicWrite } from "../src/core/store";
import { WindowsWorkbenchStore, validateWorkbenchState } from "../src/main/windows-workbench-store";
import { windowsWorkItemContentSchema, validateWindowsPlanGraph } from "../src/shared/windows-workbench";
import { itemContent, projectContent } from "./windows-workbench-fixture";

let root: string, store: WindowsWorkbenchStore;
const createProject = () => store.projectCreate({ requestId: randomUUID(), expectedRevision: store.read().revision, project: projectContent(root) }, cwd => fs.realpath(cwd));
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-workbench-store-")); store = new WindowsWorkbenchStore(root, { platform: "win32" }); await store.load(); });
afterEach(async () => { vi.restoreAllMocks(); await store.drain(); await fs.rm(root, { recursive: true, force: true }); });

describe("versioned Windows goal authority", () => {
  it("migrates only stable project metadata once and never rewrites legacy schedules", async () => {
    const home = path.join(root, "legacy"), id = randomUUID(); await fs.mkdir(home);
    const legacy = { id, name: "Existing", cwd: root, pinned: true };
    const source = { projects: [legacy], schedules: [{ title: "Do not restore", enabled: true }], preferences: { theme: "light" } };
    await fs.writeFile(path.join(home, "desktop.json"), JSON.stringify(source));
    const migrated = new WindowsWorkbenchStore(home, { platform: "win32", legacyProjects: () => [legacy] }); await migrated.load();
    expect(migrated.read().projects[0]).toMatchObject({ id, desktopProjectId: id, name: "Existing", revision: 1 }); expect(migrated.read().items).toEqual([]);
    const again = new WindowsWorkbenchStore(home, { platform: "win32", legacyProjects: () => [{ ...legacy, name: "Changed outside workbench" }] }); await again.load();
    expect(again.read().projects[0].name).toBe("Existing"); expect(JSON.parse(await fs.readFile(path.join(home, "desktop.json"), "utf8"))).toEqual(source);
  });
  it("serializes competing edits, preserves the losing draft and freezes historical versions", async () => {
    const project = await createProject(), item = await store.create({ requestId: randomUUID(), expectedRevision: store.read().revision, item: itemContent(project.id) });
    const results = await Promise.allSettled([
      store.patch({ requestId: randomUUID(), expectedRevision: item.revision, id: item.id, patch: { title: "Winning title" } }),
      store.patch({ requestId: randomUUID(), expectedRevision: item.revision, id: item.id, patch: { brief: "Losing draft must remain in UI" } }),
    ]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(store.read().items[0]).toMatchObject({ title: "Winning title", brief: item.brief, revision: 2 });
    const versions = store.history(item.id); expect(versions.map(version => version.content.title)).toEqual([item.title, "Winning title"]);
    versions[0].content.title = "Mutated returned clone"; expect(store.history(item.id)[0].content.title).toBe(item.title);
  });
  it("does not inject creation defaults into partial project or goal edits", async () => {
    let project = await createProject(); project = await store.projectPatch({ requestId: randomUUID(), expectedRevision: project.revision, id: project.id, patch: { description: "Keep this description", defaults: { sandbox: "readOnly", maxConcurrency: 1, effort: "high" } } });
    project = await store.projectPatch({ requestId: randomUUID(), expectedRevision: project.revision, id: project.id, patch: { instructions: "Only instructions change", defaults: { model: "new-model" } } });
    expect(project.description).toBe("Keep this description"); expect(project.defaults).toMatchObject({ sandbox: "readOnly", maxConcurrency: 1, effort: "high", model: "new-model" });
    const original = itemContent(project.id); original.priority = "high"; original.contextPackIds = [randomUUID()];
    const item = await store.create({ requestId: randomUUID(), expectedRevision: store.read().revision, item: original });
    const changed = await store.patch({ requestId: randomUUID(), expectedRevision: item.revision, id: item.id, patch: { title: "Only the title changes" } });
    expect(changed).toMatchObject({ scope: original.scope, exclusions: original.exclusions, criteria: original.criteria, contextPackIds: original.contextPackIds, priority: "high", steps: original.steps });
  });
  it("replays committed create before checking stale revisions and rejects request reuse", async () => {
    const project = await createProject(), input = { requestId: randomUUID(), expectedRevision: store.read().revision, item: itemContent(project.id) };
    const first = await store.create(input); await store.patch({ requestId: randomUUID(), expectedRevision: first.revision, id: first.id, patch: { title: "Later user change" } });
    expect((await store.create(input)).id).toBe(first.id); expect(store.read().items).toHaveLength(1);
    await expect(store.create({ ...input, item: { ...input.item, title: "Reused identity" } })).rejects.toThrow("请求身份");
    const reloaded = new WindowsWorkbenchStore(root, { platform: "win32" }); await reloaded.load(); expect((await reloaded.create(input)).id).toBe(first.id);
  });
  it("does not publish failed saves, drains failed work, then retries the same command", async () => {
    const project = await createProject(); let fail = true;
    const failing = new WindowsWorkbenchStore(root, { platform: "win32", write: async (file, value) => { if (file.endsWith(`${path.sep}state.json`) && fail) throw Error("disk full"); await atomicWrite(file, value); } }); await failing.load();
    const input = { requestId: randomUUID(), expectedRevision: failing.read().revision, item: itemContent(project.id) };
    await expect(failing.create(input)).rejects.toThrow("disk full"); expect(failing.read().items).toHaveLength(0); await expect(failing.drain()).resolves.toBeUndefined();
    fail = false; const result = await failing.create(input); expect(result.id).toBeTruthy(); expect(failing.read().items).toHaveLength(1);
  });
  it("recognizes an exact committed generation after a lost rename acknowledgement", async () => {
    const project = await createProject();
    const uncertain = new WindowsWorkbenchStore(root, { platform: "win32", write: async (file, value) => { await atomicWrite(file, value); if (file.endsWith(`${path.sep}state.json`)) throw Error("acknowledgement lost"); } }); await uncertain.load();
    const input = { requestId: randomUUID(), expectedRevision: uncertain.read().revision, item: itemContent(project.id) };
    const result = await uncertain.create(input); expect((await uncertain.create(input)).id).toBe(result.id);
    expect(JSON.parse(await fs.readFile(uncertain.file, "utf8")).items).toHaveLength(1);
  });
  it("recovers one complete generation while preserving corrupt primary evidence", async () => {
    const project = await createProject(); await store.projectPatch({ requestId: randomUUID(), expectedRevision: project.revision, id: project.id, patch: { name: "Latest generation" } });
    await fs.writeFile(store.file, "{corrupt primary");
    const recovered = new WindowsWorkbenchStore(root, { platform: "win32" }); await recovered.load();
    expect(recovered.read().projects[0].name).toBe(project.name); expect(recovered.issue()).toContain("恢复");
    const files = await fs.readdir(path.dirname(store.file)), preserved = files.find(file => file.includes(".invalid-")); expect(preserved).toBeTruthy();
    expect(await fs.readFile(path.join(path.dirname(store.file), preserved!), "utf8")).toBe("{corrupt primary");
    await recovered.projectPatch({ requestId: randomUUID(), expectedRevision: project.revision, id: project.id, patch: { name: "Reviewed recovery" } });
    expect(await fs.readFile(path.join(path.dirname(store.file), preserved!), "utf8")).toBe("{corrupt primary");
  });
  it("blocks both malformed generations without replacing either file with empty goals", async () => {
    await fs.writeFile(store.file, "bad-primary"); await fs.writeFile(store.previous, "bad-backup");
    const broken = new WindowsWorkbenchStore(root, { platform: "win32" }); await expect(broken.load()).rejects.toThrow("无法校验");
    expect(() => broken.read()).toThrow("尚未安全载入"); expect(await fs.readFile(store.file, "utf8")).toBe("bad-primary"); expect(await fs.readFile(store.previous, "utf8")).toBe("bad-backup");
  });
  it("detects another writer instead of overwriting newer persisted goals", async () => {
    const other = new WindowsWorkbenchStore(root, { platform: "win32" }); await other.load(); await createProject();
    await expect(other.projectCreate({ requestId: randomUUID(), expectedRevision: 0, project: projectContent(root) }, cwd => fs.realpath(cwd))).rejects.toThrow("其他进程");
    expect(JSON.parse(await fs.readFile(store.file, "utf8")).projects).toHaveLength(1);
  });
  it("does not report a failed transaction just because a renderer observer throws", async () => {
    const observing = new WindowsWorkbenchStore(root, { platform: "win32", changed: () => { throw Error("Renderer gone"); } }); await observing.load();
    const project = await observing.projectCreate({ requestId: randomUUID(), expectedRevision: 0, project: projectContent(root) }, cwd => fs.realpath(cwd)); expect(observing.read().projects[0].id).toBe(project.id);
  });
  it("rejects cross-project orphan references and cyclic plans without dropping valid data", async () => {
    const project = await createProject(), content = itemContent(project.id, 2); content.steps[0].dependsOn = [content.steps[1].id]; content.steps[1].dependsOn = [content.steps[0].id];
    expect(windowsWorkItemContentSchema.safeParse(content).success).toBe(false);
    const state = store.read(); state.projects.push({ ...state.projects[0] }); expect(() => validateWorkbenchState(state)).toThrow("重复身份");
    expect(() => validateWindowsPlanGraph([[], [0, 0]], 2)).toThrow(); expect(() => validateWindowsPlanGraph([[1], [0]], 2)).toThrow("循环"); expect(() => validateWindowsPlanGraph([[]], 1)).not.toThrow();
  });
  it("keeps this authority unavailable on non-Windows hosts", async () => {
    const other = new WindowsWorkbenchStore(path.join(root, "linux"), { platform: "linux" }); await expect(other.load()).rejects.toThrow("仅在 Windows");
    await expect(fs.stat(other.file)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
