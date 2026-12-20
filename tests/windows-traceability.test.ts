import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { WindowsTraceability } from "../src/main/windows-traceability";
import type { WindowsWorkItemView } from "../src/shared/windows-workbench";
import { windowsWorkExecutionContent } from "../src/shared/windows-workbench";
import { workbenchFingerprint as hash } from "../src/main/windows-workbench-store";
import { atomicWrite } from "../src/core/store";
import { itemContent, projectContent, workbenchScheduler } from "./windows-workbench-fixture";
import { WindowsWorkbench } from "../src/main/windows-workbench";
import { verifyDelivery } from "../src/core/delivery";
let root: string, cwd: string, view: WindowsWorkItemView, clock: number;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-traceability-")); cwd = path.join(root, "project"); await fs.mkdir(cwd); const projectId = randomUUID(); clock = 1000; view = { project: { ...projectContent(cwd), id: projectId, revision: 1, createdAt: 1, updatedAt: 1 }, item: { ...itemContent(projectId, 2), id: randomUUID(), revision: 1, createdAt: 1, updatedAt: 1, runs: [], reviews: [], decisions: [] }, runs: [] }; view.item.steps[0].criteria = [{ id: randomUUID(), kind: "delivery", text: "The exact result file exists", required: true, deliveryCheck: { kind: "file", path: "result.txt", label: "Result", minBytes: 1 } }]; });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
const service = (options: Partial<ConstructorParameters<typeof WindowsTraceability>[0]> = {}) => new WindowsTraceability({ root: path.join(root, "data"), item: async () => structuredClone(view), now: () => clock, ...options });
const scope = () => ({ itemId: view.item.id });
const mapping = (revision = 0) => ({ ...scope(), requestId: randomUUID(), expectedRevision: revision, planFingerprint: hash(windowsWorkExecutionContent(view.item)), links: [{ criterionId: view.item.criteria[0].id, stepIds: [view.item.steps[0].id] }] });
it("separates responsibility, human acceptance and current file evidence instead of inventing proof from task completion", async () => {
  const s = service(), first = await s.inspectTrace(scope()); expect(first.rows).toHaveLength(2); expect(first.gaps.some(gap => gap.code === "unmapped")).toBe(true); expect(first.rows[1].finding?.code).toBe("missing"); expect(first.rows.every(row => row.human === "unverified")).toBe(true);
  await s.saveMap(mapping()); await fs.writeFile(path.join(cwd, "result.txt"), "real output"); const after = await s.inspectTrace(scope()); expect(after.rows[0].ownerIds).toEqual([view.item.steps[0].id]); expect(after.rows[1].finding?.status).toBe("passed"); expect(after.gaps).toEqual([expect.objectContaining({ code: "unverified" })]); expect(after.orphanStepIds).toEqual([view.item.steps[1].id]);
});
it("rejects cross-plan criterion and stage identities and retains an old mapping as historical evidence", async () => {
  const s = service(); await expect(s.saveMap({ ...mapping(), links: [{ criterionId: randomUUID(), stepIds: [] }] })).rejects.toThrow("本版"); await expect(s.saveMap({ ...mapping(), links: [{ criterionId: view.item.criteria[0].id, stepIds: [randomUUID()] }] })).rejects.toThrow("本版");
  await s.saveMap(mapping()); view.item.steps[0].prompt += " a changed contract"; const report = await s.inspectTrace(scope()); expect(report.mappingCurrent).toBe(false); expect(report.rows[0].ownerIds).toEqual([]); expect((await s.read(scope())).mappings).toHaveLength(1);
});
it("preserves exact mapping replay after restart and does not invalidate responsibility for priority-only changes", async () => {
  const s = service(), command = mapping(), saved = await s.saveMap(command); view.item.priority = "high"; expect((await service().saveMap(command)).mapping?.id).toBe(saved.mapping!.id); expect((await service().inspectTrace(scope())).mappingCurrent).toBe(true); await expect(s.saveMap({ ...command, links: [] })).rejects.toThrow("编号");
});
it("rechecks actual files before committing an audit and preserves a fixed historical record after later changes", async () => {
  const s = service(); await s.saveMap(mapping()); await fs.writeFile(path.join(cwd, "result.txt"), "first"); const report = await s.inspectTrace(scope()), command = { requestId: randomUUID(), expectedRevision: 1, reportId: report.id, note: "Coverage inspected; human acceptance remains open" };
  await fs.writeFile(path.join(cwd, "result.txt"), "second"); await expect(s.audit(command)).rejects.toThrow("已变化"); const current = await s.inspectTrace(scope()), valid = { ...command, reportId: current.id }, audit = await s.audit(valid);
  await fs.writeFile(path.join(cwd, "result.txt"), "third"); expect((await service().audit(valid))?.id).toBe(audit!.id); expect((await service().read(scope())).audits[0].report.rows[1].finding?.sha256).toBe(current.rows[1].finding?.sha256); expect(JSON.parse((await s.export({ id: audit!.id })).content).audit.note).toContain("human acceptance");
});
it("refuses audit of an old responsibility mapping after a replacement was explicitly saved", async () => {
  const s = service(); await s.saveMap(mapping()); const report = await s.inspectTrace(scope()); await s.saveMap({ ...mapping(1), links: [{ criterionId: view.item.criteria[0].id, stepIds: [view.item.steps[1].id] }] }); await expect(s.audit({ requestId: randomUUID(), expectedRevision: 2, reportId: report.id, note: "old mapping" })).rejects.toThrow("已变化");
});
it("uses a project lease, releases it after verification and detects work changes while reading", async () => {
  const release = vi.fn(), s = service({ acquireLease: async () => { view.item.brief += " revised during lease"; return release; } }); await expect(s.inspectTrace(scope())).rejects.toThrow("核对期间"); expect(release).toHaveBeenCalledOnce();
  const blocked = service({ acquireLease: async () => { throw Error("active worker"); } }); await expect(blocked.inspectTrace(scope())).rejects.toThrow("active worker");
});
it("reports an empty acceptance contract honestly and expires old inspections", async () => {
  view.item.criteria = []; view.item.steps[0].criteria = []; const s = service(), report = await s.inspectTrace(scope()); expect(report.gaps[0].code).toBe("empty"); clock += 600001; await expect(s.audit({ requestId: randomUUID(), expectedRevision: 0, reportId: report.id, note: "too late" })).rejects.toThrow("过期");
});
it("reconciles committed write failures and rejects a modified immutable audit", async () => {
  const s = service({ write: async (file, data) => { await atomicWrite(file, data); if (file.endsWith("windows-traceability.json")) throw Error("lost ack"); } }); await s.saveMap(mapping()); const report = await s.inspectTrace(scope()); await s.audit({ requestId: randomUUID(), expectedRevision: 1, reportId: report.id, note: "proof retained" });
  const file = path.join(root, "data/windows-traceability.json"), state = JSON.parse(await fs.readFile(file, "utf8")); state.audits[0].report.rows[0].human = "accepted"; await fs.writeFile(file, JSON.stringify(state)); await expect(service().read(scope())).rejects.toThrow("原文件已保留");
});
it("marks accepted goal bytes and completed-stage bytes stale even when the current file still passes its predicate", async () => {
  const fixture = await workbenchScheduler(path.join(root, "core")), wb = new WindowsWorkbench({ root: path.join(root, "work"), scheduler: fixture.scheduler, platform: "win32" });
  try {
    await wb.load(); const project = await wb.projectCreate({ requestId: randomUUID(), expectedRevision: 0, project: projectContent(cwd) }), content = itemContent(project.id);
    const criterion = { id: randomUUID(), kind: "delivery" as const, text: "A real result exists", required: true, deliveryCheck: { kind: "file" as const, path: "result.txt", label: "Result", minBytes: 1 } };
    content.criteria = [criterion]; content.steps[0].criteria = [{ ...criterion, id: randomUUID() }];
    const item = await wb.create({ requestId: randomUUID(), expectedRevision: 1, item: content }); let work = await wb.prepareRun({ requestId: randomUUID(), expectedRevision: item.revision, id: item.id });
    await fs.writeFile(path.join(cwd, "result.txt"), "first"); const job = fixture.store.data.jobs.find(value => value.id === work.item.runs[0].jobs[0].jobId)!; job.state = "completed"; delete job.stopIntent;
    job.delivery!.reports.push(await verifyDelivery(cwd, job.delivery!.checks, { revision: job.delivery!.revision, source: "manual" })); work = await wb.item(item.id);
    work = await wb.review({ id: item.id, runId: work.runs[0].runId, requestId: randomUUID(), expectedRevision: work.item.revision, outcome: "accept", note: "Accepted these exact bytes", criteria: [{ criterionId: criterion.id, outcome: "accepted" }], evidenceFingerprint: work.runs[0].evidenceFingerprint });
    const trace = service({ item: id => wb.item(id), acquireLease: (cwd, owner) => fixture.scheduler.acquireWindowsProjectLease(cwd, owner) }), target = { itemId: item.id, runId: work.runs[0].runId };
    expect((await trace.inspectTrace(target)).rows[0].human).toBe("accepted");
    await fs.utimes(path.join(cwd, "result.txt"), new Date(), new Date(Date.now() + 1000)); expect((await trace.inspectTrace(target)).rows[0].human).toBe("accepted");
    await fs.writeFile(path.join(cwd, "result.txt"), "later"); const changed = await trace.inspectTrace(target);
    expect(changed.rows.every(row => row.finding?.status === "passed")).toBe(true); expect(changed.rows.every(row => row.findingChanged)).toBe(true); expect(changed.rows[0].human).toBe("stale"); expect(changed.gaps.filter(gap => gap.code === "stale")).toHaveLength(2);
  } finally { await wb.shutdown(); await fixture.close(); }
});
it("serializes responsibility changes with inspection so a displayed report belongs to one saved mapping", async () => {
  let releaseRead!: () => void; const paused = new Promise<void>(resolve => { releaseRead = resolve; }); let inspecting = false;
  const s = service({ acquireLease: async () => { inspecting = true; await paused; return () => {}; } }); await s.saveMap(mapping());
  const inspection = s.inspectTrace(scope()); await vi.waitFor(() => expect(inspecting).toBe(true));
  const edit = s.saveMap({ ...mapping(1), links: [{ criterionId: view.item.criteria[0].id, stepIds: [view.item.steps[1].id] }] }); releaseRead();
  const report = await inspection; await edit; expect(report.rows[0].ownerIds).toEqual([view.item.steps[0].id]); expect((await s.inspectTrace(scope())).rows[0].ownerIds).toEqual([view.item.steps[1].id]);
});
