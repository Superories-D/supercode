import { afterEach, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { WindowsSystemSettings, defaultWindowsSystemPreferences, windowsNotificationPolicy } from "../src/main/windows-system-settings";
import { atomicWrite } from "../src/core/store";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))); });
async function root() { const dir = await fs.mkdtemp(path.join(os.tmpdir(), "relay-windows-settings-")); roots.push(dir); return dir; }
it("serializes competing edits and rejects a stale revision without losing the accepted edit", async () => {
  const dir = await root(), service = new WindowsSystemSettings(dir);
  await service.load();
  const outcomes = await Promise.allSettled([
    service.save({ revision: 0, patch: { taskbarProgress: false } }),
    service.save({ revision: 0, patch: { notifications: { completed: false } } }),
  ]);
  expect(outcomes.map(item => item.status)).toEqual(["fulfilled", "rejected"]);
  const reopened = new WindowsSystemSettings(dir); await reopened.load();
  expect(reopened.view()).toMatchObject({ revision: 1, preferences: { taskbarProgress: false, notifications: { completed: true } } });
});
it("does not publish a setting whose durable write failed", async () => {
  const service = new WindowsSystemSettings(await root(), async (file, content) => {
    if (!file.endsWith(".previous")) throw Error("disk full");
    return atomicWrite(file, content);
  });
  await expect(service.save({ revision: 0, patch: { taskbarProgress: false } })).rejects.toThrow("disk full");
  expect(service.view().revision).toBe(0);
  expect(service.view().preferences.taskbarProgress).toBe(true);
  await expect(service.drain()).resolves.toBeUndefined();
});
it("recovers the validated previous generation and preserves an unreadable current file until an explicit save", async () => {
  const dir = await root(), service = new WindowsSystemSettings(dir);
  await service.save({ revision: 0, patch: { taskbarProgress: false } });
  const file = path.join(dir, "windows-system-settings.json");
  await fs.writeFile(file, "broken json");
  const reopened = new WindowsSystemSettings(dir); await reopened.load();
  expect(reopened.view().issue).toContain("上一份");
  expect(await fs.readFile(file, "utf8")).toBe("broken json");
  expect(reopened.view().preferences.taskbarProgress).toBe(true);
  await reopened.save({ revision: reopened.view().revision, patch: { taskbarProgress: false } });
  const preserved = (await fs.readdir(dir)).find(name => name.startsWith("windows-system-settings.json.invalid-"));
  expect(preserved).toBeTruthy();
  expect(await fs.readFile(path.join(dir, preserved!), "utf8")).toBe("broken json");
});
it("blocks overwriting unrecoverable settings and refuses overlong snoozes or invalid clocks", async () => {
  const dir = await root(), service = new WindowsSystemSettings(dir);
  await fs.writeFile(path.join(dir, "windows-system-settings.json"), "broken"); await service.load();
  await expect(service.save({ revision: 0, patch: {} })).rejects.toThrow("无法读取");
  const clean = new WindowsSystemSettings(await root(), atomicWrite, () => 1000);
  await expect(clean.save({ revision: 0, patch: { notifications: { snoozeUntil: 1000 + 31 * 86400_000 } } })).rejects.toThrow("30 天");
  expect(() => clean.save({ revision: 0, patch: { notifications: { quietHours: { enabled: true, start: "25:00", end: "08:00" } } } })).toThrow();
  expect(() => clean.save({ revision: 0, patch: { notifications: { quietHours: { enabled: true, start: "08:00", end: "08:00" } } } })).toThrow();
});
it("applies local-time overnight quiet hours with an exclusive end and independent categories", () => {
  const prefs = structuredClone(defaultWindowsSystemPreferences);
  prefs.notifications.quietHours.enabled = true;
  const at = (hour: number, minute = 0) => new Date(2026, 10, 5, hour, minute);
  for (const hour of [22, 23, 0, 7]) expect(windowsNotificationPolicy(prefs, "completed", at(hour), true).allowed).toBe(false);
  expect(windowsNotificationPolicy(prefs, "completed", at(8), true).allowed).toBe(true);
  prefs.notifications.completed = false;
  expect(windowsNotificationPolicy(prefs, "completed", at(12), true).allowed).toBe(false);
  expect(windowsNotificationPolicy(prefs, "attention", at(12), true).allowed).toBe(true);
  prefs.notifications.quietHours = { enabled: true, start: "10:00", end: "12:00" };
  expect(windowsNotificationPolicy(prefs, "attention", at(11), true).allowed).toBe(false);
  expect(windowsNotificationPolicy(prefs, "attention", at(12), true).allowed).toBe(true);
});
it("honors the global off switch and automatically ends snoozing at its deadline", () => {
  const prefs = structuredClone(defaultWindowsSystemPreferences), now = new Date(2026, 10, 5, 12);
  prefs.notifications.snoozeUntil = now.getTime() + 1000;
  expect(windowsNotificationPolicy(prefs, "attention", now, true).reason).toContain("暂停");
  expect(windowsNotificationPolicy(prefs, "attention", new Date(now.getTime() + 1000), true).allowed).toBe(true);
  expect(windowsNotificationPolicy(prefs, "attention", new Date(now.getTime() + 1000), false).allowed).toBe(false);
});
