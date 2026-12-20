import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Desktop } from "../core/desktop";
import { atomicWrite } from "../core/store";
import {
  windowsDesktopPreferencePatchSchema,
  windowsDesktopPreferencesSchema,
  windowsAppearanceProfileSchema,
  createWindowsAppearanceProfile,
  windowsAppearanceKeys,
  type WindowsDesktopPreferences,
  type WindowsAppearanceProfile,
  type WindowsAppearancePreview,
  type WindowsPreferenceStatus,
} from "../shared/windows-preferences";

const MAX_PREFERENCE_BYTES = 64 * 1024;
const MAX_PROFILE_BYTES = 16 * 1024;
const recordSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1),
  preferences: windowsDesktopPreferencesSchema,
}).strict();
type PreferenceRecord = z.infer<typeof recordSchema>;
type ReadResult = { kind: "valid"; record: PreferenceRecord; content: string } |
  { kind: "missing" } | { kind: "invalid" };
const defaults: WindowsDesktopPreferences = { theme: "dark", notifications: true, language: "auto" };

export const appearanceImportSchema = z.object({
  profile: windowsAppearanceProfileSchema,
  revision: z.number().int().nonnegative(),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

/** Windows-only preferences. Their recovery can never roll back a schedule. */
export class WindowsPreferences {
  private lastGood?: string;
  private ready = false;
  private loading?: Promise<WindowsPreferenceStatus>;
  private operation: Promise<unknown> = Promise.resolve();
  private current: WindowsPreferenceStatus = { revision: 0, source: "legacy", recovered: false, preserved: 0 };
  readonly file: string;
  readonly previous: string;

  constructor(
    private readonly desktop: Desktop,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {
    this.file = path.join(desktop.root, "windows-desktop-preferences.json");
    this.previous = path.join(desktop.root, "windows-desktop-preferences.previous.json");
  }

  status(): WindowsPreferenceStatus { return { ...this.current }; }

  async drain(): Promise<void> {
    // A rejected edit has already been returned to its caller and published
    // nothing. Wait for active writes without poisoning every later shutdown
    // with that historical failure.
    await Promise.allSettled([this.operation, this.loading]);
  }

  private assertWindows() {
    if (this.platform !== "win32") throw new Error("Windows 桌面设置仅在 Windows 可用");
  }

  private async read(file: string): Promise<ReadResult> {
    try {
      const info = await fs.lstat(file);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error("Windows 设置文件必须是本机普通文件");
      if (info.size > MAX_PREFERENCE_BYTES) return { kind: "invalid" };
      const content = await fs.readFile(file, "utf8");
      if (Buffer.byteLength(content) > MAX_PREFERENCE_BYTES) return { kind: "invalid" };
      try {
        return { kind: "valid", record: recordSchema.parse(JSON.parse(content)), content };
      } catch { return { kind: "invalid" }; }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
      throw error;
    }
  }

  private async preserve(file: string) {
    await fs.copyFile(file, `${file}.invalid-${randomUUID()}.json`, constants.COPYFILE_EXCL);
    this.current.preserved++;
  }

  async load(): Promise<WindowsPreferenceStatus> {
    this.assertWindows();
    if (this.ready) return this.status();
    if (this.loading) return this.loading;
    const pending = this.loadOnce();
    this.loading = pending;
    try { return await pending; }
    finally { if (this.loading === pending) this.loading = undefined; }
  }

  private async loadOnce(): Promise<WindowsPreferenceStatus> {
    const primary = await this.read(this.file);
    if (primary.kind === "valid") {
      this.lastGood = primary.content;
      this.current = { revision: primary.record.revision, source: "primary", recovered: false, preserved: 0 };
      this.desktop.data.preferences = primary.record.preferences;
      this.ready = true;
      return this.status();
    }
    const previous = await this.read(this.previous);
    // Preserve invalid files before any replacement is attempted. Failure to
    // preserve leaves the original untouched and blocks a write.
    if (primary.kind === "invalid") await this.preserve(this.file);
    if (previous.kind === "invalid") await this.preserve(this.previous);
    let record: PreferenceRecord;
    if (previous.kind === "valid") {
      record = previous.record;
      this.lastGood = previous.content;
      this.current = { ...this.current, revision: record.revision, source: "previous", recovered: true };
    } else {
      const legacy = windowsDesktopPreferencesSchema.safeParse(this.desktop.data.preferences);
      record = { version: 1, revision: 0, preferences: legacy.success ? legacy.data : { ...defaults } };
      this.current = { ...this.current, source: legacy.success ? "legacy" : "defaults", recovered: primary.kind === "invalid" || previous.kind === "invalid" || !legacy.success };
      if (!legacy.success) {
        // desktop.json also contains projects and schedules; retain the exact
        // source when replacing only its preference view in memory.
        try { await this.preserve(path.join(this.desktop.root, "desktop.json")); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      }
    }
    const content = JSON.stringify(record);
    await atomicWrite(this.file, content);
    this.lastGood = content;
    this.desktop.data.preferences = record.preferences;
    this.ready = true;
    return this.status();
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const next = this.operation.catch(() => {}).then(work);
    this.operation = next;
    return next;
  }

  private async commit(preferences: WindowsDesktopPreferences) {
    const record = recordSchema.parse({ version: 1, revision: this.current.revision + 1, preferences });
    const content = JSON.stringify(record);
    if (this.lastGood !== undefined) await atomicWrite(this.previous, this.lastGood);
    await atomicWrite(this.file, content);
    this.lastGood = content;
    this.current.revision = record.revision;
  }

  async change(input: unknown): Promise<WindowsPreferenceStatus> {
    this.assertWindows();
    const parsed = windowsDesktopPreferencePatchSchema.safeParse(input);
    if (!parsed.success) throw new Error("Windows 桌面设置无效，请检查字号、颜色和字体。");
    const patch = parsed.data;
    return this.enqueue(async () => {
      await this.load();
      await this.desktop.changePreferences(patch, (value) => this.commit(windowsDesktopPreferencesSchema.parse(value)));
      return this.status();
    });
  }

  exportAppearance(): WindowsAppearanceProfile {
    this.assertWindows();
    return createWindowsAppearanceProfile(this.desktop.data.preferences);
  }

  previewAppearance(input: unknown): WindowsAppearancePreview {
    this.assertWindows();
    let value = input;
    if (typeof value === "string") {
      if (Buffer.byteLength(value) > MAX_PROFILE_BYTES) throw new Error("外观方案超过 16 KiB，请选择较小的文件");
      try { value = JSON.parse(value.replace(/^\uFEFF/, "")); }
      catch { throw new Error("外观方案不是有效的 JSON 文件"); }
    }
    const result = windowsAppearanceProfileSchema.safeParse(value);
    if (!result.success) throw new Error("外观方案格式不受支持，请选择 Supercode Windows 外观方案");
    const profile = result.data;
    const fingerprint = createHash("sha256").update(JSON.stringify(profile)).digest("hex");
    return {
      revision: this.current.revision,
      fingerprint,
      profile,
      changes: windowsAppearanceKeys.flatMap((key) => {
        const after = profile.appearance[key];
        if (after === undefined || after === this.desktop.data.preferences[key]) return [];
        return [{ key, before: this.desktop.data.preferences[key] ?? null, after }];
      }),
    };
  }

  async importAppearance(input: unknown): Promise<WindowsPreferenceStatus> {
    this.assertWindows();
    const parsed = appearanceImportSchema.safeParse(input);
    if (!parsed.success) throw new Error("外观预览无效，请重新选择方案。");
    const request = parsed.data;
    return this.enqueue(async () => {
      await this.load();
      const preview = this.previewAppearance(request.profile);
      if (request.revision !== this.current.revision || request.fingerprint !== preview.fingerprint)
        throw new Error("外观设置已变化，请重新预览后应用");
      if (preview.changes.length)
        await this.desktop.changePreferences(preview.profile.appearance, (value) => this.commit(windowsDesktopPreferencesSchema.parse(value)));
      return this.status();
    });
  }
}

export async function readWindowsAppearanceFile(file: string): Promise<string> {
  const handle = await fs.open(file, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > MAX_PROFILE_BYTES) throw new Error("外观方案超过 16 KiB，请选择较小的文件");
    const buffer = Buffer.alloc(MAX_PROFILE_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const result = await handle.read(buffer, length, buffer.length - length, length);
      if (!result.bytesRead) break;
      length += result.bytesRead;
    }
    if (length > MAX_PROFILE_BYTES) throw new Error("外观方案超过 16 KiB，请选择较小的文件");
    try { return new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, length)); }
    catch { throw new Error("外观方案必须使用 UTF-8 编码。"); }
  } finally { await handle.close(); }
}
