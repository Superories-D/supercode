import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { WindowsBlueprints, blueprintSourceFingerprint } from "../src/main/windows-blueprints";
import { WindowsWorkbench } from "../src/main/windows-workbench";
import { WindowsProjectAssessment } from "../src/main/windows-project-assessment";
import { windowsWorkItemCreateSchema, windowsPlanDependencies, type WindowsProjectProfile } from "../src/shared/windows-workbench";
import { atomicWrite } from "../src/core/store";
import { workbenchScheduler, projectContent, itemContent } from "./windows-workbench-fixture";
let root: string, cwd: string, wb: WindowsWorkbench, project: WindowsProjectProfile, assessment: WindowsProjectAssessment, fixture: Awaited<ReturnType<typeof workbenchScheduler>>, clock: number;
const manifest = { name: "actual-project", scripts: { test: "node --test", build: "node build.cjs", lint: "node check.cjs" } };
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-blueprints-")); cwd = path.join(root, "project"); await fs.mkdir(cwd); await fs.writeFile(path.join(cwd, "package.json"), JSON.stringify(manifest)); await promisify(execFile)("git", ["-C", cwd, "init", "-q"]);
  fixture = await workbenchScheduler(path.join(root, "core")); wb = new WindowsWorkbench({ root: path.join(root, "work"), platform: "win32", scheduler: fixture.scheduler }); await wb.load(); project = await wb.projectCreate({ requestId: randomUUID(), expectedRevision: 0, project: projectContent(cwd) }); clock = 1000;
  assessment = new WindowsProjectAssessment({ root: path.join(root, "assessment"), project: id => wb.store.read().projects.find(value => value.id === id)!, snapshot: () => fixture.scheduler.snapshot(), cliReady: () => false, item: id => wb.item(id), now: () => ++clock });
});
afterEach(async () => { vi.restoreAllMocks(); await wb.shutdown(); await fixture.close(); await fs.rm(root, { recursive: true, force: true }); });
function workbench() { return { read: () => wb.read(), item: (id: string) => wb.item(id), create: (value: unknown) => wb.create(value), lookupCreation: async (value: unknown) => { await wb.read(); const receipt = wb.store.receipt("item.create", windowsWorkItemCreateSchema.parse(value)); return receipt ? (await wb.item(receipt.targetId)).item : undefined; } }; }
function service(options: Partial<ConstructorParameters<typeof WindowsBlueprints>[0]> = {}) { return new WindowsBlueprints({ root: path.join(root, "blueprints"), platform: "win32", workbench: workbench(), assessment, now: () => ++clock, acquireLease: (cwd, owner) => fixture.scheduler.acquireWindowsProjectLease(cwd, owner), ...options }); }
const input = (kind = "feature") => ({ projectId: project.id, kind, title: "A complete Windows result", outcome: "The user completes the requested workflow and can inspect failures", constraints: ["Keep existing data"], paths: kind === "inspect" ? [] : ["result/report.txt"] });
it("reads actual manifest, scripts, Git and configured access before recommending and generating a full gated DAG", async () => {
  const s = service(), inspected = await s.inspect({ projectId: project.id }); expect(inspected.source.facts.manifests.some(file => file.path === "package.json")).toBe(true); expect(inspected.source.facts.scripts).toContainEqual({ name: "build", command: "node build.cjs", source: "package.json" }); expect(inspected.source.facts.git?.untracked).toBeGreaterThan(0);
  expect(inspected.recommendations.find(value => value.kind === "feature")?.recommended).toBe(true);
  const preview = await s.preview(input()); expect(preview.item.steps).toHaveLength(5); expect(windowsPlanDependencies(preview.item.steps)).toEqual([[], [], [0, 1], [2], [3]]); expect(preview.item.steps.every(step => step.gate === "approval-before-start")).toBe(true); expect(preview.item.steps[2].criteria[0].kind).toBe("delivery"); expect(preview.item.criteria.some(criterion => criterion.kind === "delivery" && criterion.deliveryCheck.path === "result/report.txt")).toBe(true);
  expect(preview.item.steps[0].prompt).toContain('"build"'); expect(preview.notes).toContain("运行时或账户仍需检查；草稿可以先保存，真正执行时由调度器重新核对。"); expect(fixture.store.data.jobs).toHaveLength(0);
});
it("creates exactly one unexecuted goal and keeps same-request replay authoritative after newer ledger revisions", async () => {
  const s = service(), preview = await s.preview(input()), command = { previewId: preview.id, requestId: randomUUID(), expectedRevision: 0 }, result = await s.apply(command);
  expect(result.itemId).toBeTruthy(); expect((await wb.item(result.itemId!)).item.runs).toEqual([]); expect(fixture.store.data.jobs).toHaveLength(0); expect(fixture.workers).toHaveLength(0);
  expect((await service().apply(command)).itemId).toBe(result.itemId); expect((await wb.read()).items).toHaveLength(1); await expect(s.apply({ ...command, expectedRevision: 2 })).rejects.toThrow("请求编号");
  await expect(s.apply({ ...command, requestId: randomUUID(), expectedRevision: 2 })).rejects.toThrow("已提交");
});
it("keeps readonly projects on inspection plans and never promises generated files under readonly access", async () => {
  project = await wb.projectPatch({ id: project.id, requestId: randomUUID(), expectedRevision: project.revision, patch: { defaults: { sandbox: "readOnly" } } }); const s = service(), observed = await s.inspect({ projectId: project.id });
  expect(observed.recommendations.filter(value => value.available).map(value => value.kind)).toEqual(["inspect"]); await expect(s.preview(input("feature"))).rejects.toThrow("不兼容"); await expect(s.preview({ ...input("inspect"), paths: ["new.txt"] })).rejects.toThrow("不生成文件");
  const preview = await s.preview(input("inspect")); expect(preview.item.steps).toHaveLength(3); expect(preview.item.steps.every(step => step.access === "readOnly")).toBe(true); expect(preview.item.criteria.every(value => value.kind === "manual")).toBe(true);
  expect((await s.apply({ previewId: preview.id, requestId: randomUUID(), expectedRevision: 0 })).itemId).toBeTruthy(); expect(fixture.store.data.jobs).toHaveLength(0);
});
it("does not treat observation timestamps or changing account readiness as a different project source", async () => {
  const s = service(), first = await s.inspect({ projectId: project.id }); fixture.store.data.accounts.forEach(account => { account.enabled = false; }); const second = await s.inspect({ projectId: project.id });
  expect(second.source.observed).not.toEqual(first.source.observed); expect(blueprintSourceFingerprint(first.source)).toBe(blueprintSourceFingerprint(second.source));
  const preview = await s.preview(input("stabilize")); expect((await s.apply({ previewId: preview.id, requestId: randomUUID(), expectedRevision: 0 })).itemId).toBeTruthy();
});
it("rejects manifest, script or project revisions changed since preview without persisting a create intent", async () => {
  const s = service(), preview = await s.preview(input()); await fs.writeFile(path.join(cwd, "package.json"), JSON.stringify({ ...manifest, scripts: { test: "different-command" } }));
  await expect(s.apply({ previewId: preview.id, requestId: randomUUID(), expectedRevision: 0 })).rejects.toThrow("已变化"); expect((await s.read()).intents).toHaveLength(0); expect((await wb.read()).items).toHaveLength(0);
  const fresh = await s.preview(input()); await wb.projectPatch({ id: project.id, requestId: randomUUID(), expectedRevision: project.revision, patch: { instructions: "Changed project constraints" } }); await expect(s.apply({ previewId: fresh.id, requestId: randomUUID(), expectedRevision: 0 })).rejects.toThrow("已变化");
});
it("rechecks project configuration around assessment and does not freeze mixed observations", async () => {
  const inspect = vi.fn(async (id: string) => { const result = await assessment.inspect(id); await wb.projectPatch({ id: project.id, requestId: randomUUID(), expectedRevision: project.revision, patch: { instructions: "Changed while reading" } }); return result; });
  await expect(service({ assessment: { inspect } }).preview(input())).rejects.toThrow("检查期间"); expect((await wb.read()).items).toHaveLength(0);
});
it("rechecks after the durable intent write, preserves its fixed create command and allows explicit retirement", async () => {
  let changed = false; const s = service({ write: async (file, data) => { await atomicWrite(file, data); if (!changed && file.endsWith("windows-blueprints.json")) { changed = true; await fs.writeFile(path.join(cwd, "package.json"), JSON.stringify({ ...manifest, version: "changed-during-save" })); } } });
  const preview = await s.preview(input()), command = { previewId: preview.id, requestId: randomUUID(), expectedRevision: 0 }; await expect(s.apply(command)).rejects.toThrow("原起步来源已变化"); const state = await s.read(), original = structuredClone(state.intents[0].command); expect(state.intents[0].state).toBe("attention"); expect((await wb.read()).items).toHaveLength(0);
  await expect(s.retry({ intentId: preview.id, expectedRevision: state.revision })).rejects.toThrow("原起步来源已变化"); expect((await s.read()).intents[0].command).toEqual(original);
  const retired = await s.discard({ intentId: preview.id, requestId: randomUUID(), expectedRevision: (await s.read()).revision, note: "Reassess the changed project" }); expect(retired.view.intents[0].state).toBe("discarded"); await fs.writeFile(path.join(cwd, "package.json"), JSON.stringify(manifest)); expect((await s.retry({ intentId: preview.id, expectedRevision: 0 })).view.intents[0].state).toBe("discarded"); expect((await s.apply(command)).view.intents[0].state).toBe("discarded"); expect((await wb.read()).items).toHaveLength(0);
});
it("recovers a created goal from its authoritative receipt after the create response and lookup were unavailable", async () => {
  const adapter = workbench(); let created = false, unavailable = false; const create = vi.fn(async (command: unknown) => { await adapter.create(command); created = true; unavailable = true; throw Error("create acknowledgement lost"); }), lookup = vi.fn(async (command: unknown) => { if (unavailable) throw Error("authoritative receipt unavailable"); return adapter.lookupCreation(command); });
  const s = service({ workbench: { ...adapter, create, lookupCreation: lookup } }), preview = await s.preview(input()); await expect(s.apply({ previewId: preview.id, requestId: randomUUID(), expectedRevision: 0 })).rejects.toThrow("receipt unavailable"); expect(created).toBe(true); expect((await wb.read()).items).toHaveLength(1);
  await fs.writeFile(path.join(cwd, "package.json"), JSON.stringify({ completely: "different project source" })); unavailable = false; const restored = service({ workbench: { ...adapter, create, lookupCreation: lookup } }); const result = await restored.retry({ intentId: preview.id, expectedRevision: (await restored.read()).revision }); expect(result.itemId).toBe((await wb.read()).items[0].id); expect(create).toHaveBeenCalledOnce(); expect(fixture.store.data.jobs).toHaveLength(0);
});
it("retains intent recovery when recording the created binding fails, and never auto-recovers during load", async () => {
  let fail = true; const s = service({ write: async (file, data) => { if (fail && file.endsWith("windows-blueprints.json") && JSON.parse(String(data)).intents[0]?.state === "created") { fail = false; throw Error("binding disk unavailable"); } await atomicWrite(file, data); } }); const preview = await s.preview(input()); await expect(s.apply({ previewId: preview.id, requestId: randomUUID(), expectedRevision: 0 })).rejects.toThrow("binding disk");
  const adapter = workbench(), create = vi.fn(adapter.create), restored = service({ workbench: { ...adapter, create } }); await restored.load(); expect(create).not.toHaveBeenCalled(); expect((await restored.read()).intents[0].state).toBe("attention");
  const result = await restored.retry({ intentId: preview.id, expectedRevision: (await restored.read()).revision }); expect(result.itemId).toBe((await wb.read()).items[0].id); expect(create).not.toHaveBeenCalled(); expect((await wb.read()).items).toHaveLength(1);
});
it("cannot discard an unknown creation without authoritative absence and links an already-created goal instead", async () => {
  let unavailable = true; const adapter = workbench(), s = service({ workbench: { ...adapter, lookupCreation: async command => { if (unavailable) throw Error("receipt offline"); return adapter.lookupCreation(command); } } }), preview = await s.preview(input()); await expect(s.apply({ previewId: preview.id, requestId: randomUUID(), expectedRevision: 0 })).rejects.toThrow("offline");
  const state = await s.read(), pending = state.intents[0]; await expect(s.discard({ intentId: pending.id, requestId: randomUUID(), expectedRevision: state.revision, note: "Abandon" })).rejects.toThrow("offline"); expect((await s.read()).intents[0].state).toBe("attention");
  unavailable = false; const item = await wb.create(pending.command); const command = { intentId: pending.id, requestId: randomUUID(), expectedRevision: state.revision, note: "Stop retrying" }, result = await s.discard(command); expect(result.itemId).toBe(item.id); expect(result.view.intents[0].state).toBe("created"); expect((await s.discard(command)).itemId).toBe(item.id);
});
it("uses a privately owned project lease before creation and retains the intent when the project is occupied", async () => {
  const acquire = vi.fn(async (_cwd: string, _owner: string) => { throw Error("project still executing"); }), s = service({ acquireLease: acquire }), preview = await s.preview(input()); await expect(s.apply({ previewId: preview.id, requestId: randomUUID(), expectedRevision: 0 })).rejects.toThrow("still executing");
  expect(acquire).toHaveBeenCalledOnce(); expect(acquire.mock.calls[0]?.[0]).toBe(cwd); expect((await s.read()).intents[0].state).toBe("attention"); expect((await wb.read()).items).toHaveLength(0);
});
it("does not overwrite the original create payload when another goal changes the workbench revision", async () => {
  let other = false; const s = service({ write: async (file, data) => { await atomicWrite(file, data); if (!other && file.endsWith("windows-blueprints.json")) { other = true; await wb.create({ requestId: randomUUID(), expectedRevision: (await wb.read()).revision, item: itemContent(project.id) }); } } }); const preview = await s.preview(input()); await expect(s.apply({ previewId: preview.id, requestId: randomUUID(), expectedRevision: 0 })).rejects.toThrow("工作域版本");
  const state = await s.read(), command = state.intents[0].command; await expect(s.retry({ intentId: preview.id, expectedRevision: state.revision })).rejects.toThrow("工作域版本"); expect((await s.read()).intents[0].command).toEqual(command); expect((await wb.read()).items).toHaveLength(1);
});
it("validates Windows paths and preview expiry without truncating instructions or creating jobs", async () => {
  const s = service(); for (const paths of [["../outside"], ["result:stream"], ["NUL.txt"], [".env"], ["Result.txt", "result.TXT"], ["x".repeat(256)]]) await expect(async () => s.preview({ ...input(), paths })).rejects.toThrow();
  await expect(s.preview({ ...input(), paths: [] })).rejects.toThrow("至少一个"); const preview = await s.preview(input()); clock += 600001; await expect(s.apply({ previewId: preview.id, requestId: randomUUID(), expectedRevision: 0 })).rejects.toThrow("过期"); expect(fixture.store.data.jobs).toHaveLength(0);
});
it("rejects a proposal that could not fit actual Workbench execution prompts instead of silently truncating it", async () => {
  project = await wb.projectPatch({ id: project.id, requestId: randomUUID(), expectedRevision: project.revision, patch: { instructions: "P".repeat(24000) } });
  const paths = Array.from({ length: 12 }, (_, index) => `${index}/${Array.from({ length: 5 }, () => "f".repeat(190)).join("/")}`), s = service();
  await expect(s.preview({ ...input(), outcome: "O".repeat(12000), constraints: Array.from({ length: 20 }, () => "C".repeat(1000)), paths })).rejects.toThrow("执行上限"); expect((await s.read()).intents).toHaveLength(0); expect((await wb.read()).items).toHaveLength(0);
});
it("does not make release preparation available merely because the user chose that label", async () => {
  await fs.writeFile(path.join(cwd, "package.json"), JSON.stringify({ name: "no-build", scripts: { hello: "echo hello" } })); const s = service(), inspected = await s.inspect({ projectId: project.id }); expect(inspected.recommendations.find(value => value.kind === "release")?.available).toBe(false); await expect(s.preview(input("release"))).rejects.toThrow("不兼容");
});
it("reconciles an acknowledged disk write and preserves tampered plan evidence without recreating it", async () => {
  const s = service({ write: async (file, data) => { await atomicWrite(file, data); if (file.endsWith("windows-blueprints.json")) throw Error("rename acknowledgement lost"); } }), preview = await s.preview(input()); const result = await s.apply({ previewId: preview.id, requestId: randomUUID(), expectedRevision: 0 }); expect(result.itemId).toBeTruthy();
  const file = path.join(root, "blueprints/windows-blueprints.json"), saved = JSON.parse(await fs.readFile(file, "utf8")); saved.intents[0].preview.item.steps[0].prompt += " tampered"; await fs.writeFile(file, JSON.stringify(saved)); await expect(service().read()).rejects.toThrow("原文件已保留"); expect((await wb.read()).items).toHaveLength(1);
});
