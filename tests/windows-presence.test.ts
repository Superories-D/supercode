import { expect, it, vi } from "vitest";
import { windowsPresence, windowsTaskbarPresentation, WindowsTaskbar } from "../src/main/windows-presence";
import type { Job, Snapshot } from "../src/shared/types";
const source = (jobs: Partial<Job>[], extra: Partial<Snapshot> = {}) => ({ jobs: jobs.map((job, i) => ({ id: String(i), cwd: "C:\\Work", state: "queued", ...job })) as Job[], approvals: [], ...extra });
it("counts running work, queued work and held dispatch without treating waiting as measured progress", () => {
  const state = windowsPresence(source([{ state: "running" }, { state: "waiting" }, { state: "paused" }, { state: "completed" }], { dispatch: { paused: true, projects: [], updatedAt: 1 } }));
  expect(state).toEqual({ active: 1, queued: 1, paused: 2, attention: 0, dispatchPaused: true, kind: "active" });
  expect(windowsTaskbarPresentation(state, true)).toMatchObject({ progress: 2, mode: "indeterminate", overlay: "none" });
});
it("deduplicates attention and rejects orphaned or completed approval notifications", () => {
  const state = windowsPresence(source([{ id: "a", state: "needs_attention" }, { id: "b", state: "completed" }], { approvals: [{ jobId: "a" }, { jobId: "a" }, { jobId: "b" }, { jobId: "missing" }] as Snapshot["approvals"] }));
  expect(state.attention).toBe(1);
  expect(windowsTaskbarPresentation(state, true)).toMatchObject({ progress: -1, mode: "none", overlay: "attention" });
});
it("shows a paused overlay while no active tasks remain, and clears all taskbar state when disabled", () => {
  const state = windowsPresence(source([{ state: "queued", projectCwd: "c:\\WORK\\" }], { dispatch: { paused: false, projects: ["C:\\Work"], updatedAt: 1 } }));
  expect(state.kind).toBe("paused");
  expect(windowsTaskbarPresentation(state, true).overlay).toBe("paused");
  expect(windowsTaskbarPresentation(state, false)).toEqual({ progress: -1, mode: "none", overlay: "none", description: "" });
});
it("avoids redundant native updates but retries an adapter error", () => {
  const apply = vi.fn(), taskbar = new WindowsTaskbar(apply), state = windowsPresence(source([]));
  taskbar.update(state, true); taskbar.update(state, true);
  expect(apply).toHaveBeenCalledTimes(1);
  apply.mockImplementationOnce(() => { throw Error("window gone"); });
  expect(() => taskbar.update({ ...state, active: 1 }, true)).toThrow();
  taskbar.update({ ...state, active: 1 }, true);
  expect(apply).toHaveBeenCalledTimes(3);
});
