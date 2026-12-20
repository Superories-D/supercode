import { expect, it } from "vitest";
import { defaultTaskView } from "../src/renderer/windows-task-query";
import { WindowsWorkspaceStore, WORKSPACE_BACKUP_KEY, WORKSPACE_STORAGE_KEY, parseWorkspacePreferences, readWorkspacePreferences, sameTaskView, type WorkspaceStorage } from "../src/renderer/windows-workspace-store";

const memory = () => {
  const values = new Map<string, string>();
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
};
const store = (storage: WorkspaceStorage) => { let sequence = 0; return new WindowsWorkspaceStore(storage, () => `id-${++sequence}`, () => 123); };

it("persists validated views and restores them through a new store", () => {
  const storage = memory(), current = store(storage);
  const saved = current.saveView("Review", { ...defaultTaskView(), query: "state:running,paused", pinned: true });
  expect(store(storage).getSnapshot().value.views[0]).toEqual(saved);
  expect(storage.getItem(WORKSPACE_BACKUP_KEY)).not.toBeNull();
});

it("falls back to a verified previous generation without overwriting corrupt bytes", () => {
  const storage = memory(), current = store(storage);
  current.saveView("First", defaultTaskView()); current.saveView("Second", defaultTaskView());
  storage.setItem(WORKSPACE_STORAGE_KEY, "broken json");
  const result = readWorkspacePreferences(storage);
  expect(result.warning).toBe("recovered"); expect(result.value.views.map(view => view.name)).toEqual(["First"]);
  expect(storage.getItem(WORKSPACE_STORAGE_KEY)).toBe("broken json");
  const recovered = new WindowsWorkspaceStore(storage, () => "id-third", () => 124); recovered.saveView("Third", defaultTaskView());
  expect(recovered.getSnapshot().warning).toBeUndefined();
  expect(parseWorkspacePreferences(storage.getItem(WORKSPACE_STORAGE_KEY))?.views.map(view => view.name)).toEqual(["First", "Third"]);
});

it("fails closed when both generations are invalid and preserves all bytes", () => {
  const storage = memory(); storage.setItem(WORKSPACE_STORAGE_KEY, '{"version":99}'); storage.setItem(WORKSPACE_BACKUP_KEY, "bad");
  const current = store(storage);
  expect(current.getSnapshot().warning).toBe("corrupt");
  expect(() => current.saveView("New", defaultTaskView())).toThrow(/原数据/);
  expect(storage.getItem(WORKSPACE_STORAGE_KEY)).toBe('{"version":99}');
});

it("does not publish failed writes and lets the same draft retry", () => {
  const storage = memory(); let fail = true;
  const current = store({ getItem: storage.getItem, setItem: (key, value) => { if (fail && key === WORKSPACE_STORAGE_KEY) throw new Error("quota"); storage.setItem(key, value); } });
  expect(() => current.saveView("Draft", defaultTaskView())).toThrow(/尚未保存/);
  expect(current.getSnapshot().value.views).toEqual([]);
  fail = false; current.saveView("Draft", defaultTaskView());
  expect(current.getSnapshot().value.views).toHaveLength(1);
});

it("merges independent writers but rejects stale edits and duplicate names", () => {
  const storage = memory(), first = store(storage), second = new WindowsWorkspaceStore(storage, () => "second", () => 123);
  const one = first.saveView("One", defaultTaskView()); second.saveView("Two", defaultTaskView());
  expect(first.saveView("One changed", defaultTaskView(), { id: one.id, revision: one.revision }).revision).toBe(2);
  expect(first.getSnapshot().value.views).toHaveLength(2);
  expect(() => second.removeView(one.id, one.revision)).toThrow(/已被修改/);
  expect(() => second.saveView("ＴＷＯ", defaultTaskView())).toThrow(/同名/);
});

it("rejects invalid queries, oversized collections and unsafe metadata keys", () => {
  const storage = memory(), current = store(storage);
  expect(() => current.saveView("Invalid", { ...defaultTaskView(), query: "state:typo" })).toThrow(/修正/);
  for (let index = 0; index < 25; index++) current.saveView(`View ${index}`, defaultTaskView());
  expect(() => current.saveView("Overflow", defaultTaskView())).toThrow(/25/);
  expect(parseWorkspacePreferences('{"version":1,"revision":1,"views":[],"sets":[],"annotations":{"__proto__":{"labels":[],"notes":"bad","updatedAt":1}}}')).toBeUndefined();
});

it("saves named working sets with stable deduplicated members and independent revision checks", () => {
  const storage = memory(), current = store(storage);
  const item = current.saveSet("Release", ["a", "b", "a"]);
  expect(item.jobIds).toEqual(["a", "b"]);
  expect(store(storage).getSnapshot().value.sets[0]).toEqual(item);
  const updated = current.saveSet("Release 2", ["b", "c"], item);
  expect(() => current.removeSet(item.id, item.revision)).toThrow(/已被修改/);
  current.removeSet(updated.id, updated.revision);
  expect(current.getSnapshot().value.sets).toEqual([]);
});

it("bounds working sets and refuses empty, unsafe or oversized selections", () => {
  const current = store(memory());
  for (const ids of [[], ["__proto__"], Array.from({ length: 51 }, (_, index) => `task-${index}`)]) expect(() => current.saveSet("Invalid", ids)).toThrow(/1–50/);
  for (let index = 0; index < 20; index++) current.saveSet(`Set ${index}`, ["task"]);
  expect(() => current.saveSet("Extra", ["task"])).toThrow(/20/);
});

it("matches restored views by meaning rather than JSON property or state order", () => {
  const first = { ...defaultTaskView(), states: ["running", "paused"] as const };
  const second = Object.fromEntries(Object.entries({ ...defaultTaskView(), states: ["paused", "running"] }).reverse());
  expect(sameTaskView({ ...first, states: [...first.states] }, second as unknown as ReturnType<typeof defaultTaskView>)).toBe(true);
  expect(sameTaskView(defaultTaskView(), { ...defaultTaskView(), query: "new filter" })).toBe(false);
});
