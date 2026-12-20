import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { Desktop, type ScheduledTask } from "../src/core/desktop";
import { WindowsPreferences } from "../src/main/windows-preferences";

let root: string;
let desktop: Desktop;
let preferences: WindowsPreferences;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-win-preferences-"));
  desktop = new Desktop(root);
  preferences = new WindowsPreferences(desktop, "win32");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

describe("Windows desktop preference transactions", () => {
  it("migrates preferences into an isolated file without changing projects or schedules", async () => {
    desktop.data.preferences = { theme: "light", notifications: false, language: "ja", textSize: 17 };
    desktop.data.projects = [{ id: "project", name: "kept", cwd: "C:\\Projects\\keep", pinned: true }];
    desktop.data.schedules = [{ id: "schedule", nextRun: 123456, pendingRun: { id: "pending", requestedAt: 123 } } as ScheduledTask];
    await desktop.save();
    const original = await fs.readFile(path.join(root, "desktop.json"), "utf8");
    expect(await preferences.load()).toMatchObject({ source: "legacy", revision: 0, recovered: false });
    const stored = JSON.parse(await fs.readFile(preferences.file, "utf8"));
    expect(stored).toEqual({ version: 1, revision: 0, preferences: desktop.data.preferences });
    expect(await fs.readFile(path.join(root, "desktop.json"), "utf8")).toBe(original);
    expect(stored).not.toHaveProperty("projects");
    expect(stored).not.toHaveProperty("schedules");
  });

  it("validates patch keys, bounds and font values before mutating disk or memory", async () => {
    await preferences.load();
    const original = await fs.readFile(preferences.file, "utf8");
    for (const patch of [
      { cliPath: "different.exe" }, { theme: "pink" }, { textSize: Infinity },
      { codeSize: 9 }, { accent: "red" }, { uiFont: "C:\\private\\font.ttf" },
      { uiFont: 'sans-serif; color:red' }, { notifications: "yes" },
      JSON.parse('{"__proto__":{"notifications":false}}'),
    ]) await expect(preferences.change(patch)).rejects.toThrow();
    expect(desktop.data.preferences).toEqual({ theme: "dark", notifications: true, language: "auto" });
    expect(await fs.readFile(preferences.file, "utf8")).toBe(original);
  });

  it("publishes only successful writes and can retry after a primary-file write failure", async () => {
    await preferences.load();
    const rename = fs.rename.bind(fs);
    const spy = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to) === preferences.file) throw Object.assign(new Error("disk unavailable"), { code: "EIO" });
      return rename(from, to);
    });
    await expect(preferences.change({ theme: "light" })).rejects.toThrow("disk unavailable");
    expect(desktop.data.preferences.theme).toBe("dark");
    expect(preferences.status().revision).toBe(0);
    expect(JSON.parse(await fs.readFile(preferences.file, "utf8")).preferences.theme).toBe("dark");
    spy.mockRestore();
    await preferences.change({ codeSize: 18 });
    expect(desktop.data.preferences).toMatchObject({ theme: "dark", codeSize: 18 });
    expect(preferences.status().revision).toBe(1);
  });

  it("serializes preference patches and schedule writes without losing another transaction", async () => {
    await preferences.load();
    const rename = fs.rename.bind(fs);
    let entered!: () => void, release!: () => void;
    const waiting = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let blocked = false;
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (!blocked && String(to) === preferences.file) { blocked = true; entered(); await gate; }
      return rename(from, to);
    });
    const first = preferences.change({ theme: "light" });
    await waiting;
    const second = preferences.change({ textSize: 19 });
    const schedule = desktop.changeSchedules((items) => [...items, { id: "new", nextRun: 9876 } as ScheduledTask]);
    expect(desktop.data.preferences.theme).toBe("dark");
    release();
    await Promise.all([first, second, schedule]);
    await desktop.save();
    expect(desktop.data.preferences).toMatchObject({ theme: "light", textSize: 19 });
    expect(desktop.data.schedules).toEqual([{ id: "new", nextRun: 9876 }]);
    expect(JSON.parse(await fs.readFile(path.join(root, "desktop.json"), "utf8"))).toMatchObject({
      preferences: { theme: "light", textSize: 19 }, schedules: [{ id: "new", nextRun: 9876 }],
    });
    expect(JSON.parse(await fs.readFile(preferences.previous, "utf8"))).toMatchObject({ revision: 1, preferences: { theme: "light" } });
  });

  it("reopens durable preferences instead of an older desktop.json copy", async () => {
    await desktop.save();
    await preferences.load();
    await preferences.change({ theme: "system", privateNotifications: true });
    const reopened = new Desktop(root);
    await reopened.load();
    expect(reopened.data.preferences.theme).toBe("dark");
    await new WindowsPreferences(reopened, "win32").load();
    expect(reopened.data.preferences).toMatchObject({ theme: "system", privateNotifications: true });
  });

  it("does not create or change files on non-Windows platforms", async () => {
    const service = new WindowsPreferences(desktop, "linux");
    await expect(service.load()).rejects.toThrow("Windows");
    await expect(service.change({ theme: "light" })).rejects.toThrow("Windows");
    expect(() => service.exportAppearance()).toThrow("Windows");
    expect(await fs.readdir(root)).toEqual([]);
  });

  it("lets shutdown await active preference writes without a rejected edit poisoning later drains", async () => {
    await preferences.load();
    const rename = fs.rename.bind(fs);
    let entered!: () => void, release!: () => void;
    const waiting = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const spy = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (String(to) === preferences.file) { entered(); await gate; }
      return rename(from, to);
    });
    const update = preferences.change({ theme: "light" });
    await waiting;
    const drained = vi.fn();
    const drain = preferences.drain().then(drained);
    await Promise.resolve();
    expect(drained).not.toHaveBeenCalled();
    release(); await update; await drain;
    expect(drained).toHaveBeenCalledOnce();
    spy.mockImplementation(async () => { throw new Error("final write failed"); });
    await expect(preferences.change({ textSize: 17 })).rejects.toThrow("final write failed");
    await expect(preferences.drain()).resolves.toBeUndefined();
    expect(desktop.data.preferences.textSize).toBeUndefined();
    spy.mockRestore();
    await preferences.change({ textSize: 18 });
    await preferences.drain();
    expect(desktop.data.preferences.textSize).toBe(18);
  });
});

