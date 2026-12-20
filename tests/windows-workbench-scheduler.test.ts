import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { planBinding, planInput, waitFor, workbenchScheduler } from "./windows-workbench-fixture";

let root: string, fixture: Awaited<ReturnType<typeof workbenchScheduler>>;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-workbench-dag-")); fixture = await workbenchScheduler(root); });
afterEach(async () => { vi.restoreAllMocks(); await fixture.close(); await fs.rm(root, { recursive: true, force: true }); });
const admit = (graph: number[][], binding = planBinding(graph.length), requestId = randomUUID()) => fixture.scheduler.addWindowsPlan(requestId, "Reviewed goal", graph.map((_, index) => ({ ...planInput(root), title: `Stage ${index + 1}` })), graph, binding);

describe("atomic Windows plan admission and authoritative gates", () => {
  it("admits a diamond graph atomically and never dispatches any stage before explicit start", async () => {
    const graph = [[], [0], [0], [1, 2]], jobs = await admit(graph);
    expect(jobs.map(job => job.state)).toEqual(["paused", "paused", "paused", "paused"]);
    expect(jobs.map(job => job.dependsOn)).toEqual([[], [jobs[0].id], [jobs[0].id], [jobs[1].id, jobs[2].id]]);
    fixture.scheduler.runtimeReady = () => true; await fixture.tick(); expect(fixture.workers).toHaveLength(0);
    for (const job of jobs) await expect(fixture.scheduler.control(job.id, "resume")).rejects.toThrow("尚未开始");
    const disk = JSON.parse(await fs.readFile(path.join(root, "state.json"), "utf8")); expect(disk.jobs).toHaveLength(4); expect(disk.jobs.every((job: any) => !job.windowsPlan.released)).toBe(true);
  });
  it("deduplicates overlapping requests, rejects graph substitution and preserves a later pause", async () => {
    const graph = [[], [0], []], binding = planBinding(3), requestId = randomUUID();
    const [first, second] = await Promise.all([admit(graph, binding, requestId), admit(graph, binding, requestId)]);
    expect(first.map(job => job.id)).toEqual(second.map(job => job.id)); expect(fixture.store.data.jobs).toHaveLength(3);
    await expect(admit([[], [], [1]], binding, requestId)).rejects.toThrow("冻结输入");
    await fixture.scheduler.releaseWindowsPlan(requestId, randomUUID()); await fixture.scheduler.pauseWindowsPlan(requestId, randomUUID());
    expect((await admit(graph, binding, requestId)).every(job => job.state === "paused")).toBe(true);
  });
  it("rejects cycles and duplicate references before publishing jobs or journals", async () => {
    await expect(admit([[1], [0]])).rejects.toThrow("循环"); await expect(admit([[], [0, 0]])).rejects.toThrow("不能重复");
    expect(fixture.store.data.jobs).toHaveLength(0); await expect(fs.stat(path.join(root, "chats"))).rejects.toMatchObject({ code: "ENOENT" });
  });
  it("rolls back the entire batch when persistence fails and retries without orphan journals", async () => {
    const requestId = randomUUID(), binding = planBinding(2), save = vi.spyOn(fixture.store, "save").mockRejectedValueOnce(Error("disk full"));
    await expect(admit([[], [0]], binding, requestId)).rejects.toThrow("disk full"); expect(fixture.store.data.jobs).toHaveLength(0); expect(fixture.workers).toHaveLength(0); save.mockRestore();
    const jobs = await admit([[], [0]], binding, requestId); expect(jobs).toHaveLength(2); expect(fixture.store.data.jobs).toHaveLength(2);
    const files = await fs.readdir(path.dirname(fixture.scheduler.chats.file(jobs[0].id))); expect(files.filter(file => file.endsWith(".jsonl"))).toHaveLength(2);
  });
  it("recognizes a durable batch when the core store loses its rename acknowledgement", async () => {
    const requestId = randomUUID(), binding = planBinding(2), original = fixture.store.save.bind(fixture.store);
    const save = vi.spyOn(fixture.store, "save").mockImplementationOnce(async () => { await original(); throw Error("acknowledgement lost"); });
    const first = await admit([[], [0]], binding, requestId); save.mockRestore();
    expect((await admit([[], [0]], binding, requestId)).map(job => job.id)).toEqual(first.map(job => job.id)); expect(fixture.store.data.jobs).toHaveLength(2);
  });
  it("keeps manual gates authoritative through ordinary resume, batch resume, send and restart", async () => {
    const binding = planBinding(1); binding.gates[0] = "approval-before-start"; const requestId = randomUUID(), [job] = await admit([[]], binding, requestId);
    await fixture.scheduler.releaseWindowsPlan(requestId, randomUUID());
    await expect(fixture.scheduler.control(job.id, "resume")).rejects.toThrow("人工门禁");
    expect((await fixture.scheduler.controlMany([job.id], "resume")).results[0].ok).toBe(false);
    await fixture.scheduler.send({ id: job.id, text: "A queued follow-up is not approval", attachments: [], action: "queue" });
    fixture.scheduler.runtimeReady = () => true; await fixture.tick(); expect(fixture.workers).toHaveLength(0);
    await fixture.close(); fixture = await workbenchScheduler(root); fixture.scheduler.runtimeReady = () => true; await fixture.tick(); expect(fixture.workers).toHaveLength(0);
    expect(fixture.scheduler.operations().cards[0].gates.map(gate => gate.code)).toContain("windowsPlan");
    await expect(fixture.scheduler.control(job.id, "resume")).rejects.toThrow("人工门禁");
  });
  it("requires completed dependencies before approval and releases only the approved stage", async () => {
    const binding = planBinding(2); binding.gates[1] = "approval-before-start"; const requestId = randomUUID(), jobs = await admit([[], [0]], binding, requestId);
    await fixture.scheduler.releaseWindowsPlan(requestId, randomUUID());
    await expect(fixture.scheduler.approveWindowsPlanStep(requestId, binding.stepIds[1], randomUUID())).rejects.toThrow("前置阶段");
    fixture.scheduler.runtimeReady = () => true; await fixture.tick(); await waitFor(() => fixture.workers[0]?.started === true);
    fixture.workers[0].settle({ kind: "completed" }); await waitFor(() => fixture.store.data.jobs[0].state === "completed");
    await fixture.tick(); expect(fixture.workers).toHaveLength(1);
    const operationId = randomUUID(); await fixture.scheduler.approveWindowsPlanStep(requestId, binding.stepIds[1], operationId); await fixture.tick(); await waitFor(() => fixture.workers[1]?.started === true);
    expect(fixture.workers[1].context.job.id).toBe(jobs[1].id); await expect(fixture.scheduler.approveWindowsPlanStep(requestId, binding.stepIds[1], operationId)).resolves.toMatchObject({ id: jobs[1].id });
  });
  it("a delayed start or pause retry cannot undo a newer user control", async () => {
    const requestId = randomUUID(); await admit([[]], planBinding(1), requestId);
    const firstStart = randomUUID(), firstPause = randomUUID(), nextStart = randomUUID();
    await fixture.scheduler.releaseWindowsPlan(requestId, firstStart); await fixture.scheduler.pauseWindowsPlan(requestId, firstPause);
    await fixture.scheduler.releaseWindowsPlan(requestId, firstStart); expect(fixture.store.data.jobs[0].state).toBe("paused");
    await fixture.scheduler.releaseWindowsPlan(requestId, nextStart); await fixture.scheduler.pauseWindowsPlan(requestId, firstPause);
    expect(fixture.store.data.jobs[0].state).toBe("queued"); expect(fixture.store.data.jobs[0].windowsPlan?.released?.requestId).toBe(nextStart);
  });
  it("refuses general dependency and acceptance edits on a frozen plan", async () => {
    const jobs = await admit([[], [0]]);
    await expect(fixture.scheduler.dependencies(jobs[1].id, [])).rejects.toThrow("冻结");
    await expect(fixture.scheduler.saveDelivery(jobs[0].id, 0, [])).rejects.toThrow("冻结"); expect(fixture.store.data.jobs[1].dependsOn).toEqual([jobs[0].id]);
  });
  it("honors the frozen project concurrency limit while independent stages are ready", async () => {
    const binding = planBinding(3); binding.limit = 1; const requestId = randomUUID(); await admit([[], [], []], binding, requestId);
    await fixture.scheduler.releaseWindowsPlan(requestId, randomUUID()); fixture.scheduler.runtimeReady = () => true; await fixture.tick(); await waitFor(() => fixture.workers[0]?.started === true); await fixture.tick();
    expect(fixture.workers).toHaveLength(1); expect(fixture.scheduler.operations().cards.filter(card => card.state === "queued").every(card => card.gates.some(gate => gate.code === "projectCapacity"))).toBe(true);
    fixture.workers[0].settle({ kind: "completed" }); await (fixture.scheduler as any).currentRun; await fixture.tick(); await waitFor(() => fixture.workers[1]?.started === true); expect(fixture.workers).toHaveLength(2);
  });
});

