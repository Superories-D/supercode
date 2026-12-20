import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { WindowsRoutines } from "../src/main/windows-routines";
import { WindowsPlaybooks } from "../src/main/windows-playbooks";
import { WindowsWorkbench } from "../src/main/windows-workbench";
import { atomicWrite } from "../src/core/store";
import { windowsWorkItemCreateSchema } from "../src/shared/windows-workbench";
import { nextRoutineAt, type RoutineInput } from "../src/shared/windows-routines";
import { workbenchScheduler, projectContent, itemContent } from "./windows-workbench-fixture";

let root: string, now: number, fixture: Awaited<ReturnType<typeof workbenchScheduler>>, workbench: WindowsWorkbench, playbooks: WindowsPlaybooks, projectId: string, playbookId: string;
let services: WindowsRoutines[];
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-routines-")); now = Date.UTC(2026, 1, 5, 10); services = [];
  fixture = await workbenchScheduler(root); workbench = new WindowsWorkbench({ root, scheduler: fixture.scheduler, platform: "win32" }); await workbench.load();
  projectId = (await workbench.projectCreate({ requestId: randomUUID(), expectedRevision: 0, project: projectContent(root) })).id;
  const item = await workbench.create({ requestId: randomUUID(), expectedRevision: 1, item: itemContent(projectId, 2) });
  playbooks = new WindowsPlaybooks({ root, workbench: adapter() });
  playbookId = (await playbooks.save({ revision: 0, requestId: randomUUID(), source: { itemId: item.id, expectedRevision: item.revision }, name: "Repeat a reviewed result", description: "Each occurrence is independently accepted", parameters: [] })).id;
});
afterEach(async () => { for (const service of services) await service.shutdown(); await workbench.shutdown(); await fixture.close(); await fs.rm(root, { recursive: true, force: true }); });
function adapter() {
  return { read: () => workbench.read(), item: (id: string) => workbench.item(id), create: (value: unknown) => workbench.create(value), prepareRun: (value: unknown) => workbench.prepareRun(value), startRun: (value: unknown) => workbench.startRun(value),
    lookupCreation: async (value: unknown) => { await workbench.read(); const receipt = workbench.store.receipt("item.create", windowsWorkItemCreateSchema.parse(value)); return receipt ? (await workbench.item(receipt.targetId)).item : undefined; } };
}
function service(extra: Partial<ConstructorParameters<typeof WindowsRoutines>[0]> = {}) { const value = new WindowsRoutines({ root, workbench: adapter(), playbooks, now: () => now, ...extra }); services.push(value); return value; }
function input(patch: Partial<RoutineInput> = {}): RoutineInput { return { name: "Daily delivery review", projectId, playbookId, playbookVersion: 1, values: {}, cadence: { kind: "interval", minutes: 60 }, mode: "prepare", enabled: true, latePolicy: "skip", maxLateMinutes: 30, overlap: "acceptance", acknowledgeAutomaticExecution: false, ...patch }; }
async function save(s: WindowsRoutines, patch: Partial<RoutineInput> = {}) { const preview = await s.preview({ input: input(patch) }); return s.save({ previewId: preview.id, requestId: randomUUID(), expectedRevision: (await s.read()).revision }); }
it("previews the exact project and immutable playbook version before saving, without creating a job", async () => {
  const s = service(), preview = await s.preview({ input: input() });
  expect(preview.configuration.item.steps).toHaveLength(2); expect(preview.nextOccurrences).toHaveLength(5); expect(fixture.store.data.jobs).toHaveLength(0);
  const command = { previewId: preview.id, requestId: randomUUID(), expectedRevision: 0 }, routine = await s.save(command);
  expect((await s.save(command)).id).toBe(routine.id); expect((await service().read()).routines[0].versions[0]).toEqual(preview.configuration);
  await expect(s.preview({ input: input({ mode: "execute" }) })).rejects.toThrow("明确确认");
});
it("creates one independent frozen prepared goal at the due time and retains paused jobs across reload", async () => {
  const s = service(), routine = await save(s); now += 3600_000; await s.tick();
  let state = await s.read(), occurrence = state.occurrences[0];
  expect(occurrence.phase).toBe("prepared"); expect(occurrence.runId).toBeTruthy(); expect(fixture.store.data.jobs).toHaveLength(2);
  expect(fixture.store.data.jobs.every(job => job.state === "paused")).toBe(true);
  expect((await workbench.item(occurrence.workId!)).item.runs[0].frozen.item.title).toBe("Ship a reviewed result");
  await service().tick(); state = await s.read(); expect(state.occurrences).toHaveLength(1);
  now += 3600_000; await s.tick(); expect((await s.read()).routines[0].lastIssue).toContain("上一项目标");
  expect((await s.read()).occurrences).toHaveLength(1); expect(routine.id).toBe(occurrence.routineId);
});
it("preserves admission identity when a response is lost after both stores have committed", async () => {
  const api = adapter(), original = api.create;
  api.create = async value => { await original(value); throw Error("IPC response lost"); };
  const s = service({ workbench: api, write: async (file, value) => { await atomicWrite(file, value); throw Error("write acknowledgement lost"); } });
  await save(s); now += 3600_000; await s.tick();
  const occurrence = (await s.read()).occurrences[0]; expect(occurrence.phase).toBe("prepared");
  expect((await workbench.read()).items).toHaveLength(2); expect(fixture.store.data.jobs).toHaveLength(2);
  await service().tick(); expect(fixture.store.data.jobs).toHaveLength(2);
});
it("keeps a failed occurrence visible, retries the same command, and recovers a global creation conflict without duplicating work", async () => {
  const api = adapter(), create = api.create; let fail = true;
  api.create = async value => { if (fail) throw Error("disk unavailable"); return create(value); };
  const s = service({ workbench: api }); await save(s); now += 3600_000; await s.tick();
  const first = (await s.read()).occurrences[0]; expect(first.phase).toBe("attention"); expect((await workbench.read()).items).toHaveLength(1);
  const workspace = await workbench.read(); await workbench.create({ requestId: randomUUID(), expectedRevision: workspace.revision, item: itemContent(projectId) }); fail = false;
  const retried = await s.retry({ id: first.id, expectedRevision: (await s.read()).revision, allowExecution: false });
  expect(retried.phase).toBe("prepared"); expect(retried.create!.requestId).toBe(first.create!.requestId); expect((await workbench.read()).items).toHaveLength(3);
});
it("skips an overdue occurrence under skip policy and coalesces offline time into one occurrence under latest policy", async () => {
  const s = service(); await save(s); now += 10 * 3600_000; await s.tick();
  expect((await s.read()).occurrences[0].phase).toBe("skipped"); expect(fixture.store.data.jobs).toHaveLength(0);
  const preview = await s.preview({ id: (await s.read()).routines[0].id, input: input({ latePolicy: "latest" }) });
  await s.save({ previewId: preview.id, requestId: randomUUID(), expectedRevision: (await s.read()).revision }); now += 10 * 3600_000; await s.tick();
  const state = await s.read(); expect(state.occurrences).toHaveLength(2); expect(state.occurrences[1].coalesced).toBe(true); expect(fixture.store.data.jobs).toHaveLength(2);
});
it("does not adopt changed project permissions or an edited configuration without a new preview", async () => {
  const s = service(); await save(s); const project = (await workbench.read()).projects[0];
  await workbench.projectPatch({ id: project.id, requestId: randomUUID(), expectedRevision: project.revision, patch: { instructions: "New operating agreement" } });
  now += 3600_000; await s.tick(); expect((await s.read()).routines[0].lastIssue).toContain("项目约定已变化"); expect(fixture.store.data.jobs).toHaveLength(0);
});
it("shows automatic execution explicitly, honors stage gates, and never reruns an acknowledged started occurrence", async () => {
  const s = service(); fixture.scheduler.runtimeReady = () => true;
  const routine = await save(s, { mode: "execute", acknowledgeAutomaticExecution: true });
  const preview = await s.previewRun({ id: routine.id }), command = { previewId: preview.id, requestId: randomUUID(), expectedRevision: (await s.read()).revision, allowExecution: true };
  const occurrence = await s.run(command); expect(occurrence.phase).toBe("started"); expect((await s.run(command)).id).toBe(occurrence.id);
  expect(fixture.store.data.jobs).toHaveLength(2); expect((await workbench.read()).items).toHaveLength(2);
});
it("pausing before a delayed create returns prevents a late automatic prepare or start", async () => {
  const api = adapter(), create = api.create; let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let entered = false;
  api.create = async value => { entered = true; await held; return create(value); };
  const s = service({ workbench: api }); const routine = await save(s, { mode: "execute", acknowledgeAutomaticExecution: true }); const revision = (await s.read()).revision;
  now += 3600_000; const tick = s.tick(); await vi.waitFor(() => expect(entered).toBe(true));
  const pause = s.control({ id: routine.id, requestId: randomUUID(), expectedRevision: revision, enabled: false }).catch(error => error); release(); await tick; await pause;
  expect(fixture.store.data.jobs).toHaveLength(0); expect((await s.read()).occurrences[0].phase).toBe("attention");
});
it("hands a failed occurrence to the original goal after authoritative reconciliation without stopping or restarting it", async () => {
  const api = adapter(); api.prepareRun = async () => { throw Error("prepare temporarily unavailable"); };
  const s = service({ workbench: api }); await save(s); now += 3600_000; await s.tick();
  const occurrence = (await s.read()).occurrences[0]; expect(occurrence.workId).toBeTruthy();
  const command = { id: occurrence.id, requestId: randomUUID(), expectedRevision: (await s.read()).revision, note: "Continue this occurrence from its original goal." };
  const result = await s.resolve(command); expect(result.phase).toBe("handed-off"); expect(result.workId).toBe(occurrence.workId); expect((await s.resolve(command)).id).toBe(result.id);
  expect(fixture.store.data.jobs).toHaveLength(0);
});
it("never replaces a damaged routine ledger with a fresh empty schedule", async () => {
  await fs.writeFile(path.join(root, "windows-routines.json"), "{broken"); const s = service();
  await expect(s.read()).rejects.toThrow("原文件已保留"); expect(await fs.readFile(path.join(root, "windows-routines.json"), "utf8")).toBe("{broken");
});
it("manual occurrences cannot bypass an unresolved prior creation whose work link is still unknown", async () => {
  const api = adapter(), create = api.create; api.create = async value => { await create(value); throw Error("lost create response"); }; api.lookupCreation = async () => { throw Error("authoritative receipt temporarily unavailable"); };
  const s = service({ workbench: api }), routine = await save(s); now += 3600_000; await s.tick();
  const state = await s.read(); expect(state.occurrences[0].phase).toBe("attention"); expect(state.occurrences[0].workId).toBeUndefined();
  const preview = await s.previewRun({ id: routine.id }); expect(preview.blockers.join(" ")).toContain("待核对");
  await expect(s.run({ previewId: preview.id, requestId: randomUUID(), expectedRevision: state.revision, allowExecution: false })).rejects.toThrow("待核对");
  expect((await workbench.read()).items).toHaveLength(2);
});
it("does not automatically prepare or execute a goal edited between admission and plan preparation", async () => {
  const api = adapter(), create = api.create;
  api.create = async value => { const item = await create(value); await workbench.patch({ id: item.id, requestId: randomUUID(), expectedRevision: item.revision, patch: { brief: "Changed after routine preview" } }); return item; };
  const s = service({ workbench: api }); await save(s, { mode: "execute", acknowledgeAutomaticExecution: true }); now += 3600_000; await s.tick();
  expect((await s.read()).occurrences[0].issue).toContain("已保存内容发生变化"); expect(fixture.store.data.jobs).toHaveLength(0);
});
it("replaying an old acknowledged pause cannot interrupt a newer enabled occurrence", async () => {
  const api = adapter(), create = api.create; let release!: () => void, entered = false; const held = new Promise<void>(resolve => { release = resolve; });
  api.create = async value => { entered = true; await held; return create(value); };
  const s = service({ workbench: api }); fixture.scheduler.runtimeReady = () => true;
  const routine = await save(s, { mode: "execute", acknowledgeAutomaticExecution: true });
  const pause = { id: routine.id, requestId: randomUUID(), expectedRevision: (await s.read()).revision, enabled: false };
  await s.control(pause); await s.control({ id: routine.id, requestId: randomUUID(), expectedRevision: (await s.read()).revision, enabled: true });
  now += 3600_000; const tick = s.tick(); await vi.waitFor(() => expect(entered).toBe(true));
  const replay = s.control(pause); release(); await tick; await replay;
  expect((await s.read()).routines[0].enabled).toBe(true); expect((await s.read()).occurrences[0].phase).toBe("started");
});
it("calculates explicit-zone schedules across DST gaps, repeated hours and a different host zone", () => {
  const spring = { kind: "daily" as const, hour: 2, minute: 30, zone: "America/New_York" };
  expect(new Date(nextRoutineAt(spring, Date.parse("2026-03-08T00:00:00Z"))).toISOString()).toBe("2026-03-09T06:30:00.000Z");
  const autumn = { kind: "daily" as const, hour: 1, minute: 30, zone: "America/New_York" };
  expect(new Date(nextRoutineAt(autumn, Date.parse("2026-11-01T00:00:00Z"))).toISOString()).toBe("2026-11-01T05:30:00.000Z");
  expect(new Date(nextRoutineAt(autumn, Date.parse("2026-11-01T05:45:00Z"))).toISOString()).toBe("2026-11-02T06:30:00.000Z");
  expect(new Date(nextRoutineAt({ kind: "weekly", hour: 9, minute: 0, zone: "Asia/Shanghai", weekday: 1 }, Date.parse("2026-11-05T00:00:00Z"))).toISOString()).toBe("2026-11-09T01:00:00.000Z");
});

it("exports the selected project's exact configurations and occurrence identities without altering retention", async () => {
  const s = service(); await save(s); now += 3600_000; await s.tick(); const before = await s.read();
  const document = await s.exportHistory({ projectId }); const content = JSON.parse(document.content);
  expect(content.routines).toEqual(before.routines); expect(content.occurrences).toEqual(before.occurrences);
  expect(content.sourceRevision).toBe(before.revision); expect((await s.read()).revision).toBe(before.revision);
  expect(JSON.parse((await s.exportHistory({ projectId: randomUUID() })).content).occurrences).toEqual([]);
  const { createHash } = await import("node:crypto"); expect(createHash("sha256").update(document.content).digest("hex")).toBe(document.sha256);
});
