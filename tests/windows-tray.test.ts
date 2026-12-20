import { expect, it, vi } from "vitest";
import { WindowsTrayActions, windowsTrayItems } from "../src/main/windows-tray";
import type { Snapshot } from "../src/shared/types";
const snapshot = { jobs: [{ id: "attention", state: "needs_attention" }], approvals: [], dispatch: { paused: false, projects: [], updatedAt: 1 } } as unknown as Snapshot;
it("shows privacy-safe counts and never includes task titles in the tray", () => {
  const items = windowsTrayItems({ ...snapshot, jobs: [{ ...snapshot.jobs[0], title: "secret project" }] }, false, false, value => value);
  expect(JSON.stringify(items)).not.toContain("secret project");
  expect(items.find(item => item.action === "pause-dispatch")?.enabled).toBe(true);
  expect(windowsTrayItems(snapshot, true, false, value => value).find(item => item.action === "pause-dispatch")?.enabled).toBe(false);
});
it("deduplicates repeated dispatch clicks and uses the durable scheduler gate", async () => {
  let release!: () => void;
  const dispatch = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
  const actions = new WindowsTrayActions({ snapshot: () => snapshot, closing: () => false, dispatch, open: vi.fn() });
  const first = actions.execute("pause-dispatch"), second = actions.execute("pause-dispatch");
  await Promise.resolve();
  expect(actions.busy).toBe(true); expect(dispatch).toHaveBeenCalledTimes(1); expect(dispatch).toHaveBeenCalledWith(true);
  release(); await Promise.all([first, second]); expect(actions.busy).toBe(false);
});
it("rechecks shutdown before the deferred dispatch and recovers after an error", async () => {
  let closing = false;
  const dispatch = vi.fn(async () => {}), actions = new WindowsTrayActions({ snapshot: () => snapshot, closing: () => closing, dispatch, open: vi.fn() });
  const pending = actions.execute("pause-dispatch"); closing = true;
  await expect(pending).rejects.toThrow("安全退出"); expect(dispatch).not.toHaveBeenCalled(); expect(actions.busy).toBe(false);
  closing = false; await actions.execute("resume-dispatch"); expect(dispatch).toHaveBeenCalledWith(false);
});
it("selects a current approval and falls back to opening the app when stale tasks disappear", async () => {
  let current = { ...snapshot, jobs: [{ id: "question", state: "running" }], approvals: [{ jobId: "question" }] } as unknown as Snapshot;
  const open = vi.fn(), actions = new WindowsTrayActions({ snapshot: () => current, closing: () => false, dispatch: async () => {}, open });
  await actions.execute("attention"); expect(open).toHaveBeenLastCalledWith("question");
  current = { ...snapshot, jobs: [], approvals: [] };
  await actions.execute("attention"); expect(open).toHaveBeenLastCalledWith(undefined);
});
