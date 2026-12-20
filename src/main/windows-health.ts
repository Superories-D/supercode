import { promises as fs, constants } from "node:fs";
import os from "node:os";
import type { WindowsAbout, WindowsHealth, WindowsRecoveryView } from "../shared/windows-system";

export interface WindowsHealthOptions {
  root: string;
  nativeHostFile: string;
  buildManifestFile: string;
  about: Omit<WindowsAbout, "build">;
  encrypted: () => boolean;
  cli: () => { phase: string };
  recovery: () => WindowsRecoveryView;
  settingsIssue?: () => string | undefined;
}
interface HealthProbe {
  readFile: (file: string) => Promise<string>;
  stat: (file: string) => Promise<{ isFile(): boolean; size: number }>;
  access: (file: string) => Promise<void>;
  disk: (root: string) => Promise<number>;
  memory: () => WindowsHealth["memory"];
}
const nativeProbe: HealthProbe = {
  readFile: file => fs.readFile(file, "utf8"),
  stat: file => fs.stat(file),
  access: file => fs.access(file, constants.R_OK),
  disk: async root => { const stat = await fs.statfs(root); return stat.bavail * stat.bsize; },
  memory: () => ({ processBytes: process.memoryUsage().rss, freeSystemBytes: os.freemem(), totalSystemBytes: os.totalmem() }),
};
export async function readWindowsBuildInfo(file: string, probe: Pick<HealthProbe, "readFile" | "stat"> = nativeProbe): Promise<WindowsAbout["build"]> {
  try {
    const stat = await probe.stat(file);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) return;
    const value = JSON.parse(await probe.readFile(file));
    if (!value || !/^[a-f0-9]{64}$/.test(value.source) || typeof value.version !== "string" ||
      !/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]{1,60})?$/.test(value.version) || typeof value.createdAt !== "string" ||
      value.createdAt.length > 32 || !Number.isFinite(Date.parse(value.createdAt))) return;
    return { source: value.source, version: value.version, createdAt: value.createdAt };
  } catch { return; }
}
export class WindowsRuntimeHealth {
  constructor(private options: WindowsHealthOptions, private probe: HealthProbe = nativeProbe, private now = Date.now) {}
  async about(): Promise<WindowsAbout> {
    const build = await readWindowsBuildInfo(this.options.buildManifestFile, this.probe);
    return { ...this.options.about, ...(build ? { build } : {}) };
  }
  async read(): Promise<WindowsHealth> {
    const checks: WindowsHealth["checks"] = [];
    const add = (id: string, status: "ok" | "warning" | "error", title: string, detail: string) => { checks.push({ id, status, title, detail }); };
    const windows = this.options.about.platform === "win32";
    add("platform", windows ? "ok" : "warning", "Windows 桌面环境", windows ? "Windows 桌面集成可用" : "当前不是 Windows；原生桌面能力尚未验证");
    const phase = this.options.cli().phase;
    add("cli", phase === "ready" ? "ok" : phase === "error" ? "error" : "warning", "Codex CLI", phase === "ready" ? "CLI 已完成启动检查" : phase === "error" ? "CLI 准备失败，请到运行环境检查" : "CLI 正在准备或尚未完成检查");
    let encrypted = false; try { encrypted = this.options.encrypted(); } catch { /* Report a fixed privacy-safe failure. */ }
    add("encryption", encrypted ? "ok" : "error", "系统凭据保护", encrypted ? "系统加密存储可用" : "系统加密存储不可用");
    try {
      const native = await this.probe.stat(this.options.nativeHostFile);
      if (!native.isFile() || native.size === 0) throw Error("missing");
      add("native-host", windows ? "ok" : "warning", "Windows 进程保护组件", windows ? "已找到原生组件文件" : "组件文件存在；本平台未执行 Windows 原生验证");
    } catch { add("native-host", windows ? "error" : "warning", "Windows 进程保护组件", "未找到原生组件，请重新构建或安装完整 Windows 版本"); }
    try { await this.probe.access(this.options.root); add("data-store", "ok", "应用数据目录", "应用数据目录可读取"); }
    catch { add("data-store", "error", "应用数据目录", "应用数据目录无法读取，请检查权限或磁盘状态"); }
    let disk: WindowsHealth["disk"];
    try {
      const availableBytes = await this.probe.disk(this.options.root);
      if (!Number.isSafeInteger(availableBytes) || availableBytes < 0) throw Error("invalid");
      disk = { availableBytes };
      add("disk", availableBytes < 64 * 1024 ** 2 ? "error" : availableBytes < 512 * 1024 ** 2 ? "warning" : "ok", "数据盘可用空间", availableBytes < 512 * 1024 ** 2 ? "可用空间偏低，请及时释放磁盘空间" : "数据盘有可用空间");
    } catch { add("disk", "warning", "数据盘可用空间", "暂时无法读取磁盘空间"); }
    const recovery = this.options.recovery();
    add("renderer", recovery.state === "healthy" ? "ok" : "warning", "界面恢复", recovery.state === "healthy" ? "界面恢复状态正常" : recovery.state === "recovering" ? "正在恢复界面，后台任务保持运行" : "界面需要处理，请检查恢复状态");
    const build = await readWindowsBuildInfo(this.options.buildManifestFile, this.probe);
    add("build", build?.version === this.options.about.appVersion ? "ok" : "warning", "构建来源标识", build?.version === this.options.about.appVersion ? "当前版本的构建来源标识可用" : "构建来源标识缺失或与当前版本不一致");
    if (this.options.settingsIssue?.()) add("settings", "warning", "Windows 设置存储", "Windows 设置存储需要检查，原始文件已保留");
    const raw = this.probe.memory();
    const safeBytes = (value: number) => Number.isSafeInteger(value) && value >= 0 ? value : 0;
    return { checkedAt: this.now(), checks, memory: { processBytes: safeBytes(raw.processBytes), freeSystemBytes: safeBytes(raw.freeSystemBytes), totalSystemBytes: safeBytes(raw.totalSystemBytes) }, ...(disk ? { disk } : {}) };
  }
}
