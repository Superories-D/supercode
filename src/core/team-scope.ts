import { promises as fs, constants } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { normalizeLocalPath } from "../shared/file-reference";
import type { TeamAttempt, TeamScope } from "../shared/team-execution";
import type { NormalizedTeamScope, NormalizedTeamScopePath, TeamChangeManifest, TeamScopeBlocker, TeamWorkspaceFile, TeamWorkspaceSnapshot } from "../shared/team-scope";
export type { NormalizedTeamScope, TeamChangeManifest, TeamWorkspaceSnapshot } from "../shared/team-scope";

const windowsRoot = (value: string) => /^[a-z]:[\\/]|^\\\\/i.test(value);
const key = (value: string, windows: boolean) => windows ? value.replace(/\\/g, "/").toLowerCase() : value;
const contains = (parent: string, child: string) => parent === child || child.startsWith(parent.endsWith("/") ? parent : parent + "/");

/** Lexical validation is exported for Windows tests on other hosts; IO validation follows below. */
export function normalizeTeamScopeLexically(cwd: string, scope: TeamScope): NormalizedTeamScope {
  const windows = windowsRoot(cwd) || process.platform === "win32";
  const api = windows ? path.win32 : path.posix;
  if (!api.isAbsolute(cwd)) throw Error("Team workspace must be absolute");
  const root = key(api.resolve(cwd), windows);
  if (!scope || !["undeclared", "read", "write"].includes(scope.mode)) throw Error("Invalid team scope mode");
  if (scope.mode === "undeclared") return { root, mode: scope.mode, paths: [] };
  const paths: NormalizedTeamScopePath[] = [];
  const append = (entries: typeof scope.paths, access: "read" | "write") => {
    if (!Array.isArray(entries) || entries.length > 256) throw Error("Invalid team scope paths");
    for (const entry of entries) {
      if (!entry || typeof entry.path !== "string" || !entry.path || entry.path.length > 4096 || /[\0\r\n]/.test(entry.path) || !["file", "directory"].includes(entry.kind)) throw Error("Invalid team scope path");
      const local = normalizeLocalPath(entry.path).replace(/\\/g, "/");
      if (local.split("/").includes("..")) throw Error("Team scope traversal is forbidden");
      if (windows && (local.replace(/^[a-z]:/i, "").includes(":") || local.split("/").some(p => /[. ]$/.test(p) && p !== "."))) throw Error("Ambiguous Windows scope path");
      if (windows && local.split("/").some(p => /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) throw Error("Windows device names are not scope files");
      if (!windows && /^[a-z]:|^\/\//i.test(local)) throw Error("Foreign absolute scope path");
      const absolute = key(api.resolve(cwd, local), windows);
      if (!contains(root, absolute)) throw Error("Team scope is outside workspace");
      if (absolute === root && entry.kind === "file") throw Error("Workspace root is not a file");
      const relative = key(api.relative(cwd, api.resolve(cwd, local)), windows) || ".";
      if (relative.split("/").some(p => p.toLowerCase() === ".git")) throw Error("Git metadata is not a team scope");
      paths.push({ path: relative, kind: entry.kind, access });
    }
  };
  append(scope.paths, scope.mode === "read" ? "read" : "write");
  if (scope.mode === "write") append(scope.readPaths ?? [], "read");
  return { root, mode: scope.mode, paths: [...new Map(paths.map(p => [`${p.access}:${p.kind}:${p.path}`, p])).values()].sort((a,b) => a.path.localeCompare(b.path) || a.access.localeCompare(b.access)) };
}

// Existing desktop/workspace APIs require existing targets; this equivalent
// realpath/relative containment check additionally supports not-yet-created files.
async function safeTarget(root: string, relative: string): Promise<string> {
  const candidate = path.resolve(root, relative);
  let current = candidate;
  const suffix: string[] = [];
  while (true) {
    try {
      const actual = await fs.realpath(current);
      const target = path.resolve(actual, ...suffix);
      const rel = path.relative(root, target);
      if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel)) throw Error("Team scope symlink escapes workspace");
      return target;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // A dangling symlink is not an ordinary missing path.
      try { if ((await fs.lstat(current)).isSymbolicLink()) throw Error("Dangling team scope symlink"); }
      catch (entryError) { if ((entryError as NodeJS.ErrnoException).code !== "ENOENT") throw entryError; }
      const parent = path.dirname(current);
      if (parent === current) throw error;
      suffix.unshift(path.basename(current)); current = parent;
    }
  }
}

