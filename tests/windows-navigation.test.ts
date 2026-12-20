import { expect, it } from "vitest";
import { emptyNavigation, locationKey, moveLocation, visitLocation } from "../src/renderer/windows-navigation";

it("supports genuine back/forward and discards forward history after a new destination", () => {
  let state = emptyNavigation();
  for (const jobId of ["a", "b", "c"]) state = visitLocation(state, { kind: "chat", jobId });
  const existing = new Set(["a", "b", "c", "d"]);
  const previous = moveLocation(state, -1, existing)!;
  expect(previous.location).toEqual({ kind: "chat", jobId: "b" });
  expect(moveLocation(previous.state, 1, existing)!.location).toEqual({ kind: "chat", jobId: "c" });
  state = visitLocation(previous.state, { kind: "chat", jobId: "d" });
  expect(state.entries.map(location => location.kind === "chat" ? location.jobId : "")).toEqual(["a", "b", "d"]);
  expect(moveLocation(state, 1, existing)).toBeUndefined();
});

it("skips removed jobs by ID without opening a different same-title conversation", () => {
  let state = visitLocation(emptyNavigation(), { kind: "workspace" });
  state = visitLocation(state, { kind: "chat", jobId: "deleted" });
  state = visitLocation(state, { kind: "chat", jobId: "current" });
  expect(moveLocation(state, -1, new Set(["replacement", "current"]))!.location).toEqual({ kind: "workspace" });
});

it("deduplicates path case differences and preserves settings/task destinations", () => {
  const start = visitLocation(emptyNavigation(), { kind: "chat", cwd: "C:\\Work\\Demo" });
  expect(visitLocation(start, { kind: "chat", cwd: "c:/work/demo/" })).toBe(start);
  const tasks = visitLocation(start, { kind: "tasks", filter: "attention", project: "C:\\Work\\Demo" });
  const settings = visitLocation(tasks, { kind: "settings", section: "accounts" });
  expect(moveLocation(settings, -1, new Set())!.location).toEqual({ kind: "tasks", filter: "attention", project: "C:\\Work\\Demo" });
  expect(locationKey({ kind: "chat", jobId: "a", cwd: "old" })).toBe(locationKey({ kind: "chat", jobId: "a", cwd: "new" }));
});

it("bounds history and returns no movement for an empty or exhausted stack", () => {
  let state = emptyNavigation();
  expect(moveLocation(state, -1, new Set())).toBeUndefined();
  for (let index = 0; index < 200; index++) state = visitLocation(state, { kind: "chat", jobId: String(index) });
  expect(state.entries).toHaveLength(80);
  expect(state.index).toBe(79);
  expect(moveLocation(state, -1, new Set(["199"]))).toBeUndefined();
});
