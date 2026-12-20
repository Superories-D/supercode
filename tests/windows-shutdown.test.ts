import { expect, it, vi } from "vitest";
import { WindowsShutdown } from "../src/main/windows-shutdown";
it("reports named progress and never bypasses an unfinished stop", async () => {
  let finish!: () => void;
  const later = vi.fn(async () => {}), shutdown = new WindowsShutdown();
  const task = shutdown.run([{ id: "scheduler", run: () => new Promise<void>(resolve => { finish = resolve; }) }, { id: "terminals", run: later }]);
  await Promise.resolve();
  expect(shutdown.view()).toMatchObject({ state: "running", current: "scheduler", completed: [] });
  expect(later).not.toHaveBeenCalled();
  finish(); await task;
  expect(shutdown.view()).toMatchObject({ state: "complete", completed: ["scheduler", "terminals"] });
});
it("returns the same pending shutdown and executes each step once", async () => {
  const close = vi.fn(async () => {}), shutdown = new WindowsShutdown(), steps = [{ id: "scheduler", run: close }];
  const first = shutdown.run(steps), duplicate = shutdown.run(steps);
  expect(first).toBe(duplicate); await first; expect(close).toHaveBeenCalledTimes(1);
});
it("keeps a failed step visible and supports a complete retry after services recover", async () => {
  const before = vi.fn(async () => {}), after = vi.fn(async () => {}), failure = vi.fn(async (): Promise<void> => { throw Error("authorization=Bearer abc123"); });
  const shutdown = new WindowsShutdown(), steps = [{ id: "sessions", run: before }, { id: "scheduler", run: failure }, { id: "terminals", run: after }];
  await expect(shutdown.run(steps)).rejects.toThrow();
  expect(shutdown.view()).toMatchObject({ state: "failed", current: "scheduler", failed: "scheduler", completed: ["sessions"] });
  expect(shutdown.view().issue).not.toContain("abc123"); expect(after).not.toHaveBeenCalled();
  failure.mockImplementationOnce(async () => {});
  await shutdown.run(steps); expect(shutdown.view().state).toBe("complete"); expect(before).toHaveBeenCalledTimes(2);
});
it("does not let a broken progress callback stop teardown and rejects ambiguous step names", async () => {
  const shutdown = new WindowsShutdown(() => { throw Error("UI destroyed"); }), run = vi.fn(async () => {});
  await shutdown.run([{ id: "scheduler", run }]); expect(run).toHaveBeenCalledTimes(1);
  await expect(shutdown.run([{ id: "same", run }, { id: "same", run }])).rejects.toThrow("unique");
});
