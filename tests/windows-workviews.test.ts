import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WindowsWorkviews } from "../src/main/windows-workviews";
import { atomicWrite } from "../src/core/store";
import { defaultWindowsPortfolioFilter } from "../src/shared/windows-workviews";
let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-workviews-")); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
const service = () => new WindowsWorkviews(root, { platform: "win32", now: () => 1000 });
const save = (expectedRevision = 0, name = "Due for review") => ({ requestId: randomUUID(), expectedRevision, name, filter: { ...defaultWindowsPortfolioFilter(), statuses: ["awaiting-review" as const], priorities: ["high" as const] } });

describe("Windows personal work views", () => {
  it("persists named views, exact idempotent receipts, focus and filters across process instances", async () => {
    const store = service(), request = save();
    const first = await store.handle("windows.workviews.view.save", request), retry = await store.handle("windows.workviews.view.save", request);
    expect(first.views).toHaveLength(1); expect(retry.revision).toBe(first.revision); expect(retry.resultId).toBe(first.resultId);
    const location = { projectId: randomUUID(), itemId: randomUUID(), tab: "review" as const };
    const current = await store.handle("windows.workviews.session.save", { requestId: randomUUID(), expectedRevision: first.revision, session: { filter: request.filter, selectedViewId: first.resultId, focus: location, page: 2 } });
    const recovered = await service().read(); expect(recovered.session).toEqual(current.session); expect(recovered.views).toEqual(first.views);
    await expect(store.handle("windows.workviews.view.save", { ...request, name: "Changed request" })).rejects.toThrow("请求身份");
  });
  it("serializes concurrent updates without accepting a stale revision or a normalized duplicate name", async () => {
    const store = service();
    const results = await Promise.allSettled([store.handle("windows.workviews.view.save", save(0, "Review")), store.handle("windows.workviews.view.save", save(0, "Other"))]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const current = await store.read(); expect(current.views).toHaveLength(1);
    await expect(store.handle("windows.workviews.view.save", save(current.revision, "ＲＥＶＩＥＷ"))).rejects.toThrow("同名");
    expect((await store.read()).revision).toBe(current.revision);
  });
  it("keeps the last committed record after a failed write and permits a safe retry", async () => {
    let fail = false;
    const store = new WindowsWorkviews(root, { platform: "win32", write: async (file, data) => { if (fail && file.endsWith("windows-workviews.json")) throw Error("Injected disk failure"); await atomicWrite(file, data); } });
    const first = await store.handle("windows.workviews.view.save", save()); fail = true; const next = save(first.revision, "Next");
    await expect(store.handle("windows.workviews.view.save", next)).rejects.toThrow("disk failure");
    expect((await store.read()).views).toHaveLength(1); expect((await service().read()).revision).toBe(first.revision);
    fail = false; expect((await store.handle("windows.workviews.view.save", next)).views).toHaveLength(2);
  });
  it("confirms a write whose acknowledgement failed by reading back actual bytes", async () => {
    const store = new WindowsWorkviews(root, { platform: "win32", write: async (file, data) => { await atomicWrite(file, data); throw Error("Acknowledgement lost after rename"); } });
    const request = save(), result = await store.handle("windows.workviews.view.save", request);
    expect(result.views).toHaveLength(1); expect((await service().handle("windows.workviews.view.save", request)).revision).toBe(1);
  });
  it("recovers a verified backup and preserves a corrupted primary before repairing it", async () => {
    const store = service(); await store.handle("windows.workviews.view.save", save()); await store.handle("windows.workviews.view.save", save(1, "Second"));
    await fs.writeFile(store.file, "{damaged");
    const recovered = service(), view = await recovered.read(); expect(view.views).toHaveLength(1); expect(view.issue).toContain("上一版");
    const next = await recovered.handle("windows.workviews.view.save", save(view.revision, "Recovered")); expect(next.views).toHaveLength(2);
    const preserved = (await fs.readdir(root)).find(name => name.startsWith("windows-workviews.json.invalid-"));
    expect(preserved).toBeDefined(); expect(await fs.readFile(path.join(root, preserved!), "utf8")).toBe("{damaged");
  });
  it("does not replace unreadable records or erase remembered state when both files disappear", async () => {
    const store = service(); await fs.writeFile(store.file, "bad primary"); await fs.writeFile(store.previous, "bad backup");
    await expect(store.read()).rejects.toThrow("原记录已保留"); expect(await fs.readFile(store.file, "utf8")).toBe("bad primary");
    await fs.rm(store.file); await fs.rm(store.previous);
    const fresh = service(); await fresh.handle("windows.workviews.view.save", save()); await fs.rm(fresh.file);
    await expect(fresh.reload()).rejects.toThrow("已丢失"); expect((await fresh.read()).views).toHaveLength(1);
  });
  it("branches and bounds real navigation history without modifying a task or goal", async () => {
    const store = service(); let view = await store.read(); const projectId = randomUUID();
    for (let index = 0; index < 82; index++) view = await store.handle("windows.workviews.visit", { requestId: randomUUID(), expectedRevision: view.revision, location: { projectId, itemId: randomUUID(), tab: "brief" } });
    expect(view.history).toHaveLength(80); expect(view.historyIndex).toBe(79);
    view = await store.handle("windows.workviews.history.move", { requestId: randomUUID(), expectedRevision: view.revision, entryId: view.history[4].id });
    view = await store.handle("windows.workviews.visit", { requestId: randomUUID(), expectedRevision: view.revision, location: { projectId, itemId: randomUUID(), tab: "review" } });
    expect(view.history).toHaveLength(6); expect(view.historyIndex).toBe(5);
    view = await store.handle("windows.workviews.history.remove", { requestId: randomUUID(), expectedRevision: view.revision, entryId: view.history[5].id });
    expect(view.historyIndex).toBe(4); expect(view.session.focus).toBeUndefined();
  });
  it("rejects non-Windows use and invalid filter fields before writing", async () => {
    await expect(new WindowsWorkviews(root, { platform: "linux" }).read()).rejects.toThrow("Windows");
    await expect(service().handle("windows.workviews.view.save", { ...save(), filter: { ...defaultWindowsPortfolioFilter(), runAutomatically: true } })).rejects.toThrow();
    expect(await fs.readdir(root)).toEqual([]);
  });
});
