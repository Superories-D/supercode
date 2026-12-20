import { expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fitWindow, WindowPlacement } from "../src/main/window-placement";
it("chooses the monitor with the largest overlap instead of the first one-pixel intersection", () => {
  const result = fitWindow({ x: 1919, y: 20, width: 1000, height: 700 }, [{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 1920, y: 0, width: 1280, height: 1024 }]);
  expect(result).toMatchObject({ x: 1920, y: 20, width: 1000, height: 700 });
});
it("repairs an unplugged monitor and respects small work areas despite desktop minimum sizes", () => {
  const result = fitWindow({ x: -1500, y: -900, width: 1600, height: 1000, maximized: true }, [{ x: 0, y: 0, width: 640, height: 480 }], { width: 900, height: 620 });
  expect(result).toEqual({ x: 0, y: 0, width: 640, height: 480, maximized: true });
});
it("rejects corrupt saved coordinates and invalid display metadata without propagating NaN", () => {
  expect(fitWindow({ x: Number.NaN, y: 0, width: 1000, height: 600 }, [{ x: 0, y: 0, width: 0, height: 0 }, { x: Number.NaN, y: 0, width: 1000, height: 600 }])).toEqual({ x: 0, y: 0, width: 1280, height: 860, maximized: false });
});
it("clamps a resized work area, preserves negative-monitor intent and rounds DPI fractions", () => {
  const result = fitWindow({ x: -1000.2, y: 0.4, width: 950.4, height: 900 }, [{ x: -1280, y: 0, width: 1280, height: 720 }, { x: 0, y: 0, width: 1920, height: 1080 }]);
  expect(result).toEqual({ x: -1000, y: 0, width: 950, height: 720, maximized: false });
});
it("waits for position writes without replaying a previously reported save failure forever", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-window-placement-"));
  try {
    await fs.mkdir(path.join(root, "window-placement.json"));
    const placement = new WindowPlacement(root);
    await expect(placement.save({ x: 0, y: 0, width: 900, height: 620 }, false)).rejects.toThrow();
    await expect(placement.drain()).resolves.toBeUndefined();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
