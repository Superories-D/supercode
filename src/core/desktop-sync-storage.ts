import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicWrite } from "./store";

export async function rolloutIsPrefix(source: string, target: string) {
  const a = await fs.open(source, "r");
  let b: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    b = await fs.open(target, "r");
    const length = (await a.stat()).size;
    if (length > (await b.stat()).size) return false;
    for (let offset = 0; offset < length; offset += 65536) {
      const size = Math.min(65536, length - offset);
      const left = Buffer.alloc(size), right = Buffer.alloc(size);
      const [x, y] = await Promise.all([a.read(left, 0, size, offset), b.read(right, 0, size, offset)]);
      if (x.bytesRead !== size || y.bytesRead !== size || !left.equals(right)) return false;
    }
    return true;
  } finally { await a.close(); await b?.close(); }
}

async function mergeFiles(source: string, target: string) {
  await fs.mkdir(target, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name), to = path.join(target, entry.name);
    if (entry.isDirectory()) await mergeFiles(from, to);
    else if (entry.isFile()) {
      const temporary = `${to}.${randomUUID()}.tmp`;
      try {
        await fs.copyFile(from, temporary, fs.constants.COPYFILE_EXCL);
        await fs.link(temporary, to);
      }
      catch (error: any) {
        if (error.code !== "EEXIST") throw error;
        if (!(await rolloutIsPrefix(from, to)))
          throw Error("两端会话文件存在冲突，已保留原记录");
      } finally { await fs.rm(temporary, { force: true }); }
    } else throw Error("会话目录包含符号链接，无法自动迁移");
  }
}

export async function sharedHistoryHome(runtime: string): Promise<string | undefined> {
  let content: string;
  try {
    content = await fs.readFile(path.join(runtime, "desktop-sync.json"), "utf8");
  } catch (error: any) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  const value = JSON.parse(content);
  if (typeof value.home !== "string" || !path.isAbsolute(value.home))
    throw Error("Invalid desktop synchronization home");
  const source = await fs.realpath(value.home);
  for (const name of ["sessions", "archived_sessions", "thread-writer-locks"]) {
    if (!samePath(await fs.realpath(path.join(runtime, name)), await fs.realpath(path.join(source, name))))
      throw Error("Shared history directory changed; synchronization requires repair");
  }
  return source;
}

const samePath = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

// Keep process ownership and authentication local, but use the native writer
// lock directory shared by every client of the canonical history database.
export async function linkHistoryHome(runtime: string, home: string) {
  const source = await fs.realpath(home);
  await fs.mkdir(runtime, { recursive: true });
  if (samePath(await fs.realpath(runtime), source)) throw Error("Runtime and desktop data directories must differ");
  for (const directory of ["sessions", "archived_sessions", "thread-writer-locks"]) {
    const target = path.join(source, directory);
    await fs.mkdir(target, { recursive: true });
    const link = path.join(runtime, directory);
    const existing = await fs.lstat(link).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (existing) {
      if (samePath(await fs.realpath(link), await fs.realpath(target))) continue;
      if (existing.isSymbolicLink()) throw Error("Runtime is linked to another history store");
      if (directory !== "thread-writer-locks") await mergeFiles(link, target);
      // Preserve the old directory after asserting that this runtime is idle.
      await fs.rename(link, `${link}.before-sync-${randomUUID()}`);
    }
    await fs.symlink(target, link, process.platform === "win32" ? "junction" : "dir");
  }
  await atomicWrite(path.join(runtime, "desktop-sync.json"), JSON.stringify({ home: source }));
}
