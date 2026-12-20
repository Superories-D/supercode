import { expect, it } from "vitest";
import { extendTaskSelection, taskPage } from "../src/renderer/windows-task-list";

it("bounds rendered tasks while retaining the exact matching total", () => {
  const tasks = Array.from({ length: 10000 }, (_, index) => `task-${index}`);
  const page = taskPage(tasks, 199, 50);
  expect(page).toMatchObject({ index: 199, pages: 200, total: 10000, from: 9951, to: 10000 });
  expect(page.items).toHaveLength(50); expect(page.items[0]).toBe("task-9950");
  expect(tasks[0]).toBe("task-0");
});

it("clamps removed last pages, empty results and corrupted paging values", () => {
  expect(taskPage([1, 2], 100, 25)).toMatchObject({ index: 0, pages: 1, from: 1, to: 2 });
  expect(taskPage([], 100)).toMatchObject({ index: 0, from: 0, to: 0 });
  expect(taskPage([1], NaN, 100000)).toMatchObject({ index: 0, size: 50 });
  expect(taskPage([1], -3.5)).toMatchObject({ index: 0 });
});

it("keeps selected tasks across pages and refuses overflowing additions without eviction", () => {
  const selected = Array.from({ length: 80 }, (_, index) => `task-${index}`);
  expect(extendTaskSelection(selected, ["task-79", "new"])).toEqual({ ids: [...selected, "new"], exceeded: false });
  const result = extendTaskSelection(selected, Array.from({ length: 30 }, (_, index) => `new-${index}`));
  expect(result.exceeded).toBe(true); expect(result.ids).toBe(selected);
});