export async function normalizeTeamScope(cwd: string, scope: TeamScope): Promise<NormalizedTeamScope> {
  const root = await fs.realpath(cwd);
  if (!(await fs.stat(root)).isDirectory()) throw Error("Team workspace must be a directory");
  const normalized = normalizeTeamScopeLexically(root, scope);
  for (const entry of normalized.paths) {
    const target = await safeTarget(root, entry.path);
    const stat = await fs.stat(target).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return undefined; throw error; });
    if (stat && (entry.kind === "file" ? !stat.isFile() : !stat.isDirectory())) throw Error("Team scope path kind does not match filesystem");
    entry.path = key(path.relative(root, target), process.platform === "win32") || ".";
  }
  return normalized;
}
const overlaps = (a: NormalizedTeamScopePath, b: NormalizedTeamScopePath) => a.path === b.path || a.kind === "directory" && (a.path === "." || contains(a.path, b.path)) || b.kind === "directory" && (b.path === "." || contains(b.path, a.path));
export function compareTeamScopes(a: NormalizedTeamScope, b: NormalizedTeamScope): Array<{ scope: string; conflictingScope: string }> {
  if (a.root !== b.root) return [];
  if (a.mode === "undeclared" || b.mode === "undeclared") return [{ scope: a.mode === "undeclared" ? "workspace:*" : a.paths.map(p => `${p.access}:${p.path}`).join(","), conflictingScope: b.mode === "undeclared" ? "workspace:*" : b.paths.map(p => `${p.access}:${p.path}`).join(",") }];
  return a.paths.flatMap(left => b.paths.filter(right => (left.access === "write" || right.access === "write") && overlaps(left, right)).map(right => ({ scope: `${left.access}:${left.kind}:${left.path}`, conflictingScope: `${right.access}:${right.kind}:${right.path}` })));
}
export async function findTeamScopeBlockers(cwd: string, scope: TeamScope, attempts: readonly TeamAttempt[], options: { excludeAttemptId?: string } = {}): Promise<TeamScopeBlocker[]> {
  const candidate = await normalizeTeamScope(cwd, scope);
  const blockers: TeamScopeBlocker[] = [];
  for (const attempt of attempts) {
    if (!attempt.scopeHeld || attempt.id === options.excludeAttemptId) continue;
    let held: NormalizedTeamScope;
    try {
      // Persisted canonical snapshot prevents a symlink retarget from silently moving a lease.
      held = attempt.scopeSnapshot?.scope ?? await normalizeTeamScope(cwd, attempt.contract.scope);
      if (held.root !== candidate.root) held = { root: candidate.root, mode: "undeclared", paths: [] };
    } catch { held = { root: candidate.root, mode: "undeclared", paths: [] }; }
    for (const conflict of compareTeamScopes(candidate, held)) blockers.push({ code: "scope_conflict", ...conflict, taskId: attempt.taskId, agentId: attempt.agentId, attemptId: attempt.id, process: attempt.process, exitConfirmedAt: attempt.exitConfirmedAt, action: attempt.process === "exit_unknown" ? "reconcile" : "conflict", message: `Scope held by task ${attempt.taskId}, agent ${attempt.agentId ?? "unassigned"}, attempt ${attempt.id}; process=${attempt.process}; confirmedExit=${attempt.exitConfirmedAt ?? "none"}` });
  }
  return blockers;
}

