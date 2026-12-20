import { expect, it } from "vitest";
import { annotationSignature, parseTaskNoteDraft, taskLabels } from "../src/renderer/windows-task-notes";
import { WindowsWorkspaceStore } from "../src/renderer/windows-workspace-store";

const memory = () => { const data = new Map<string, string>(); return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } }; };
it("normalizes comma-separated tags without truncating invalid input", () => {
  expect(taskLabels("Review, review，发布\n客户演示")).toEqual(["review", "发布", "客户演示"]);
  expect(() => taskLabels("a".repeat(33))).toThrow(/32/);
  expect(() => taskLabels(Array.from({ length: 9 }, (_, index) => String(index)))).toThrow(/8/);
  expect(() => taskLabels(["a\u0000b"])).toThrow(/控制/);
});
it("persists labels/notes atomically and leaves unrelated workspaces unchanged", () => {
  const storage = memory(), first = new WindowsWorkspaceStore(storage, () => "set-one", () => 123);
  first.saveSet("Set", ["task"]);
  const annotation = first.saveAnnotation("task", { notes: "  Keep exact whitespace\n", labels: ["Review"] }, "");
  const second = new WindowsWorkspaceStore(storage);
  expect(second.getSnapshot().value.annotations.task).toEqual(annotation);
  expect(second.getSnapshot().value.sets).toHaveLength(1);
  second.saveAnnotation("task", { notes: "", labels: [] }, annotationSignature(annotation));
  expect(second.getSnapshot().value.annotations.task).toBeUndefined();
});
it("refuses stale note writes and keeps the newer saved content intact", () => {
  const storage = memory(), first = new WindowsWorkspaceStore(storage, undefined, () => 123), second = new WindowsWorkspaceStore(storage, undefined, () => 123);
  first.saveAnnotation("task", { notes: "Newer", labels: [] }, "");
  expect(() => second.saveAnnotation("task", { notes: "Old draft", labels: [] }, "")).toThrow(/草稿已保留/);
  expect(new WindowsWorkspaceStore(storage).getSnapshot().value.annotations.task.notes).toBe("Newer");
});
it("checks note limits and prototype keys at the durable boundary", () => {
  const store = new WindowsWorkspaceStore(memory());
  expect(() => store.saveAnnotation("task", { notes: "x".repeat(8001), labels: [] }, "")).toThrow(/8000/);
  expect(() => store.saveAnnotation("__proto__", { notes: "x", labels: [] }, "")).toThrow(/有效会话/);
});
it("recovers only bounded drafts for the exact original task", () => {
  const draft = { version: 1, id: "original", notes: "unfinished", labels: "Review", base: "" };
  expect(parseTaskNoteDraft(JSON.stringify(draft), "original")).toEqual(draft);
  expect(parseTaskNoteDraft(JSON.stringify(draft), "different")).toBeUndefined();
  expect(parseTaskNoteDraft(JSON.stringify({ ...draft, notes: "x".repeat(8001) }), "original")).toBeUndefined();
  expect(parseTaskNoteDraft("broken", "original")).toBeUndefined();
});
