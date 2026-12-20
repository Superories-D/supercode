import { describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeTeamScopeLexically, normalizeTeamScope, compareTeamScopes, findTeamScopeBlockers, captureTeamWorkspaceSnapshot, buildTeamChangeManifest } from "../src/core/team-scope";
import type { TeamAttempt, TeamScope } from "../src/shared/team-execution";
import type { TeamWorkspaceSnapshot } from "../src/shared/team-scope";
const scope = (mode: "read" | "write", p: string, kind: "file" | "directory" = "file"): TeamScope => ({ mode, paths: [{ path: p, kind }] });
const fixture = async (run: (root: string) => Promise<void>) => { const root = await fs.mkdtemp(path.join(os.tmpdir(), "team-scope-")); try { await run(root); } finally { await fs.rm(root, { recursive: true, force: true }); } };
const noGit = async (): Promise<string> => { throw Error("not git"); };

describe("team scope normalization and leases", () => {
  it("folds Windows casing/separators and respects directory boundaries", () => {
    const a = normalizeTeamScopeLexically("C:\\Repo", scope("write", "SRC", "directory"));
    const b = normalizeTeamScopeLexically("c:/repo", scope("read", "src\\a.ts"));
    expect(compareTeamScopes(a, b)).toHaveLength(1);
    expect(compareTeamScopes(a, normalizeTeamScopeLexically("c:/repo", scope("write", "src-other/a.ts")))).toEqual([]);
  });
  it("allows read/read, blocks read/write, and gives undeclared exclusive workspace", () => {
    const a = normalizeTeamScopeLexically("/repo", scope("read", "src", "directory"));
    expect(compareTeamScopes(a, normalizeTeamScopeLexically("/repo", scope("read", "src/a")))).toEqual([]);
    expect(compareTeamScopes(a, normalizeTeamScopeLexically("/repo", scope("write", "src/a")))).toHaveLength(1);
    expect(compareTeamScopes(a, normalizeTeamScopeLexically("/repo", { mode: "undeclared" }))).toHaveLength(1);
  });
  it("validates traversal, sibling roots, Windows aliases and metadata", () => {
    for (const p of ["../out", "src/../out", "/repo-other/a", ".git/config"]) expect(() => normalizeTeamScopeLexically("/repo", scope("write", p))).toThrow();
    for (const p of ["C:/repo2/a", "a:stream", "a. ", "D:/x"]) expect(() => normalizeTeamScopeLexically("C:/repo", scope("write", p))).toThrow();
  });
  it("supports missing targets and rejects escaping and dangling symlinks", async () => fixture(async root => {
    expect((await normalizeTeamScope(root, scope("write", "new/file"))).paths[0].path).toBe("new/file");
    await fs.symlink(os.tmpdir(), path.join(root, "escape"), "junction");
    await expect(normalizeTeamScope(root, scope("write", "escape/new"))).rejects.toThrow();
    await fs.symlink(path.join(root, "missing"), path.join(root, "dangling"), "junction");
    await expect(normalizeTeamScope(root, scope("write", "dangling/new"))).rejects.toThrow();
  }));
  it("keeps the persisted canonical lease after a symlink is retargeted", async () => fixture(async root => {
    await fs.mkdir(path.join(root, "one")); await fs.mkdir(path.join(root, "two"));
    await fs.symlink(path.join(root, "one"), path.join(root, "alias"), "junction");
    const declaration = scope("write", "alias", "directory");
    const snapshot = await captureTeamWorkspaceSnapshot(root, declaration, { git: noGit });
    await fs.unlink(path.join(root, "alias")); await fs.symlink(path.join(root, "two"), path.join(root, "alias"), "junction");
    const attempt = { id: "held", taskId: "task", contract: { scope: declaration }, process: "exit_unknown", scopeHeld: true, scopeSnapshot: snapshot } as TeamAttempt;
    expect(await findTeamScopeBlockers(root, scope("write", "one/new"), [attempt])).toHaveLength(1);
    expect(await findTeamScopeBlockers(root, scope("write", "two/new"), [attempt])).toEqual([]);
  }));
  it("uses held lease regardless of native/business status and reports exact identity", async () => fixture(async root => {
    const attempt = { id: "attempt-1", taskId: "task-1", agentId: "agent-1", contract: { scope: scope("write", "a") }, process: "exit_unknown", status: "failed", scopeHeld: true } as TeamAttempt;
    const blockers = await findTeamScopeBlockers(root, scope("read", "a"), [attempt]);
    expect(blockers[0]).toMatchObject({ taskId: "task-1", agentId: "agent-1", attemptId: "attempt-1", process: "exit_unknown", action: "reconcile", conflictingScope: "write:file:a" });
    attempt.process = "exited"; attempt.exitConfirmedAt = 10;
    expect(await findTeamScopeBlockers(root, scope("read", "a"), [attempt])).toHaveLength(1);
    attempt.scopeHeld = false;
    expect(await findTeamScopeBlockers(root, scope("read", "a"), [attempt])).toEqual([]);
  }));
});

