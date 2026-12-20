import { promises as fs, constants, type Stats } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { normalizeLocalPath } from "../shared/file-reference";
import { normalizeTeamScope } from "./team-scope";

export interface TeamDirectoryObservation {
  status: "current" | "missing" | "unverified";
  complete: boolean;
  fingerprint?: string;
  path: string;
  message?: string;
}
export interface TeamDirectoryObservationOptions {
  maxFiles?: number;
  maxBytes?: number;
  maxEntries?: number;
}
interface Entry { relative: string; type: "directory" | "file"; mode: number; stat: Stats; sha256?: string; names?: string[] }
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.mode === b.mode && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const bound = (value: number | undefined, fallback: number, maximum: number) => Number.isSafeInteger(value) && value! > 0 ? Math.min(value!, maximum) : fallback;
const samePath = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

/** Observes only the selected directory. Complete means a bounded, consistent observation,
 * not an atomic filesystem snapshot or proof that a specific worker authored its contents. */
export async function observeTeamDirectory(cwd: string, selected: string, options: TeamDirectoryObservationOptions = {}): Promise<TeamDirectoryObservation> {
  const result: TeamDirectoryObservation = { status: "unverified", complete: false, path: selected };
  const maxFiles = bound(options.maxFiles, 512, 4096), maxBytes = bound(options.maxBytes, 16 * 1024 * 1024, 64 * 1024 * 1024), maxEntries = bound(options.maxEntries, 1024, 8192);
  let root: string, target: string, rootBefore: Stats;
  try {
    root = await fs.realpath(cwd);
    rootBefore = await fs.stat(root);
    const scope = await normalizeTeamScope(root, { mode: "read", paths: [{ path: selected, kind: "directory" }] });
    // normalizeTeamScope resolves aliases; independently reject every symlink in the
    // original selected path so an alias is never confused with directory evidence.
    const lexical = path.resolve(root, normalizeLocalPath(selected).replace(/\\/g, path.sep));
    const relative = path.relative(root, lexical);
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) throw Error("Directory is outside workspace");
    let prefix = root;
    for (const segment of relative.split(path.sep).filter(Boolean)) {
      prefix = path.join(prefix, segment);
      const stat = await fs.lstat(prefix);
      if (stat.isSymbolicLink()) throw Error("Symlink directory paths are unverifiable");
      if (!stat.isDirectory()) throw Error("Artifact path is not a directory");
    }
    target = path.resolve(root, scope.paths[0].path);
    if (!samePath(await fs.realpath(lexical), target)) throw Error("Directory alias changed during observation");
  } catch (error) {
    // Missing is reserved for a missing selected directory under an existing workspace.
    if (missing(error)) { try { await fs.realpath(cwd); result.status = "missing"; result.message = "Selected directory does not exist"; return result; } catch { /* Missing workspace is not artifact absence proof. */ } }
    result.message = error instanceof Error ? error.message : "Directory cannot be verified"; return result;
  }
  const entries: Entry[] = [], parents: Array<{ path: string; stat: Stats }> = [];
  let files = 0, bytes = 0;
  const checkRoot = async () => {
    const current = await fs.stat(root);
    if (!samePath(await fs.realpath(cwd), root) || current.dev !== rootBefore.dev || current.ino !== rootBefore.ino || !current.isDirectory()) throw Error("Workspace identity changed");
  };
  const assertPhysical = async (file: string) => {
    const relative = path.relative(root, file);
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) throw Error("Directory entry escapes workspace");
    // Reject parent symlink swaps, including links to another location inside workspace.
    if (!samePath(await fs.realpath(file), file)) throw Error("Directory path changed or contains a symlink");
  };
  const list = async (directory: string): Promise<string[]> => {
    const names: string[] = [];
    const handle = await fs.opendir(directory);
    for await (const child of handle) {
      if (names.length >= maxEntries) throw Error("Directory entry bound exceeded");
      if (child.name.toLowerCase() === ".git") throw Error("Git metadata cannot be part of directory evidence");
      names.push(child.name);
    }
    return names.sort();
  };
  const visit = async (file: string, relative: string): Promise<void> => {
    if (entries.length >= maxEntries) throw Error("Directory entry bound exceeded");
    await assertPhysical(file);
    const before = await fs.lstat(file);
    if (before.isSymbolicLink()) throw Error("Symlink entries are unverifiable");
    if (before.isDirectory()) {
      const names = await list(file);
      entries.push({relative, type: "directory", mode: before.mode, stat: before, names});
      for (const name of names) await visit(path.join(file, name), relative === "." ? name : `${relative}/${name}`);
      if (!same(before, await fs.lstat(file))) throw Error("Directory changed during traversal");
      return;
    }
    if (!before.isFile()) throw Error("Non-regular directory entries are unverifiable");
    if (++files > maxFiles || bytes + before.size > maxBytes) throw Error("Directory fingerprint bound exceeded");
    const handle = await fs.open(file, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || !same(before, opened)) throw Error("File changed before read");
      const hash = createHash("sha256"), buffer = Buffer.alloc(64 * 1024);
      let readBytes = 0;
      while (true) {
        const read = await handle.read(buffer, 0, buffer.length, null);
        if (!read.bytesRead) break;
        readBytes += read.bytesRead; bytes += read.bytesRead;
        if (bytes > maxBytes || readBytes > opened.size) throw Error("File changed or byte bound exceeded");
        hash.update(buffer.subarray(0, read.bytesRead));
      }
      await assertPhysical(file);
      if (readBytes !== opened.size || !same(opened, await handle.stat()) || !same(opened, await fs.lstat(file))) throw Error("File changed during read");
      entries.push({relative, type: "file", mode: opened.mode, stat: opened, sha256: hash.digest("hex")});
    } finally { await handle.close(); }
  };
  try {
    // Keep the selected ancestry stable throughout the observation.
    for (let current = target; ; current = path.dirname(current)) {
      const stat = await fs.lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("Directory ancestry is unverifiable");
      parents.push({path: current, stat});
      if (samePath(current, root)) break;
      if (path.dirname(current) === current) throw Error("Directory is outside workspace");
    }
    await visit(target, ".");
    // Recheck every entry and directory listing after hashing all files. This rejects
    // observable concurrent edits/deletes/renames, not merely changes during one read.
    for (const entry of entries) {
      const file = entry.relative === "." ? target : path.join(target, ...entry.relative.split("/"));
      await assertPhysical(file);
      if (!same(entry.stat, await fs.lstat(file))) throw Error("Directory tree changed after read");
      if (entry.type === "directory" && JSON.stringify(entry.names) !== JSON.stringify(await list(file))) throw Error("Directory listing changed after read");
    }
    for (const parent of parents) {
      await assertPhysical(parent.path);
      const current = await fs.lstat(parent.path);
      if (current.dev !== parent.stat.dev || current.ino !== parent.stat.ino || !current.isDirectory()) throw Error("Directory ancestry changed");
    }
    await checkRoot();
    const records = entries.map(entry => ({path: entry.relative, type: entry.type, mode: entry.mode, ...(entry.type === "file" ? {size: entry.stat.size, sha256: entry.sha256} : {})})).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    return {...result, status: "current", complete: true, fingerprint: createHash("sha256").update(JSON.stringify({version: 1, entries: records})).digest("hex"), message: "Complete selected-directory observation; concurrent edits after sampling remain possible"};
  } catch (error) { return {...result, message: error instanceof Error ? error.message : "Directory observation failed"}; }
}
