import { constants, promises as fs } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { atomicWrite } from "../core/store";
import type { WindowsSettingsView, WindowsSystemPreferences } from "../shared/windows-system";

const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const quietHours = z.object({ enabled: z.boolean(), start: clock, end: clock }).strict()
  .refine(value => !value.enabled || value.start !== value.end, "安静时段的开始和结束不能相同");
const notificationSchema = z.object({ completed: z.boolean(), attention: z.boolean(), quietHours, snoozeUntil: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict();
const preferencesSchema = z.object({ taskbarProgress: z.boolean(), notifications: notificationSchema }).strict();
const documentSchema = z.object({ version: z.literal(1), revision: z.number().int().nonnegative(), preferences: preferencesSchema }).strict();
const updateSchema = z.object({
  revision: z.number().int().nonnegative(),
  patch: z.object({ taskbarProgress: z.boolean().optional(), notifications: notificationSchema.partial().optional() }).strict(),
}).strict();
export const defaultWindowsSystemPreferences: WindowsSystemPreferences = {
  taskbarProgress: true,
  notifications: { completed: true, attention: true, quietHours: { enabled: false, start: "22:00", end: "08:00" }, snoozeUntil: 0 },
};

export class WindowsSystemSettings {
  private data = { version: 1 as const, revision: 0, preferences: structuredClone(defaultWindowsSystemPreferences) };
  private issue?: string;
  private blocked = false;
  private preserveCurrent = false;
  private chain: Promise<unknown> = Promise.resolve();
  private pending = new Set<Promise<unknown>>();
  constructor(private root: string, private write = atomicWrite, private now = Date.now) {}
  private get file() { return path.join(this.root, "windows-system-settings.json"); }
  private async read(file: string) {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 32 * 1024) throw Error("Invalid settings file");
    return documentSchema.parse(JSON.parse(await fs.readFile(file, "utf8")));
  }
  async load() {
    try { this.data = await this.read(this.file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      try {
        this.data = await this.read(`${this.file}.previous`);
        this.preserveCurrent = true;
        this.issue = "Windows 设置文件损坏，已载入上一份有效设置。原始文件保留。";
      } catch {
        this.issue = "Windows 设置无法读取，正在使用默认值；原始文件保留，修复设置文件后重启再保存。";
        this.blocked = true;
      }
    }
  }
  view(): WindowsSettingsView { return structuredClone({ revision: this.data.revision, preferences: this.data.preferences, ...(this.issue ? { issue: this.issue } : {}) }); }
  save(value: unknown): Promise<WindowsSettingsView> {
    const parsed = updateSchema.parse(value);
    const operation = this.chain.catch(() => {}).then(async () => {
      if (this.blocked) throw Error(this.issue);
      if (parsed.revision !== this.data.revision) throw Error("Windows 设置已被其他操作更改，请刷新后重试。");
      const preferences = preferencesSchema.parse({
        ...this.data.preferences, ...parsed.patch,
        notifications: { ...this.data.preferences.notifications, ...parsed.patch.notifications },
      });
      if (preferences.notifications.snoozeUntil > this.now() + 30 * 86400_000) throw Error("暂停通知最长为 30 天");
      const next = { version: 1 as const, revision: this.data.revision + 1, preferences };
      if (this.preserveCurrent) {
        const damaged = await fs.lstat(this.file);
        if (!damaged.isFile() || damaged.size > 32 * 1024 * 1024) throw Error("原始 Windows 设置文件无法安全保留，请先检查设置文件。");
        await fs.copyFile(this.file, `${this.file}.invalid-${randomUUID()}`, constants.COPYFILE_EXCL);
        this.preserveCurrent = false;
      }
      // Back up the in-memory validated generation, never a corrupt current file.
      await this.write(`${this.file}.previous`, JSON.stringify(this.data));
      await this.write(this.file, JSON.stringify(next));
      this.data = next;
      this.issue = undefined;
      return this.view();
    });
    this.chain = operation;
    this.pending.add(operation);
    void operation.then(() => this.pending.delete(operation), () => this.pending.delete(operation));
    return operation;
  }
  drain() { return Promise.all([...this.pending]).then(() => {}); }
}

export type WindowsNotificationKind = "completed" | "attention";
export function windowsNotificationPolicy(settings: WindowsSystemPreferences, kind: WindowsNotificationKind, now: Date, enabled: boolean): { allowed: boolean; reason?: string } {
  if (!enabled) return { allowed: false, reason: "通知已关闭" };
  const rules = settings.notifications;
  if (!rules[kind]) return { allowed: false, reason: "此类通知已关闭" };
  if (rules.snoozeUntil > now.getTime()) return { allowed: false, reason: "通知已暂停" };
  if (rules.quietHours.enabled) {
    const minute = now.getHours() * 60 + now.getMinutes();
    const parse = (clockValue: string) => { const [h, m] = clockValue.split(":").map(Number); return h * 60 + m; };
    const start = parse(rules.quietHours.start), end = parse(rules.quietHours.end);
    const quiet = start < end ? minute >= start && minute < end : minute >= start || minute < end;
    if (quiet) return { allowed: false, reason: "当前处于安静时段" };
  }
  return { allowed: true };
}
