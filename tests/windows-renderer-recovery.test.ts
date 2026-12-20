import { expect, it, vi } from "vitest";
import { WindowsRendererRecovery } from "../src/main/windows-renderer-recovery";
it("reloads only the renderer and bounds a crash loop, including manual attempts", async () => {
  let now = 1000;
  const reload = vi.fn(async () => {}), recovery = new WindowsRendererRecovery({ reload, closing: () => false, now: () => now });
  for (let i = 0; i < 3; i++) expect((await recovery.recover("crashed")).state).toBe("healthy");
  expect(await recovery.recover("manual")).toMatchObject({ state: "attention", lastReason: "reload-limit", reloads: 3 });
  expect(reload).toHaveBeenCalledTimes(3);
  now += 120_001;
  expect((await recovery.recover("manual")).state).toBe("healthy");
  expect(reload).toHaveBeenCalledTimes(4);
});
it("deduplicates simultaneous crash and manual recovery requests", async () => {
  let finish!: () => void;
  const reload = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  const recovery = new WindowsRendererRecovery({ reload, closing: () => false });
  const first = recovery.recover("crashed"), second = recovery.recover("manual");
  expect(first).toBe(second); await Promise.resolve(); expect(reload).toHaveBeenCalledTimes(1);
  finish(); expect((await first).state).toBe("healthy");
});
it("marks an unresponsive renderer without reloading or restarting work automatically", () => {
  const reload = vi.fn(async () => {}), recovery = new WindowsRendererRecovery({ reload, closing: () => false });
  expect(recovery.unresponsive()).toMatchObject({ state: "attention", lastReason: "unresponsive" });
  expect(reload).not.toHaveBeenCalled();
  recovery.responsive(); expect(recovery.view().state).toBe("healthy");
});
it("keeps a failed reload reviewable and does not resurrect a closing app", async () => {
  let closing = false;
  const reload = vi.fn(async () => { throw Error("private path not exposed"); });
  const recovery = new WindowsRendererRecovery({ reload, closing: () => closing });
  expect(await recovery.recover("crashed")).toMatchObject({ state: "attention", lastReason: "reload-failed" });
  expect(JSON.stringify(recovery.view())).not.toContain("private path");
  closing = true; await recovery.recover("crashed"); expect(reload).toHaveBeenCalledTimes(1);
});
it("continues recovery when the native status callback itself fails", async () => {
  const reload = vi.fn(async () => {});
  const recovery = new WindowsRendererRecovery({ reload, closing: () => false, changed: () => { throw Error("tray unavailable"); } });
  expect((await recovery.recover("crashed")).state).toBe("healthy");
  expect(reload).toHaveBeenCalledTimes(1);
});