describe("bounded snapshot manifests", () => {
  it("observes add/modify/delete with explicit declared and read-only drift", async () => fixture(async root => {
    await fs.writeFile(path.join(root, "a"), "before"); await fs.writeFile(path.join(root, "gone"), "delete");
    const declaration: TeamScope = { mode: "write", paths: [{ path: "a", kind: "file" }, { path: "new", kind: "file" }], readPaths: [{ path: "gone", kind: "file" }] };
    const before = await captureTeamWorkspaceSnapshot(root, declaration, { git: noGit });
    await fs.writeFile(path.join(root, "a"), "after"); await fs.unlink(path.join(root, "gone")); await fs.writeFile(path.join(root, "new"), "new");
    const after = await captureTeamWorkspaceSnapshot(root, declaration, { git: noGit, previousSnapshot: before });
    const manifest = buildTeamChangeManifest(before, after);
    expect(manifest.added).toEqual(["new"]); expect(manifest.modified).toEqual(["a"]); expect(manifest.deleted).toEqual(["gone"]); expect(manifest.drift).toEqual(["gone"]);
    expect(manifest.attribution).toBe("workspace-observation");
  }));
  it("marks oversized files, incomplete enumeration and non-Git undeclared coverage unverifiable", async () => fixture(async root => {
    await fs.writeFile(path.join(root, "big"), "oversized");
    const shot = await captureTeamWorkspaceSnapshot(root, scope("read", "big"), { git: noGit, maxFileBytes: 1 });
    expect(shot.files[0].state).toBe("unverifiable");
    const empty = await captureTeamWorkspaceSnapshot(root, { mode: "undeclared" }, { git: noGit });
    expect(empty.files).toEqual([]); expect(empty.unverifiable.length).toBeGreaterThan(0);
  }));
  it("marks bounded enumeration incomplete and never invents deletions", async () => fixture(async root => {
    await fs.writeFile(path.join(root, "a"), "a"); await fs.writeFile(path.join(root, "b"), "b");
    const declaration = scope("write", ".", "directory");
    const before = await captureTeamWorkspaceSnapshot(root, declaration, { git: noGit });
    const after = await captureTeamWorkspaceSnapshot(root, declaration, { git: noGit, maxFiles: 1 });
    expect(after.enumerationComplete).toBe(false);
    expect(buildTeamChangeManifest(before, after).deleted).toEqual([]);
  }));
  it("does not turn Git ignored/index omissions into deletion proof", () => {
    const before: TeamWorkspaceSnapshot = { version: 1, root: "/repo", capturedAt: 1, scope: { root: "/repo", mode: "undeclared", paths: [] }, source: "git", coverage: "git-tracked-and-untracked-nonignored-plus-selected", enumerationComplete: true, unverifiable: [], files: [{ path: "a", state: "observed", sha256: "one" }] };
    const after = { ...before, capturedAt: 2, files: [] };
    expect(buildTeamChangeManifest(before, after).deleted).toEqual([]);
    expect(buildTeamChangeManifest(before, after).unverifiable).toContain("a: Git listing absence is not proof of filesystem absence");
    expect(buildTeamChangeManifest(before, { ...after, files: [{ path: "a", state: "missing" }] }).deleted).toEqual(["a"]);
  });
  it("reports modifications even when Git status would remain unchanged", async () => fixture(async root => {
    await fs.writeFile(path.join(root, "a"), "dirty-one");
    const options = { git: async () => "a\0" };
    const before = await captureTeamWorkspaceSnapshot(root, scope("write", "a"), options);
    await fs.writeFile(path.join(root, "a"), "dirty-two");
    const after = await captureTeamWorkspaceSnapshot(root, scope("write", "a"), options);
    expect(buildTeamChangeManifest(before, after).modified).toEqual(["a"]);
  }));
});
