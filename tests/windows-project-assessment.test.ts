import { beforeEach, afterEach, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { WindowsProjectAssessment } from "../src/main/windows-project-assessment";
import { windowsExecutionDefaultsSchema, windowsWorkItemContentSchema, type WindowsProjectProfile, type WindowsWorkItemView } from "../src/shared/windows-workbench";
import type { Snapshot } from "../src/shared/types";

let root: string, cwd: string, project: WindowsProjectProfile, snapshot: Snapshot, accepted: boolean, brief: string;
const runId = randomUUID();
const execute = promisify(execFile);
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-project-")); cwd = path.join(root, "project"); await fs.mkdir(cwd); accepted = false; brief = "Ship this project";
  project = { id: randomUUID(), revision: 1, name: "Project", cwd, description: "", instructions: "", defaults: windowsExecutionDefaultsSchema.parse({}), createdAt: 1, updatedAt: 1 };
  snapshot = { platform: "win32", version: 1, cursor: 0, jobs: [], accounts: [], approvals: [], logs: [], settings: {} } as unknown as Snapshot;
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
const workContent = () => windowsWorkItemContentSchema.parse({ projectId: project.id, title: "First goal", brief, steps: [{ id: "8c4b497c-f9f8-44ca-a37c-76ca70deab16", title: "Implement", prompt: "Do the work", access: "readOnly", gate: "automatic", dependsOn: [], criteria: [] }] });
const service = (extra: Partial<ConstructorParameters<typeof WindowsProjectAssessment>[0]> = {}) => {
  const frozen = { project: structuredClone(project), item: workContent() };
  return new WindowsProjectAssessment({ root: path.join(root, "state"), project: () => project, snapshot: () => snapshot, cliReady: () => true,
    item: async id => ({ item: { ...workContent(), id, revision: 1, runs: [{ id: runId, frozen }] }, project,
      runs: [{ runId, state: accepted ? "accepted" : "awaiting-review", blockers: [] }] }) as unknown as WindowsWorkItemView, ...extra });
};
it("inspects actual project files and Git without changing tracked content or leaving a write probe", async () => {
  await execute("git", ["init", cwd]); await fs.writeFile(path.join(cwd, "README.md"), "project\n");
  await fs.writeFile(path.join(cwd, "package.json"), JSON.stringify({ scripts: { test: "node tests.cjs", build: "node build.cjs" } }));
  await execute("git", ["-C", cwd, "add", "README.md"]);
  const s = service(), report = await s.inspect(project.id);
  expect(report.git?.staged).toBe(1); expect(report.git?.untracked).toBe(1);
  expect(report.scripts.map(s => s.name)).toEqual(["test", "build"]); expect(report.manifests).toHaveLength(2);
  expect(await fs.readFile(path.join(cwd, "README.md"), "utf8")).toBe("project\n");
  expect((await fs.readdir(cwd)).some(file => file.startsWith(".relay-write-check"))).toBe(false);
  expect(report.checks.find(c => c.id === "accounts")?.status).toBe("attention");
});
it("does not call an unfinished task completed during onboarding and persists a verified first accepted result", async () => {
  const s = service(), report = await s.inspect(project.id), firstWorkId = randomUUID();
  const ready = await s.record({ requestId: randomUUID(), revision: 0, projectId: project.id, assessmentId: report.id, firstWorkId });
  expect(ready.items[0].completedAt).toBeUndefined(); accepted = true;
  const complete = await s.record({ requestId: randomUUID(), revision: 1, projectId: project.id, assessmentId: report.id, firstWorkId });
  expect(complete.items[0].completedAt).toBeGreaterThan(0); expect((await service().read()).items[0].firstWorkId).toBe(firstWorkId);
});
it("retains the setup state when blocked, stale, or concurrently changed checks are submitted", async () => {
  let cli = false; const s = service({ cliReady: () => cli });
  const blocked = await s.inspect(project.id); await expect(s.record({ requestId: randomUUID(), revision: 0, projectId: project.id, assessmentId: blocked.id })).rejects.toThrow("阻止执行");
  cli = true; const report = await s.inspect(project.id); project.revision++;
  await expect(s.record({ requestId: randomUUID(), revision: 0, projectId: project.id, assessmentId: report.id })).rejects.toThrow("已过期");
  const latest = await s.inspect(project.id); await s.record({ requestId: randomUUID(), revision: 0, projectId: project.id, assessmentId: latest.id });
  await expect(s.record({ requestId: randomUUID(), revision: 0, projectId: project.id, assessmentId: latest.id })).rejects.toThrow("已更新");
});
it("reports an unavailable directory as blocked and leaves unrelated files untouched", async () => {
  project.cwd = path.join(root, "missing"); const report = await service().inspect(project.id);
  expect(report.checks.find(c => c.id === "directory")?.status).toBe("blocked");
  expect(report.checks.find(c => c.id === "write")?.status).toBe("unknown"); expect(report.manifests).toEqual([]);
});

it("binds completion to the accepted input and reveals a later edit as historical", async () => {
  accepted = true; const s = service(), report = await s.inspect(project.id), firstWorkId = randomUUID();
  const result = await s.record({ requestId: randomUUID(), revision: 0, projectId: project.id, assessmentId: report.id, firstWorkId });
  expect(result.items[0].completion).toBe("current"); expect(result.items[0].acceptedRunId).toBe(runId);
  brief = "A materially changed goal";
  expect((await s.read()).items[0].completion).toBe("historical");
  const updated = await s.record({ requestId: randomUUID(), revision: 1, projectId: project.id, assessmentId: report.id, firstWorkId });
  expect(updated.items[0].completedAt).toBeUndefined();
});
it("does not accept an old run after project instructions change", async () => {
  accepted = true; const s = service(); project.instructions = "Different acceptance agreement"; project.revision++;
  const report = await s.inspect(project.id), result = await s.record({ requestId: randomUUID(), revision: 0, projectId: project.id, assessmentId: report.id, firstWorkId: randomUUID() });
  expect(result.items[0].completedAt).toBeUndefined();
});
it("reconciles a committed write whose acknowledgement was lost and replays after restart", async () => {
  const { atomicWrite } = await import("../src/core/store");
  const s = service({ write: async (file, text) => { await atomicWrite(file, text); throw Error("lost acknowledgement"); } });
  const report = await s.inspect(project.id), command = { requestId: randomUUID(), revision: 0, projectId: project.id, assessmentId: report.id };
  expect((await s.record(command)).revision).toBe(1);
  expect((await service().record(command)).revision).toBe(1);
  await expect(s.record({ ...command, firstWorkId: randomUUID() })).rejects.toThrow("请求编号");
});
it("blocks stale in-memory writes if another owner changes the disk record", async () => {
  const s = service(); await s.read(); const report = await s.inspect(project.id);
  await fs.mkdir(path.join(root, "state"), { recursive: true }); await fs.writeFile(path.join(root, "state/windows-project-setup.json"), "external change");
  await expect(s.record({ requestId: randomUUID(), revision: 0, projectId: project.id, assessmentId: report.id })).rejects.toThrow("保存结果无法确认");
  expect(await fs.readFile(path.join(root, "state/windows-project-setup.json"), "utf8")).toBe("external change");
});
