import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { WindowsWorkNavigation } from "../src/main/windows-work-navigation";
import { WindowsWorkviews } from "../src/main/windows-workviews";
import { windowsProjectProfileSchema, windowsWorkItemContentSchema, windowsWorkItemSchema, type WindowsWorkbenchView } from "../src/shared/windows-workbench";
import { defaultWindowsPortfolioFilter, isPortfolioVisit, workvisitTarget } from "../src/shared/windows-workviews";
import { windowsNavigationKey, windowsNavigationTargetSchema, windowsImplementedProjectTools, defaultWindowsNavigatorPreferences, type WindowsNavigationCandidate } from "../src/shared/windows-navigation";
import { continuityStateSchema } from "../src/shared/windows-continuity";
import { contextStateSchema } from "../src/shared/windows-context";
import { defaults } from "../src/core/store";
import type { Snapshot } from "../src/shared/types";
import { navigationResults, navigationKeyIndex, navigateAndRecord } from "../src/renderer/windows-navigation-model";
import { resolveContextNavigation } from "../src/renderer/windows-context-navigation";
const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const project = windowsProjectProfileSchema.parse({ id: uuid(1), revision: 1, name: "Customer reports", cwd: "C:\\Reports", createdAt: 1, updatedAt: 1 });
const content = windowsWorkItemContentSchema.parse({ projectId: project.id, title: "Review customer report", brief: "Validate actual data", steps: [{ id: uuid(3), title: "Inspect", prompt: "Inspect source" }] });
const item = windowsWorkItemSchema.parse({ ...content, id: uuid(2), revision: 1, runs: [], reviews: [], decisions: [], createdAt: 1, updatedAt: 2 });
function fixture() {
  const workbench: WindowsWorkbenchView = { schemaVersion: 1, revision: 1, projects: [structuredClone(project)], items: [structuredClone(item)], runViews: [], updatedAt: 2 };
  const continuity = continuityStateSchema.parse({ schemaVersion: 1, revision: 0, handoffs: [], decisions: [], versions: [], publications: [], receipts: [] });
  const context = contextStateSchema.parse({ version: 1, revision: 1, notes: [{ id: uuid(10), revision: 1, projectId: project.id, title: "Shared project note", kind: "note", body: "Use actual evidence", tags: [], sources: [], createdAt: 1, updatedAt: 2 }, { id: uuid(11), revision: 1, projectId: project.id, workId: item.id, title: "Goal reference", kind: "specification", body: "Specific acceptance", tags: [], sources: [], createdAt: 1, updatedAt: 2 }], packs: [] });
  const snapshot: Snapshot = { ...structuredClone(defaults), platform: "win32", approvals: [], jobs: [{ id: uuid(6), title: "Original conversation", prompt: "Original input", cwd: project.cwd, mode: "cli", model: "", effort: "medium", bucket: "codex", approvalPolicy: "on-request", sandbox: "readOnly", rotations: 0, createdAt: 1, updatedAt: 2, state: "paused", stopIntent: "pause" }] };
  const options = { platform: "win32" as const, readWorkbench: async () => workbench, readContinuity: async () => continuity, readContext: async () => context, snapshot: () => snapshot, now: () => 100 };
  return { service: new WindowsWorkNavigation(options), options, workbench, context, snapshot };
}
const roots: string[] = []; afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))); });

it("catalogs all supported domains and sends unbound project knowledge to project tools without substituting a goal", async () => {
  const f = fixture(), catalog = await f.service.catalog();
  expect(catalog.issues).toEqual([]); expect(catalog.records.filter(record => record.target.kind === "projectTool")).toHaveLength(windowsImplementedProjectTools.length + 1);
  const shared = catalog.records.find(record => record.title === "Shared project note")!; expect(shared.target).toEqual({ kind: "projectTool", projectId: project.id, tab: "knowledge", recordId: uuid(10), recordKind: "note" });
  const goal = catalog.records.find(record => record.title === "Goal reference")!; expect(goal.target).toMatchObject({ kind: "work", itemId: item.id, tab: "context", reference: { id: uuid(11), kind: "note" } });
  expect(catalog.records.filter(record => record.target.kind === "evidence").map(record => record.title)).toHaveLength(3);
  expect(f.snapshot.jobs[0].stopIntent).toBe("pause");
});

