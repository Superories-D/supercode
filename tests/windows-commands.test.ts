import { expect, it } from "vitest";
import { commandEntries, commandIndex, searchCommands, type CommandEntry } from "../src/renderer/windows-commands";
import type { Job } from "../src/shared/types";

const entries: CommandEntry[] = [
  { id: "action:task", kind: "action", label: "任务中心", detail: "", keywords: "task center queue", target: "task" },
  { id: "action:setting", kind: "action", label: "Settings", detail: "", keywords: "设置", target: "settings" },
  { id: "project:demo", kind: "project", label: "Demo", detail: "C:\\Projects\\Demo", target: "C:\\Projects\\Demo" },
  { id: "chat:first", kind: "chat", label: "Refactor task center", detail: "D:\\Company", target: "first", updatedAt: 8 },
  { id: "chat:archived", kind: "chat", label: "任务中心 archived", detail: "C:\\Archive", target: "archived", archived: true, updatedAt: 12 },
];
it("supports scoped navigation and keyword search without treating text as a command", () => {
  expect(searchCommands(entries, "> queue").map(entry => entry.id)).toEqual(["action:task"]);
  expect(searchCommands(entries, "@ demo").map(entry => entry.kind)).toEqual(["project"]);
  expect(searchCommands(entries, "# 任务中心").map(entry => entry.id)).toEqual(["chat:archived"]);
  expect(searchCommands(entries, "> rm -rf *")).toEqual([]);
});
it("ranks exact matches and allows short fuzzy labels while keeping all search terms", () => {
  expect(searchCommands(entries, "Settings")[0].id).toBe("action:setting");
  expect(searchCommands(entries, "sttngs")[0].id).toBe("action:setting");
  expect(searchCommands(entries, "refactor company")[0].target).toBe("first");
  expect(searchCommands(entries, "refactor missing")).toEqual([]);
  expect(searchCommands(entries, "ＤＥＭＯ")[0].kind).toBe("project");
});
it("includes archived sessions only in explicit searches and bounds huge catalogs", () => {
  expect(searchCommands(entries, "").some(entry => entry.archived)).toBe(false);
  expect(searchCommands(entries, "#").some(entry => entry.archived)).toBe(true);
  const many = Array.from({ length: 10000 }, (_, index) => ({ ...entries[3], id: String(index), updatedAt: index }));
  expect(searchCommands(many, "task")).toHaveLength(30);
  expect(searchCommands(many, "")).toHaveLength(8);
  expect(searchCommands(many, "task", 3)).toHaveLength(3);
});
it("builds distinct project targets with path normalization and uses immutable job IDs", () => {
  const jobs = [{ id: "a", title: "Same", cwd: "C:\\Demo", updatedAt: 1 }, { id: "b", title: "Same", cwd: "c:/demo/", updatedAt: 2 }, { id: "c", title: "Same", cwd: "D:\\Demo", updatedAt: 3 }] as Job[];
  const catalog = commandEntries(jobs, [{ id: "p", cwd: "C:\\Demo", name: "My Demo", pinned: true }], [], "win32");
  expect(catalog.filter(entry => entry.kind === "project")).toHaveLength(2);
  expect(catalog.filter(entry => entry.kind === "chat").map(entry => entry.target)).toEqual(["a", "b", "c"]);
});
it("wraps keyboard navigation and never produces an invalid empty-list index", () => {
  expect(commandIndex(0, -1, 3)).toBe(2);
  expect(commandIndex(2, 1, 3)).toBe(0);
  expect(commandIndex(50, 1, 2)).toBe(0);
  expect(commandIndex(-1, -1, 0)).toBe(0);
});