describe("project lease for real Windows verification", () => {
  it("uses normalized Windows separators when checking project and child roots", () => {
    expect((fixture.scheduler as any).windowsPathsOverlap("C:\\project", "C:\\project\\child")).toBe(true);
    expect((fixture.scheduler as any).windowsPathsOverlap("C:\\project", "C:\\project-other")).toBe(false);
  });
  it("holds existing and later jobs in the same project, while another project keeps running", async () => {
    const project = path.join(root, "project"), other = path.join(root, "other"); await fs.mkdir(project); await fs.mkdir(other);
    const release = await fixture.scheduler.acquireWindowsProjectLease(project, randomUUID());
    const held = await fixture.scheduler.add(planInput(project)); const independent = await fixture.scheduler.add(planInput(other));
    fixture.scheduler.runtimeReady = () => true; await fixture.tick(); await waitFor(() => fixture.workers[0]?.started === true);
    expect(fixture.workers[0].context.job.id).toBe(independent.id); expect(fixture.scheduler.operations().cards.find(card => card.id === held.id)?.gates.map(gate => gate.code)).toContain("windowsVerification");
    release(); release(); await fixture.tick(); await waitFor(() => fixture.workers.some(worker => worker.context.job.id === held.id && worker.started));
  });
  it("rejects a lease while a model process owns the project and keeps unrelated leases independent", async () => {
    const project = path.join(root, "project"), other = path.join(root, "other"); await fs.mkdir(project); await fs.mkdir(other);
    fixture.scheduler.runtimeReady = () => true; const job = await fixture.scheduler.add(planInput(project)); await waitFor(() => fixture.workers[0]?.started === true);
    await expect(fixture.scheduler.acquireWindowsProjectLease(project, randomUUID())).rejects.toThrow("先停止");
    const releaseOther = await fixture.scheduler.acquireWindowsProjectLease(other, randomUUID()); releaseOther(); await fixture.scheduler.control(job.id, "pause");
    const release = await fixture.scheduler.acquireWindowsProjectLease(project, randomUUID()); release();
  });
  it("blocks symlink aliases and prevents a stale release from freeing a newer lease", async () => {
    const project = path.join(root, "project"), alias = path.join(root, "alias"); await fs.mkdir(project); await fs.symlink(project, alias, process.platform === "win32" ? "junction" : "dir");
    const owner = randomUUID(), oldRelease = await fixture.scheduler.acquireWindowsProjectLease(project, owner); oldRelease();
    const release = await fixture.scheduler.acquireWindowsProjectLease(project, owner); oldRelease();
    await fixture.scheduler.add(planInput(alias)); fixture.scheduler.runtimeReady = () => true; await fixture.tick(); expect(fixture.workers).toHaveLength(0);
    release(); await fixture.tick(); await waitFor(() => fixture.workers[0]?.started === true);
  });
  it("rechecks a later pause after asynchronous lease path inspection", async () => {
    const held = path.join(root, "held"), other = path.join(root, "other"); await fs.mkdir(held); await fs.mkdir(other);
    const release = await fixture.scheduler.acquireWindowsProjectLease(held, randomUUID()); const job = await fixture.scheduler.add(planInput(other));
    let entered!: () => void, continueRead!: () => void;
    const inspecting = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { continueRead = resolve; });
    vi.spyOn(fixture.scheduler as any, "windowsLeaseBlocked").mockImplementationOnce(async () => { entered(); await gate; return false; });
    fixture.scheduler.runtimeReady = () => true; const tick = fixture.tick(); await inspecting; await fixture.scheduler.control(job.id, "pause"); continueRead(); await tick;
    expect(fixture.workers).toHaveLength(0); expect(fixture.store.data.jobs[0].state).toBe("paused"); release();
  });
});
