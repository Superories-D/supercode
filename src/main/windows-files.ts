import { promises as fs } from "node:fs";
import path from "node:path";

const executableExtensions = new Set([
  ".exe", ".com", ".bat", ".cmd", ".ps1", ".psm1", ".psd1", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".hta",
  ".scr", ".msi", ".msp", ".msix", ".msixbundle", ".appx", ".appxbundle", ".application", ".appref-ms",
  ".lnk", ".url", ".reg", ".cpl", ".msc", ".dll", ".sys", ".pif", ".scf", ".jar", ".py", ".pyw", ".rb", ".pl", ".sh", ".bash", ".vsix",
  ".chm", ".diagcab", ".search-ms", ".library-ms", ".settingcontent-ms", ".ws", ".msh", ".docm", ".xlsm", ".pptm", ".dotm", ".xltm", ".potm", ".ppam", ".xlam",
]);
export function assertWindowsLocalFilePath(file: string) {
  if (!file || /[\x00-\x1f]/.test(file) || (!path.isAbsolute(file) && !path.win32.isAbsolute(file))) throw Error("文件路径无效");
  if (/^\\\\\.\\/.test(file) || /^\\\\\?\\(?![a-z]:[\\/]|UNC\\)/i.test(file)) throw Error("不允许打开 Windows 设备路径");
  const normal = file.replace(/^\\\\\?\\/, "").replace(/^[a-z]:[\\/]/i, "");
  if (normal.includes(":")) throw Error("不允许打开 NTFS 备用数据流路径");
}
export function windowsOpenDisposition(file: string, directory = false): "open" | "reveal" {
  if (directory) return "open";
  const name = path.win32.basename(file).replace(/[. ]+$/g, "");
  if (/[\u202a-\u202e\u2066-\u2069]/.test(name)) return "reveal";
  return executableExtensions.has(path.win32.extname(name).toLowerCase()) ? "reveal" : "open";
}
interface FileAdapter {
  openPath: (file: string) => Promise<string>;
  showItemInFolder: (file: string) => void;
}
export class WindowsLocalFiles {
  constructor(private adapter: FileAdapter) {}
  private async resolve(file: string) {
    assertWindowsLocalFilePath(file);
    const actual = await fs.realpath(file), stat = await fs.stat(actual);
    if (!stat.isFile() && !stat.isDirectory()) throw Error("请选择常规文件或目录");
    return { actual, directory: stat.isDirectory() };
  }
  async reveal(file: string): Promise<{ action: "revealed" }> {
    const { actual } = await this.resolve(file);
    this.adapter.showItemInFolder(actual);
    return { action: "revealed" };
  }
  async open(file: string): Promise<{ action: "opened" | "revealed" }> {
    const { actual, directory } = await this.resolve(file);
    if (windowsOpenDisposition(file, directory) === "reveal" || windowsOpenDisposition(actual, directory) === "reveal") {
      // Model-produced executables, scripts and shortcuts are located in Explorer,
      // never launched as a side effect of the generic file-view action.
      this.adapter.showItemInFolder(actual);
      return { action: "revealed" };
    }
    const error = await this.adapter.openPath(actual);
    if (error) throw Error(`Windows 无法打开此文件：${error}`);
    return { action: "opened" };
  }
}
