import { afterEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Job } from "../src/shared/types";
import type { ContextSource } from "../src/shared/context-continuation";
import { Chats } from "../src/core/chat";
import { createTeamState } from "../src/core/team-graph";
import { continuationSources, prepareTeamContinuation, readTeamContinuation } from "../src/core/team-continuation-runtime";

const directories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) await fs.rm(directory, { recursive: true, force: true });
});
async function fixture() {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "relay-continuation-runtime-"));
  directories.push(directory);
  const cwd = path.join(directory, "workspace"), home = path.join(directory, "home");
  await fs.mkdir(cwd); await fs.mkdir(home);
  const root: Job = { id: "11111111-1111-4111-8111-111111111111", title: "Continue safely", prompt: "Inspect the selected project files",
    cwd, mode: "cli", provider: "codex", model: "fixture", effort: "medium", bucket: "codex", state: "running", rotations: 0,
    createdAt: 1, updatedAt: 1, approvalPolicy: "never", sandbox: "workspaceWrite", multiAgent: true };
  root.teamExecution = createTeamState({ id: "team", jobId: root.id, now: 1 });
  const chats = new Chats(path.join(directory, "profile"));
  await chats.append(root.id, { id: "request", role: "user", kind: "message", text: "Preserve the current constraint. ".repeat(40), at: 1 });
  return { root, cwd, home, chats };
}
const mention = (cwd: string, relative: string) => ({ type: "mention" as const, path: path.join(cwd, relative), name: relative });

