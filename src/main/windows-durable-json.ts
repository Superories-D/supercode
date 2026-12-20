import { promises as fs } from "node:fs";
import { atomicWrite } from "../core/store";

/** The write may have reached rename before its acknowledgement failed. A
 * byte-for-byte readback is the only success evidence used here. Unknown state
 * is reported distinctly so callers cannot overwrite it from stale memory. */
export class WindowsUncertainWrite extends Error {
  constructor(cause: unknown) {
    super("保存结果无法确认，请重新启动后读取本机记录；当前输入应先保留。", { cause });
    this.name = "WindowsUncertainWrite";
  }
}
export async function writeWindowsJson(file: string, next: string, previous: string | undefined, write: typeof atomicWrite = atomicWrite) {
  try { await write(file, next); }
  catch (error) {
    let actual: string | undefined;
    try { actual = await fs.readFile(file, "utf8"); }
    catch (readError) {
      if ((readError as NodeJS.ErrnoException).code !== "ENOENT") throw new WindowsUncertainWrite(error);
    }
    if (actual === next) return;
    if (actual === previous) throw error;
    throw new WindowsUncertainWrite(error);
  }
}

export async function writeWindowsBackup(file: string, text: string, write: typeof atomicWrite = atomicWrite) {
  try { await write(file, text); }
  catch (error) { if (await fs.readFile(file, "utf8").catch(() => undefined) !== text) throw error; }
}