export interface TeamSnapshotOptions {
  previousSnapshot?: TeamWorkspaceSnapshot;
  maxFiles?: number;
  maxBytes?: number;
  maxFileBytes?: number;
  /** Inject an existing read-only Git workspace adapter. */
  git?: (cwd: string, args: string[]) => Promise<string>;
}
const bounded = (n: number | undefined, fallback: number, ceiling: number) => Number.isFinite(n) && n! > 0 ? Math.min(Math.floor(n!), ceiling) : fallback;
const gitRead = async (cwd: string, args: string[]) => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)));
  const result = await promisify(execFile)("git", ["-c", "core.fsmonitor=false", "-c", "maintenance.auto=false", "-c", "gc.auto=0", ...args], { cwd, env: { ...env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" }, timeout: 5000, maxBuffer: 1024 * 1024, windowsHide: true, encoding: "utf8" });
  return result.stdout;
};
export async function captureTeamWorkspaceSnapshot(cwd: string, scope: TeamScope, options: TeamSnapshotOptions = {}): Promise<TeamWorkspaceSnapshot> {
  const normalized = await normalizeTeamScope(cwd, scope), root = await fs.realpath(cwd);
  const maxFiles = bounded(options.maxFiles, 512, 4096), maxBytes = bounded(options.maxBytes, 16 * 1024 * 1024, 64 * 1024 * 1024), maxFileBytes = bounded(options.maxFileBytes, 2 * 1024 * 1024, 8 * 1024 * 1024);
  const snapshot: TeamWorkspaceSnapshot = { version: 1, root: normalized.root, capturedAt: Date.now(), scope: normalized, source: "selected", files: [], enumerationComplete: true, coverage: "selected-only", unverifiable: [] };
  const candidates = new Set<string>();
  const add = (p: string) => { if (candidates.size >= maxFiles && !candidates.has(p)) { snapshot.enumerationComplete = false; return false; } candidates.add(p); return true; };
  if (options.previousSnapshot?.root === normalized.root) {
    for (const file of options.previousSnapshot.files.slice(0, maxFiles)) {
      const validated = normalizeTeamScopeLexically(root, { mode: "read", paths: [{ path: file.path, kind: "file" }] }).paths[0].path;
      add(validated);
    }
    if (options.previousSnapshot.files.length > maxFiles) snapshot.enumerationComplete = false;
  }
  try {
    const raw = await (options.git ?? gitRead)(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."]);
    if (Buffer.byteLength(raw) > 1024 * 1024 || raw && !raw.endsWith("\0")) throw Error("Incomplete Git listing");
    for (const p of raw.split("\0").filter(Boolean)) { const value = normalizeTeamScopeLexically(root, { mode: "read", paths: [{ path: p, kind: "file" }] }).paths[0].path; if (!add(value)) break; }
    snapshot.source = "git"; snapshot.coverage = "git-tracked-and-untracked-nonignored-plus-selected";
    snapshot.unverifiable.push("Git excludes ignored files outside selected scope; submodule contents and transient/reverted edits are not proven.");
  } catch { snapshot.unverifiable.push("Git enumeration unavailable; changes outside selected paths are unverifiable."); }
  let visited = 0;
  const walk = async (relative: string): Promise<void> => {
    if (++visited > maxFiles * 2) { snapshot.enumerationComplete = false; return; }
    const lexical = await fs.lstat(path.resolve(root, relative)).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return undefined; throw e; });
    if (lexical?.isSymbolicLink()) { add(relative); return; }
    const target = await safeTarget(root, relative);
    const stat = await fs.lstat(target).catch((e: NodeJS.ErrnoException) => { if (e.code === "ENOENT") return undefined; throw e; });
    if (!stat || !stat.isDirectory()) { add(relative); return; }
    const directory = await fs.opendir(target);
    for await (const entry of directory) {
      if (entry.name === ".git") continue;
      if (visited >= maxFiles * 2 || candidates.size >= maxFiles) { snapshot.enumerationComplete = false; break; }
      const child = relative === "." ? entry.name : `${relative}/${entry.name}`;
      if (entry.isSymbolicLink()) { add(child); continue; }
      await walk(child);
    }
  };
  for (const entry of normalized.paths) { try { await walk(entry.path); } catch { snapshot.enumerationComplete = false; snapshot.unverifiable.push(`Cannot enumerate ${entry.path}`); } }
  let bytes = 0;
  for (const relative of [...candidates].sort()) {
    const record: TeamWorkspaceFile = { path: relative, state: "unverifiable" };
    snapshot.files.push(record);
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      const target = await safeTarget(root, relative), before = await fs.lstat(target);
      if (!before.isFile()) throw Error("Not a regular file (directory/submodule/symlink)");
      if (before.size > maxFileBytes || bytes + before.size > maxBytes) throw Error("Snapshot byte bound exceeded");
      handle = await fs.open(target, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK));
      const opened = await handle.stat();
      if (!opened.isFile() || before.dev !== opened.dev || before.ino !== opened.ino || opened.size > maxFileBytes) throw Error("File changed before read");
      const buffer = Buffer.alloc(Math.min(opened.size + 1, maxFileBytes + 1));
      let length = 0;
      while (length < buffer.length) { const read = await handle.read(buffer, length, buffer.length - length, null); if (!read.bytesRead) break; length += read.bytesRead; }
      bytes += length;
      const after = await handle.stat(), current = await fs.stat(target);
      if (length !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs || current.ino !== opened.ino || current.dev !== opened.dev || current.mtimeMs !== opened.mtimeMs || current.ctimeMs !== opened.ctimeMs || bytes > maxBytes || await safeTarget(root, relative) !== target || await fs.realpath(cwd) !== root) throw Error("File changed during snapshot");
      Object.assign(record, { state: "observed", size: length, mode: opened.mode, sha256: createHash("sha256").update(buffer.subarray(0, length)).digest("hex") });
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") record.state = "missing"; else record.reason = error instanceof Error ? error.message : "Read failed"; }
    finally { await handle?.close(); }
  }
  if (!snapshot.enumerationComplete) snapshot.unverifiable.push("Snapshot enumeration limit or path failure; absent entries cannot establish additions/deletions.");
  return snapshot;
}
export function buildTeamChangeManifest(before: TeamWorkspaceSnapshot, after: TeamWorkspaceSnapshot): TeamChangeManifest {
  const manifest: TeamChangeManifest = { version: 1, root: before.root, beforeAt: before.capturedAt, afterAt: after.capturedAt, declared: before.scope, observed: [], added: [], modified: [], deleted: [], drift: [], unverifiable: [...new Set([...before.unverifiable, ...after.unverifiable])], attribution: "workspace-observation" };
  if (before.root !== after.root || JSON.stringify(before.scope) !== JSON.stringify(after.scope) || before.coverage !== after.coverage) { manifest.unverifiable.push("Snapshot workspace, scope, or coverage changed; comparison cannot establish changes."); return manifest; }
  const left = new Map(before.files.map(f => [f.path, f])), right = new Map(after.files.map(f => [f.path, f]));
  for (const p of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    const a = left.get(p), b = right.get(p);
    if (a?.state === "unverifiable" || b?.state === "unverifiable" || !a && !before.enumerationComplete || !b && !after.enumerationComplete) { manifest.unverifiable.push(`${p}: ${a?.reason ?? b?.reason ?? "incomplete enumeration"}`); continue; }
    const selected = before.scope.paths.some(entry => overlaps(entry, { path: p, kind: "file", access: "read" }));
    // Git absence can mean ignored/untracked/index changes, not file deletion.
    if ((!a || !b) && before.source === "git" && !selected) { manifest.unverifiable.push(`${p}: Git listing absence is not proof of filesystem absence`); continue; }
    const existsA = a?.state === "observed", existsB = b?.state === "observed";
    const change = !existsA && existsB ? "added" : existsA && !existsB ? "deleted" : existsA && existsB && (a.sha256 !== b.sha256 || a.mode !== b.mode) ? "modified" : undefined;
    if (!change) continue;
    const declared = before.scope.mode === "write" && before.scope.paths.some(entry => entry.access === "write" && overlaps(entry, { path: p, kind: "file", access: "write" }));
    manifest.observed.push({ path: p, change, declaration: declared ? "declared" : "undeclared", beforeSha256: a?.sha256, afterSha256: b?.sha256 });
    manifest[change].push(p);
    if (!declared) manifest.drift.push(p);
  }
  return manifest;
}