describe("production continuation file selection", () => {
  it("omits sensitive attachments without opening them and keeps every context source readable", async () => {
    const f = await fixture(), secret = "private-continuation-fixture-231830";
    const sensitive = [".env", ".git/config", "auth.json"];
    await fs.mkdir(path.join(f.cwd, ".git"));
    for (const relative of sensitive) await fs.writeFile(path.join(f.cwd, relative), secret);
    await fs.writeFile(path.join(f.cwd, "safe.txt"), "Safe selected source");
    f.root.attachments = [...sensitive, "safe.txt"].map(relative => mention(f.cwd, relative));
    const opened = vi.spyOn(fs, "open"), read = vi.spyOn(fs, "readFile"), persist = vi.fn(async () => {});

    const prepared = await prepareTeamContinuation({ root: f.root, job: f.root, home: f.home, rootHome: f.home, chats: f.chats, persist });
    expect(prepared).toBeDefined();
    expect(prepared!.prompt).toContain("sensitive-file-omissions");
    expect(prepared!.prompt).toContain("contents were not read");
    expect(prepared!.prompt).toContain("Safe selected source");
    expect(prepared!.prompt).not.toContain(secret);
    expect(f.root.contextContinuation?.generated?.fingerprints["files:.env"]).toBeUndefined();
    expect(persist).toHaveBeenCalledOnce();

    for (const source of ["messages", "control", "tasks", "reports", "files"] as ContextSource[]) {
      let page = await readTeamContinuation({ root: f.root, home: f.home, chats: f.chats }, { source, characters: 256 });
      const records = [...page.records];
      while (page.nextCursor) {
        page = await readTeamContinuation({ root: f.root, home: f.home, chats: f.chats }, { source, cursor: page.nextCursor, characters: 256 });
        records.push(...page.records);
      }
      expect(JSON.stringify(records)).not.toContain(secret);
      if (source === "control") expect(records.some(record => record.id === "control:sensitive-file-omissions")).toBe(true);
      if (source === "files") expect([...new Set(records.map(record => record.id))]).toEqual(["files:safe.txt"]);
    }
    const forbidden = new Set(sensitive.map(relative => path.join(f.cwd, relative)));
    for (const [file] of [...opened.mock.calls, ...read.mock.calls]) expect(forbidden.has(String(file))).toBe(false);
  });

  it("excludes sensitive child inputs even when they are beyond the selected-file limit", async () => {
    const f = await fixture(), child: Job = { ...f.root, id: "22222222-2222-4222-8222-222222222222", teamExecution: undefined };
    const safePaths = Array.from({ length: 61 }, (_, index) => `safe-${index}.txt`);
    for (const relative of safePaths) await fs.writeFile(path.join(f.cwd, relative), "Safe input");
    await fs.writeFile(path.join(f.cwd, ".env"), "private-child-continuation-fixture");
    f.root.teamExecution!.tasks.push({ id: "inspect", currentRevision: 1, state: "ready", attempts: [], claims: [], acceptances: [], blockers: [], createdAt: 1, updatedAt: 1,
      revisions: [{ id: "inspect", revision: 1, objective: "Inspect selected inputs", dependsOn: [], artifacts: [], conditions: [], scope: { mode: "read", paths: [] },
        inputs: [...safePaths, ".env"].map(relative => ({ kind: "file", id: relative, path: relative })) }] });
    f.root.subagentTeam = { version: 1, sequence: 0, messages: [], agents: [{ id: child.id, requestId: "request", fingerprint: "fixture", name: "Inspector",
      status: "running", resume: false, job: child, teamTask: { taskId: "inspect", revision: 1, attemptId: "attempt" } }] };
    const opened = vi.spyOn(fs, "open"), sources = await continuationSources(f.root, child, f.home, f.chats);
    expect(sources.selectedFiles).toHaveLength(61);
    expect(sources.selectedFiles?.some(file => file.path === ".env")).toBe(false);
    expect(sources.selectedFiles?.find(file => file.path === "safe-60.txt")?.text).toContain("selected-file limit is 60");
    const persist = vi.fn(async () => {});
    const prepared = await prepareTeamContinuation({ root: f.root, job: child, home: path.join(f.home, "child"), rootHome: f.home, chats: f.chats, persist });
    expect(prepared!.prompt).not.toContain("private-child-continuation-fixture");
    await prepared!.confirm("native-child");
    expect(child.contextContinuation?.confirmed?.target.nativeSessionId).toBe("native-child");
    expect(persist).toHaveBeenCalledTimes(2);
    expect(opened.mock.calls.some(([file]) => String(file) === path.join(f.cwd, ".env"))).toBe(false);
  });

  it("keeps ordinary legacy conversations out of continuation journal and file reads", async () => {
    const f = await fixture(); f.root.teamExecution = undefined;
    f.root.attachments = [mention(f.cwd, ".env")];
    const opened = vi.spyOn(fs, "open"), persist = vi.fn(async () => {});
    expect(await prepareTeamContinuation({ root: f.root, job: f.root, home: f.home, rootHome: f.home, chats: f.chats, persist })).toBeUndefined();
    expect(opened).not.toHaveBeenCalled(); expect(persist).not.toHaveBeenCalled();
  });

  it("also omits an innocuous selected alias that resolves into sensitive metadata", async () => {
    const f = await fixture(), secret = "private-aliased-continuation-fixture";
    await fs.mkdir(path.join(f.cwd, ".aws"));
    await fs.writeFile(path.join(f.cwd, ".aws", "settings.txt"), secret);
    await fs.symlink(path.join(f.cwd, ".aws"), path.join(f.cwd, "selected"), "junction");
    f.root.attachments = [mention(f.cwd, "selected/settings.txt")];
    const opened = vi.spyOn(fs, "open");
    const prepared = await prepareTeamContinuation({ root: f.root, job: f.root, home: f.home, rootHome: f.home, chats: f.chats, persist: async () => {} });
    expect(prepared!.prompt).toContain("sensitive-file-omissions");
    expect(prepared!.prompt).not.toContain(secret);
    expect(f.root.contextContinuation?.generated?.fingerprints["files:selected/settings.txt"]).toBeUndefined();
    const files = await readTeamContinuation({ root: f.root, home: f.home, chats: f.chats }, { source: "files" });
    expect(files.records).toEqual([]);
    expect(opened.mock.calls.some(([file]) => String(file) === path.join(f.cwd, ".aws", "settings.txt"))).toBe(false);
  });
});