it("resolves exact current identities and rejects missing or cross-project targets even when titles match", async () => {
  const f = fixture(), target = { kind: "work" as const, projectId: project.id, itemId: item.id, tab: "brief" as const };
  expect(await f.service.resolve({ target })).toMatchObject({ target, title: item.title });
  f.workbench.items[0].id = uuid(20); await expect(f.service.resolve({ target })).rejects.toThrow("原工作目标已不存在");
  await expect(f.service.resolve({ target: { kind: "job", jobId: uuid(99) } })).rejects.toThrow("原执行会话已不存在");
  f.workbench.projects[0].archivedAt = 4; await expect(f.service.resolve({ target: { kind: "projectTool", projectId: project.id, tab: "readiness" } })).rejects.toThrow("已归档");
});

it("reports partial catalog sources instead of inventing zero records and does not promise unsupported record navigation", async () => {
  const f = fixture(), service = new WindowsWorkNavigation({ ...f.options, readContinuity: async () => { throw Error("continuity offline"); } });
  const catalog = await service.catalog(); expect(catalog.records.some(record => record.group === "goals")).toBe(true); expect(catalog.issues).toEqual([{ source: "交接与决策", message: "continuity offline" }]);
  expect(windowsNavigationTargetSchema.safeParse({ kind: "projectTool", projectId: project.id, tab: "deliveries", recordId: uuid(99) }).success).toBe(false);
  expect(windowsNavigationTargetSchema.safeParse({ kind: "work", projectId: project.id, itemId: item.id, tab: "brief", reference: { kind: "note", id: uuid(10) } }).success).toBe(false);
  await expect(new WindowsWorkNavigation({ ...f.options, platform: "linux" }).handle("windows.navigation.resolve", { target: { kind: "screen", screen: "work" } })).rejects.toThrow("仅在 Windows");
});

it("extends the existing single history, keeps portfolio locations, branches correctly and restores pins after restart", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-nav-")); roots.push(root); const service = new WindowsWorkviews(root, { platform: "win32" });
  let view = await service.read(), request = 100;
  const change = async (name: string, body: Record<string, unknown>) => { view = await service.handle(`windows.workviews.${name}`, { requestId: uuid(request++), expectedRevision: view.revision, ...body }); return view; };
  await change("visit", { location: { projectId: project.id, itemId: item.id, tab: "brief" } });
  await change("navigator.visit", { target: { kind: "projectTool", projectId: project.id, tab: "handoffs" }, label: "Handoffs", detail: project.name });
  await change("navigator.visit", { target: { kind: "job", jobId: uuid(6) }, label: "Original conversation", detail: project.cwd });
  expect(view.history).toHaveLength(3); expect(view.history.filter(isPortfolioVisit)).toHaveLength(1); expect(workvisitTarget(view.history[0])).toMatchObject({ kind: "work", itemId: item.id });
  await change("history.move", { entryId: view.history[0].id });
  await change("navigator.visit", { target: { kind: "screen", screen: "attention" }, label: "Needs attention", detail: "Work" });
  expect(view.history).toHaveLength(2); expect(view.historyIndex).toBe(1);
  await change("navigator.pin", { target: { kind: "projectTool", projectId: project.id, tab: "decisions" }, label: "Decision registry", detail: project.name, pinned: true });
  await change("navigator.preferences", { query: "review report", group: "goals", focusedKey: "goal-original" });
  const restored = await new WindowsWorkviews(root, { platform: "win32" }).read(); expect(restored.history).toEqual(view.history); expect(restored.navigator).toMatchObject({ query: "review report", group: "goals", pins: [{ label: "Decision registry" }] });
  expect((await fs.readdir(root)).every(file => file.startsWith("windows-workviews"))).toBe(true);
});

