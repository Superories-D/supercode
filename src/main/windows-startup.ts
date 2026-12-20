import path from "node:path";
import { promises as fs } from "node:fs";
import { z } from "zod";
import type { WindowsAbout, WindowsStartupView } from "../shared/windows-system";

export const WINDOWS_APP_ID = "dev.superories.supercode";
export const START_HIDDEN_ARGUMENT = "--relay-start-minimized";

interface LoginItems {
  openAtLogin: boolean;
  executableWillLaunchAtLogin: boolean;
  launchItems: { name: string; path: string; args: string[]; enabled: boolean; scope: string }[];
}
export interface StartupAdapter {
  get(options: { path: string; args: string[] }): LoginItems;
  set(settings: { name: string; path: string; args: string[]; openAtLogin: boolean; enabled: boolean }): void;
}
export async function windowsInstallMode(options: {
  packaged: boolean; portable: boolean; executable: string; platform?: string;
}): Promise<WindowsAbout["mode"]> {
  if (!options.packaged) return "development";
  if (options.portable) return "portable";
  if ((options.platform ?? process.platform) !== "win32") return "unpacked";
  try {
    const uninstall = path.win32.join(path.win32.dirname(options.executable), "Uninstall Supercode.exe");
    if ((await fs.stat(uninstall)).isFile()) return "installed";
  } catch { /* An unpacked folder has no supported persistent installation. */ }
  return "unpacked";
}
export class WindowsStartup {
  constructor(private options: { platform: string; mode: WindowsAbout["mode"]; executable: string; adapter: StartupAdapter }) {}
  read(): WindowsStartupView {
    const { platform, mode, executable, adapter } = this.options;
    if (platform !== "win32" || mode !== "installed") return {
      supported: false, enabled: false, launchHidden: false,
      reason: platform !== "win32" ? "此设置仅支持 Windows" : "登录启动仅适用于已安装版本；便携版、解压目录与开发环境不注册启动项。",
    };
    const normal = adapter.get({ path: executable, args: [] });
    const hidden = adapter.get({ path: executable, args: [START_HIDDEN_ARGUMENT] });
    const samePath = (value: string) => path.win32.normalize(value.replace(/^"|"$/g, "")).toLowerCase() === path.win32.normalize(executable).toLowerCase();
    const item = [...normal.launchItems, ...hidden.launchItems].find(entry =>
      entry.name === WINDOWS_APP_ID && entry.scope === "user" && samePath(entry.path));
    // Electron's openAtLogin matches arguments; executableWillLaunchAtLogin
    // also reflects Task Manager approval. Never infer OS state from a preference.
    const registered = !!item;
    const launchHidden = !!item?.args.includes(START_HIDDEN_ARGUMENT);
    return { supported: true, registered, enabled: registered && !!item?.enabled,
      launchHidden, blockedBySystem: registered && !item?.enabled };
  }
  set(value: unknown): WindowsStartupView {
    const input = z.object({ enabled: z.boolean(), launchHidden: z.boolean() }).strict().parse(value);
    const previous = this.read();
    if (!previous.supported) throw Error(previous.reason);
    const settings = (enabled: boolean, hidden: boolean) => ({
      name: WINDOWS_APP_ID, path: this.options.executable,
      args: hidden ? [START_HIDDEN_ARGUMENT] : [], openAtLogin: enabled, enabled,
    });
    try {
      this.options.adapter.set(settings(input.enabled, input.launchHidden));
      const actual = this.read();
      if (actual.enabled !== input.enabled || (input.enabled && actual.launchHidden !== input.launchHidden) || (!input.enabled && actual.registered))
        throw Error("Windows 启动项未确认生效，请检查 Windows 启动应用设置。");
      return actual;
    } catch (error) {
      try {
        this.options.adapter.set({ ...settings(!!previous.registered, previous.launchHidden), enabled: previous.enabled });
      } catch { /* Preserve the original failure; the next read shows actual OS state. */ }
      throw error;
    }
  }
}
