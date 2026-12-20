import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { Desktop, type ScheduledTask } from "../src/core/desktop";
import { WindowsPreferences, readWindowsAppearanceFile } from "../src/main/windows-preferences";
import { createWindowsAppearanceProfile } from "../src/shared/windows-preferences";

let root: string;
let desktop: Desktop;
let preferences: WindowsPreferences;
const profile = (appearance: Record<string, unknown>) => ({ kind: "codex-relay-windows-appearance", version: 1, appearance });

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-win-appearance-"));
  desktop = new Desktop(root);
  preferences = new WindowsPreferences(desktop, "win32");
  await preferences.load();
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe("portable Windows appearance profiles", () => {
  it("exports a versioned appearance allowlist and excludes behavior, language and application data", async () => {
    await preferences.change({ theme: "light", textSize: 16, codeSize: 14, accent: "#123abc", uiFont: '"Segoe UI", sans-serif',
      reduceMotion: false, notifications: false, privateNotifications: true, startMinimized: true, closeToTray: false, preventSleep: false,
      enterSends: false, followUp: "steer", language: "ja" });
    desktop.data.projects = [{ id: "secret", cwd: "C:\\private\\workspace", name: "Confidential", pinned: true }];
    desktop.data.schedules = [{ id: "private-schedule", prompt: "private instruction" } as ScheduledTask];
    const exported = preferences.exportAppearance();
    expect(exported).toEqual(profile({ theme: "light", textSize: 16, codeSize: 14, accent: "#123abc", uiFont: '"Segoe UI", sans-serif', reduceMotion: false }));
    expect(createWindowsAppearanceProfile(desktop.data.preferences)).toEqual(exported);
    expect(JSON.stringify(exported)).not.toMatch(/private|notifications|instructions|language|steer|secret|schedule|cwd/);
  });

  it("previews exact differences without mutating preferences", async () => {
    const before = await fs.readFile(preferences.file, "utf8");
    const preview = preferences.previewAppearance(profile({ theme: "dark", codeSize: 16, reduceMotion: true }));
    expect(preview.changes).toEqual([
      { key: "codeSize", before: null, after: 16 },
      { key: "reduceMotion", before: null, after: true },
    ]);
    expect(await fs.readFile(preferences.file, "utf8")).toBe(before);
    expect(desktop.data.preferences.codeSize).toBeUndefined();
  });

  it("applies only reviewed appearance differences while retaining behavior, projects and schedules", async () => {
    await preferences.change({ notifications: false, privateNotifications: true, enterSends: false, language: "en", codeSize: 13 });
    desktop.data.schedules = [{ id: "keep", nextRun: 9876 } as ScheduledTask];
    const preview = preferences.previewAppearance(profile({ theme: "system", reduceMotion: true }));
    await preferences.importAppearance({ profile: preview.profile, revision: preview.revision, fingerprint: preview.fingerprint });
    expect(desktop.data.preferences).toMatchObject({ theme: "system", reduceMotion: true, notifications: false, privateNotifications: true,
      enterSends: false, language: "en", codeSize: 13 });
    expect(desktop.data.schedules).toEqual([{ id: "keep", nextRun: 9876 }]);
    const reopened = new Desktop(root);
    await new WindowsPreferences(reopened, "win32").load();
    expect(reopened.data.preferences).toEqual(desktop.data.preferences);
  });

  it("requires a fresh preview when another preference changes", async () => {
    const preview = preferences.previewAppearance(profile({ theme: "light" }));
    await preferences.change({ notifications: false });
    await expect(preferences.importAppearance(preview)).rejects.toThrow();
    await expect(preferences.importAppearance({ profile: preview.profile, revision: preview.revision, fingerprint: preview.fingerprint })).rejects.toThrow("重新预览");
    expect(desktop.data.preferences).toMatchObject({ theme: "dark", notifications: false });
  });

  it("rejects a profile altered after preview even if the revision still matches", async () => {
    const preview = preferences.previewAppearance(profile({ theme: "light" }));
    await expect(preferences.importAppearance({ ...preview, changes: undefined })).rejects.toThrow();
    await expect(preferences.importAppearance({ profile: profile({ theme: "system" }), revision: preview.revision, fingerprint: preview.fingerprint })).rejects.toThrow("重新预览");
    expect(desktop.data.preferences.theme).toBe("dark");
  });

  it("rejects unknown envelope versions and any attempted non-appearance data", () => {
    for (const bad of [
      { ...profile({ theme: "light" }), version: 2 },
      { ...profile({ theme: "light" }), projects: [] },
      profile({}), profile({ notifications: true }), profile({ language: "en" }),
      profile({ uiFont: "C:\\Users\\secret\\font.ttf" }), profile({ codeFont: "url(font.ttf)" }),
      profile({ theme: "light", accounts: [] }), profile({ textSize: 23 }),
      JSON.parse('{"kind":"codex-relay-windows-appearance","version":1,"appearance":{"theme":"light","__proto__":{"polluted":true}}}'),
    ]) expect(() => preferences.previewAppearance(bad)).toThrow("格式不受支持");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("accepts a UTF-8 BOM and bounds JSON input", () => {
    expect(preferences.previewAppearance("\uFEFF" + JSON.stringify(profile({ theme: "light" })))).toMatchObject({ profile: profile({ theme: "light" }) });
    expect(() => preferences.previewAppearance("{" + " ".repeat(17000))).toThrow("16 KiB");
    expect(() => preferences.previewAppearance("{broken}")).toThrow("JSON");
  });

  it("does not write or increment the revision for an unchanged profile", async () => {
    const before = await fs.readFile(preferences.file, "utf8");
    const preview = preferences.previewAppearance(profile({ theme: "dark" }));
    expect(preview.changes).toEqual([]);
    await preferences.importAppearance({ profile: preview.profile, revision: preview.revision, fingerprint: preview.fingerprint });
    expect(await fs.readFile(preferences.file, "utf8")).toBe(before);
    expect(preferences.status().revision).toBe(0);
  });

  it("serializes competing imports so only the first reviewed revision commits", async () => {
    const first = preferences.previewAppearance(profile({ theme: "light" }));
    const second = preferences.previewAppearance(profile({ theme: "system" }));
    const request = ({ profile, revision, fingerprint }: typeof first) => ({ profile, revision, fingerprint });
    const results = await Promise.allSettled([preferences.importAppearance(request(first)), preferences.importAppearance(request(second))]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(desktop.data.preferences.theme).toBe("light");
  });
});

describe("appearance file reads", () => {
  it("reads a selected UTF-8 JSON file for explicit preview", async () => {
    const file = path.join(root, "主题.json");
    const content = JSON.stringify(profile({ uiFont: '"微软雅黑", sans-serif', theme: "light" }));
    await fs.writeFile(file, "\uFEFF" + content);
    expect(preferences.previewAppearance(await readWindowsAppearanceFile(file)).profile).toEqual(JSON.parse(content));
  });

  it("rejects directories, oversized files and invalid UTF-8", async () => {
    await expect(readWindowsAppearanceFile(root)).rejects.toThrow();
    const big = path.join(root, "big.json");
    await fs.writeFile(big, " ".repeat(16385));
    await expect(readWindowsAppearanceFile(big)).rejects.toThrow("16 KiB");
    const bad = path.join(root, "bad.json");
    await fs.writeFile(bad, Buffer.from([0xff, 0xfe, 0x61]));
    await expect(readWindowsAppearanceFile(bad)).rejects.toThrow("UTF-8");
  });
});