describe("Windows preference recovery", () => {
  it("preserves corrupt bytes and recovers only previous-good preferences, never an old schedule", async () => {
    await preferences.load();
    await preferences.change({ theme: "light" });
    await preferences.change({ textSize: 20 });
    await fs.writeFile(preferences.file, '{"version":1,"partial":');
    desktop.data.schedules = [{ id: "current", nextRun: 5678, pendingRun: { id: "already-admitted", requestedAt: 77 } } as ScheduledTask];
    const currentSchedule = structuredClone(desktop.data.schedules);
    const recovered = new WindowsPreferences(desktop, "win32");
    expect(await recovered.load()).toMatchObject({ source: "previous", recovered: true, preserved: 1, revision: 1 });
    expect(desktop.data.preferences).toMatchObject({ theme: "light" });
    expect(desktop.data.preferences.textSize).toBeUndefined();
    expect(desktop.data.schedules).toEqual(currentSchedule);
    const retained = (await fs.readdir(root)).find((name) => name.startsWith("windows-desktop-preferences.json.invalid-"));
    expect(await fs.readFile(path.join(root, retained!), "utf8")).toBe('{"version":1,"partial":');
    expect(JSON.parse(await fs.readFile(recovered.file, "utf8"))).toMatchObject({ revision: 1, preferences: { theme: "light" } });
  });

  it("recovers from a missing primary file when a verified previous generation exists", async () => {
    await preferences.load();
    await preferences.change({ theme: "light" });
    await preferences.change({ language: "en" });
    await fs.unlink(preferences.file);
    const recovered = new WindowsPreferences(new Desktop(root), "win32");
    expect(await recovered.load()).toMatchObject({ source: "previous", revision: 1, recovered: true, preserved: 0 });
    expect(JSON.parse(await fs.readFile(recovered.file, "utf8")).preferences.theme).toBe("light");
  });

  it("keeps both invalid generations and uses valid legacy preferences", async () => {
    await fs.writeFile(preferences.file, "bad primary");
    await fs.writeFile(preferences.previous, "bad backup");
    desktop.data.preferences = { theme: "system", notifications: false };
    expect(await preferences.load()).toMatchObject({ source: "legacy", recovered: true, preserved: 2 });
    const files = (await fs.readdir(root)).filter((name) => name.includes(".invalid-"));
    expect(files).toHaveLength(2);
    expect((await Promise.all(files.map((name) => fs.readFile(path.join(root, name), "utf8")))).sort()).toEqual(["bad backup", "bad primary"]);
    expect(desktop.data.preferences).toEqual({ theme: "system", notifications: false });
  });

  it("refuses recovery when the original cannot be preserved", async () => {
    await fs.writeFile(preferences.file, "corrupt source");
    vi.spyOn(fs, "copyFile").mockRejectedValue(new Error("read-only disk"));
    await expect(preferences.load()).rejects.toThrow("read-only disk");
    expect(await fs.readFile(preferences.file, "utf8")).toBe("corrupt source");
    expect(await fs.readdir(root)).toEqual([path.basename(preferences.file)]);
  });

  it("shares an in-flight recovery and does not overwrite a concurrent preference change", async () => {
    await fs.writeFile(preferences.file, "invalid once");
    await Promise.all([preferences.load(), preferences.load(), preferences.change({ theme: "light" })]);
    expect((await fs.readdir(root)).filter((name) => name.includes(".invalid-"))).toHaveLength(1);
    expect(desktop.data.preferences.theme).toBe("light");
    expect(JSON.parse(await fs.readFile(preferences.file, "utf8"))).toMatchObject({ revision: 1, preferences: { theme: "light" } });
  });

  it("retains an invalid legacy desktop file before using safe preference defaults", async () => {
    const content = JSON.stringify({ projects: [{ id: "keep" }], schedules: [{ id: "keep" }], preferences: { theme: "not-a-theme" } });
    await fs.writeFile(path.join(root, "desktop.json"), content);
    await desktop.load();
    expect(await preferences.load()).toMatchObject({ source: "defaults", recovered: true, preserved: 1 });
    expect(desktop.data.preferences).toEqual({ theme: "dark", notifications: true, language: "auto" });
    expect(desktop.data.projects).toEqual([{ id: "keep" }]);
    expect(desktop.data.schedules).toEqual([{ id: "keep" }]);
    expect(await fs.readFile(path.join(root, "desktop.json"), "utf8")).toBe(content);
  });

  it("preserves oversized configuration files without parsing them", async () => {
    const oversized = "x".repeat(70 * 1024);
    await fs.writeFile(preferences.file, oversized);
    expect(await preferences.load()).toMatchObject({ recovered: true, preserved: 1 });
    const retained = (await fs.readdir(root)).find((name) => name.includes(".invalid-"));
    expect((await fs.readFile(path.join(root, retained!), "utf8")).length).toBe(oversized.length);
  });
});