it("reads old workview history without data loss or a second migration file", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-nav-old-")); roots.push(root);
  const location = { projectId: project.id, itemId: item.id, tab: "brief" };
  await fs.writeFile(path.join(root, "windows-workviews.json"), JSON.stringify({ schemaVersion: 1, revision: 3, views: [], session: { filter: defaultWindowsPortfolioFilter(), page: 0 }, attention: { query: "", kind: "all" }, history: [{ id: uuid(40), location, at: 5 }], historyIndex: 0, receipts: [] }));
  const view = await new WindowsWorkviews(root, { platform: "win32" }).read(); expect(view.history[0].location).toEqual(location); expect(view.navigator).toEqual(defaultWindowsNavigatorPreferences()); expect(view.revision).toBe(3);
});

it("ranks normalized and multi-term queries, caps rendering, keeps exact pin identities and protects IME/caret controls", async () => {
  const f = fixture(), records = (await f.service.catalog()).records;
  const result = navigationResults(records, "ＲＥＶＩＥＷ customer", "goals", { preferences: defaultWindowsNavigatorPreferences(), history: [] }); expect(result.results.map(value => value.target)).toEqual([{ kind: "work", projectId: project.id, itemId: item.id, tab: "brief" }]);
  const many: WindowsNavigationCandidate[] = Array.from({ length: 5000 }, (_, i) => ({ key: String(i), group: "goals", target: { kind: "work", projectId: project.id, itemId: item.id, tab: "brief" }, title: `Report ${i}`, subtitle: "Customer", keywords: "" }));
  expect(navigationResults(many, "report", "all", { preferences: defaultWindowsNavigatorPreferences(), history: [], limit: 40 }).results).toHaveLength(40);
  expect(navigationKeyIndex("ArrowDown", 0, 8, { composing: true })).toBeUndefined(); expect(navigationKeyIndex("ArrowDown", 0, 8, { keyCode: 229 })).toBeUndefined(); expect(navigationKeyIndex("Home", 3, 8, { query: "text" })).toBeUndefined(); expect(navigationKeyIndex("End", 3, 8)).toBe(7); expect(navigationKeyIndex("ArrowUp", 0, 8)).toBe(7);
  expect(windowsNavigationKey({ kind: "work", projectId: project.id, itemId: item.id, tab: "brief" })).not.toBe(windowsNavigationKey({ kind: "work", projectId: project.id, itemId: item.id, tab: "review" }));
});

it("records a visit only after exact source resolution and acknowledged opening; a cancelled draft guard leaves history unchanged", async () => {
  const events: string[] = [];
  await expect(navigateAndRecord(async () => { events.push("checked"); return item.id; }, async () => { events.push("cancelled"); throw Error("Draft guard cancelled"); }, async () => { events.push("recorded"); return true; })).rejects.toThrow("cancelled"); expect(events).toEqual(["checked", "cancelled"]);
  events.length = 0;
  const result = await navigateAndRecord(async () => { events.push("checked"); return item.id; }, async () => { events.push("opened"); }, async () => { events.push("recorded"); return false; }); expect(events).toEqual(["checked", "opened", "recorded"]); expect(result.recorded).toBe(false);
});

it("locates an archived exact context record without replacing an unrelated editor draft", () => {
  const f = fixture(); f.context.notes[0].archivedAt = 3;
  const record = resolveContextNavigation(f.context, project.id, { requestId: uuid(60), id: uuid(10), kind: "note" }); expect(record.record.id).toBe(uuid(10)); expect(record.record.archivedAt).toBe(3);
  expect(() => resolveContextNavigation(f.context, uuid(99), { requestId: uuid(60), id: uuid(10), kind: "note" })).toThrow("不属于");
  expect(() => resolveContextNavigation(f.context, project.id, { requestId: uuid(60), id: uuid(99), kind: "note" })).toThrow("不存在");
});
