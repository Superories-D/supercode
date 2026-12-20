import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { WindowsWorkbench } from "../src/main/windows-workbench";
import type { WindowsWorkItemView, WindowsProjectProfile, WindowsWorkItemContent } from "../src/shared/windows-workbench";
import { itemContent, projectContent, workbenchScheduler } from "./windows-workbench-fixture";

let root: string, project: WindowsProjectProfile, service: WindowsWorkbench, fixture: Awaited<ReturnType<typeof workbenchScheduler>>;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-workbench-flow-")); fixture = await workbenchScheduler(root);
  service = new WindowsWorkbench({ root, platform: "win32", scheduler: fixture.scheduler }); await service.load();
  project = await service.projectCreate({ requestId: randomUUID(), expectedRevision: (await service.read()).revision, project: projectContent(root) });
});
afterEach(async () => { vi.restoreAllMocks(); await service.shutdown(); await fixture.close(); await fs.rm(root, { recursive: true, force: true }); });
const create = (content: WindowsWorkItemContent = itemContent(project.id)) => service.create({ requestId: randomUUID(), expectedRevision: service.store.read().revision, item: content });
async function prepared(content = itemContent(project.id)) {
  const item = await create(content); return service.prepareRun({ requestId: randomUUID(), expectedRevision: item.revision, id: item.id });
}
const command = (view: WindowsWorkItemView, runIndex = 0) => ({ requestId: randomUUID(), expectedRevision: view.item.revision, id: view.item.id, runId: view.item.runs[runIndex].id });
function complete(view: WindowsWorkItemView, indices = view.item.runs[0].jobs.map((_, index) => index)) {
  for (const index of indices) { const job = fixture.store.data.jobs.find(job => job.id === view.item.runs[0].jobs[index].jobId)!; job.state = "completed"; delete job.stopIntent; }
}
function reviewInput(view: WindowsWorkItemView, stepId?: string) {
  const run = view.item.runs[0], criteria = stepId ? run.frozen.item.steps.find(step => step.id === stepId)!.criteria : run.frozen.item.criteria;
  return { ...command(view), ...(stepId ? { stepId } : {}), outcome: "accept" as const, note: "Reviewed the actual delivered workflow", criteria: criteria.map(criterion => ({ criterionId: criterion.id, outcome: "accepted" as const })), evidenceFingerprint: stepId ? view.runs[0].jobs.find(job => job.stepId === stepId)!.evidenceFingerprint : view.runs[0].evidenceFingerprint };
}

describe("project → goal → durable plan → review", () => {
  it("freezes instructions, context, permissions and graph without executing work", async () => {
    const packId = randomUUID(), context = vi.fn(async () => "Frozen reference material");
    service = new WindowsWorkbench({ root, platform: "win32", scheduler: fixture.scheduler, resolveContext: context }); await service.load();
    const content = itemContent(project.id, 3); content.contextPackIds = [packId]; content.steps[2].dependsOn = [content.steps[0].id, content.steps[1].id]; content.steps[0].access = "readOnly";
    const view = await prepared(content), run = view.item.runs[0];
    expect(run.frozen.context.prompt).toBe("Frozen reference material"); expect(run.frozen.dependencies).toEqual([[], [], [0, 1]]); expect(run.frozen.inputs[0].sandbox).toBe("readOnly");
    expect(run.frozen.inputs[0].prompt).toContain(project.instructions); expect(run.jobs).toHaveLength(3); expect(fixture.workers).toHaveLength(0); expect(view.runs[0].state).toBe("ready");
    await service.patch({ requestId: randomUUID(), expectedRevision: view.item.revision, id: view.item.id, patch: { brief: "A different future approach", contextPackIds: [] } });
    const after = await service.item(view.item.id); expect(after.item.runs[0].frozen.item.brief).toBe(content.brief); expect(after.item.runs[0].frozen.context.prompt).toBe("Frozen reference material");
  });
  it("recovers the same paused batch after the workbench binding write fails", async () => {
    const context = vi.fn(async () => "Original context"); service = new WindowsWorkbench({ root, platform: "win32", scheduler: fixture.scheduler, resolveContext: context }); await service.load();
    const content = itemContent(project.id); content.contextPackIds = [randomUUID()]; const item = await create(content), request = { requestId: randomUUID(), expectedRevision: item.revision, id: item.id };
    const fail = vi.spyOn(service.store, "bindRunJobs").mockRejectedValueOnce(Error("workbench disk unavailable"));
    await expect(service.prepareRun(request)).rejects.toThrow("workbench disk"); const jobId = fixture.store.data.jobs[0].id; expect(fixture.store.data.jobs[0].state).toBe("paused"); expect((await service.item(item.id)).runs[0].state).toBe("admitting"); fail.mockRestore();
    context.mockResolvedValue("Changed context must not enter a retry"); const recovered = await service.prepareRun(request);
    expect(recovered.item.runs[0].jobs[0].jobId).toBe(jobId); expect(recovered.item.runs[0].frozen.context.prompt).toBe("Original context"); expect(context).toHaveBeenCalledTimes(1); expect(fixture.store.data.jobs).toHaveLength(1);
  });
  it("reconciles a durable admission intent across a complete service and scheduler restart", async () => {
    const item = await create(), request = { requestId: randomUUID(), expectedRevision: item.revision, id: item.id };
    const fault = vi.spyOn(fixture.scheduler, "addWindowsPlan").mockRejectedValueOnce(Error("core storage unavailable")); await expect(service.prepareRun(request)).rejects.toThrow("core storage"); fault.mockRestore();
    const frozen = (await service.item(item.id)).item.runs[0].frozen; await service.shutdown(); await fixture.close();
    fixture = await workbenchScheduler(root); service = new WindowsWorkbench({ root, platform: "win32", scheduler: fixture.scheduler }); await service.load();
    const view = await service.item(item.id); expect(view.runs[0].state).toBe("ready"); expect(view.item.runs[0].frozen).toEqual(frozen); expect(fixture.store.data.jobs).toHaveLength(1); expect(fixture.workers).toHaveLength(0);
    expect((await service.prepareRun(request)).item.runs[0].jobs).toEqual(view.item.runs[0].jobs);
  });
  it("retains a valid draft when combined instructions exceed the real single-turn input limit", async () => {
    service = new WindowsWorkbench({ root, platform: "win32", scheduler: fixture.scheduler, resolveContext: async () => "C".repeat(65000) }); await service.load();
    const content = itemContent(project.id); content.contextPackIds = [randomUUID()]; content.steps[0].prompt = "S".repeat(48000); const item = await create(content);
    await expect(service.prepareRun({ requestId: randomUUID(), expectedRevision: item.revision, id: item.id })).rejects.toThrow("100000");
    expect((await service.item(item.id)).item.steps[0].prompt).toHaveLength(48000); expect((await service.item(item.id)).item.runs).toEqual([]); expect(fixture.store.data.jobs).toEqual([]);
  });
  it("rejects write stages inside a read-only project before admitting any task", async () => {
    project = await service.projectPatch({ requestId: randomUUID(), expectedRevision: project.revision, id: project.id, patch: { defaults: { ...project.defaults, sandbox: "readOnly" } } });
    const item = await create(); await expect(service.prepareRun({ requestId: randomUUID(), expectedRevision: item.revision, id: item.id })).rejects.toThrow("只读限制"); expect(fixture.store.data.jobs).toHaveLength(0);
  });
  it("checks the previewed project revision inside serialized admission, after an intervening profile edit", async () => {
    const item = await create(), expectedProjectRevision = project.revision;
    const changed = service.projectPatch({ requestId: randomUUID(), expectedRevision: project.revision, id: project.id, patch: { instructions: "New instructions must receive a new preview" } });
    const admission = service.prepareRun({ requestId: randomUUID(), expectedRevision: item.revision, expectedProjectRevision, id: item.id });
    await changed; await expect(admission).rejects.toThrow("项目约定已变化");
    expect((await service.item(item.id)).item.runs).toEqual([]); expect(fixture.store.data.jobs).toEqual([]);
  });
  it("replays an accepted preparation with its original project freeze after a later profile change", async () => {
    const item = await create(), request = { requestId: randomUUID(), expectedRevision: item.revision, expectedProjectRevision: project.revision, id: item.id };
    const first = await service.prepareRun(request);
    await service.projectPatch({ requestId: randomUUID(), expectedRevision: project.revision, id: project.id, patch: { instructions: "Future work only" } });
    const replay = await service.prepareRun(request);
    expect(replay.item.runs[0].frozen).toEqual(first.item.runs[0].frozen); expect(replay.item.runs[0].frozen.project.revision).toBe(project.revision); expect(fixture.store.data.jobs).toHaveLength(1);
  });
  it("retries lost start acknowledgements without replaying a newer pause", async () => {
    let view = await prepared(); fixture.scheduler.runtimeReady = () => true; const start = command(view);
    const release = fixture.scheduler.releaseWindowsPlan.bind(fixture.scheduler); const fault = vi.spyOn(fixture.scheduler, "releaseWindowsPlan").mockImplementationOnce(async (...args) => { await release(...args); throw Error("response lost"); });
    await expect(service.startRun(start)).rejects.toThrow("response lost"); fault.mockRestore(); view = await service.item(view.item.id); const pause = command(view); view = await service.pauseRun(pause);
    expect((await service.startRun(start)).runs[0].state).toBe("paused"); expect(fixture.store.data.jobs[0].windowsPlan?.released).toBeUndefined();
  });
  it("does not deliver an older start intent after a newer pause when the original command never reached Scheduler", async () => {
    let view = await prepared(); fixture.scheduler.runtimeReady = () => true; const start = command(view);
    const fault = vi.spyOn(fixture.scheduler, "releaseWindowsPlan").mockRejectedValueOnce(Error("delivery interrupted"));
    await expect(service.startRun(start)).rejects.toThrow("delivery interrupted"); fault.mockRestore(); view = await service.item(view.item.id);
    view = await service.pauseRun(command(view)); expect((await service.startRun(start)).runs[0].state).toBe("paused"); expect(fixture.store.data.jobs[0].windowsPlan?.released).toBeUndefined();
  });
  it("a later general task pause makes an undelivered start require fresh confirmation", async () => {
    let view = await prepared(); fixture.scheduler.runtimeReady = () => true; const start = command(view);
    const fault = vi.spyOn(fixture.scheduler, "releaseWindowsPlan").mockRejectedValueOnce(Error("delivery interrupted")); await expect(service.startRun(start)).rejects.toThrow("interrupted"); fault.mockRestore();
    await fixture.scheduler.control(view.item.runs[0].jobs[0].jobId, "pause"); await expect(service.startRun(start)).rejects.toThrow("任务控制已变化");
    view = await service.item(view.item.id); view = await service.startRun(command(view)); expect(view.runs[0].state).toBe("active");
  });
  it("reissues a failed gate decision after a later pause without allowing the stale approval to win", async () => {
    const content = itemContent(project.id); content.steps[0].gate = "approval-before-start"; let view = await prepared(content); fixture.scheduler.runtimeReady = () => true; view = await service.startRun(command(view));
    const approve = { ...command(view), stepId: content.steps[0].id, note: "Approve this stage" }, fault = vi.spyOn(fixture.scheduler, "approveWindowsPlanStep").mockRejectedValueOnce(Error("delivery interrupted"));
    await expect(service.approveGate(approve)).rejects.toThrow("interrupted"); fault.mockRestore(); await fixture.scheduler.control(view.item.runs[0].jobs[0].jobId, "pause");
    await expect(service.approveGate(approve)).rejects.toThrow("阶段控制已变化"); view = await service.item(view.item.id);
    const latest = { ...command(view), stepId: content.steps[0].id, note: "Reviewed the later pause and approved again" }; view = await service.approveGate(latest);
    expect(view.item.runs[0].gateApprovals).toHaveLength(2); await service.approveGate(approve); expect(fixture.store.data.jobs[0].windowsPlan?.approved?.requestId).toBe(latest.requestId);
  });
  it("archives only quiet goals, closes their generic resume gates and preserves the historical run", async () => {
    let view = await prepared(); fixture.scheduler.runtimeReady = () => true; view = await service.startRun(command(view));
    await expect(service.archive({ requestId: randomUUID(), expectedRevision: view.item.revision, id: view.item.id, archived: true })).rejects.toThrow("先暂停");
    await fixture.scheduler.control(view.item.runs[0].jobs[0].jobId, "pause"); const archived = await service.archive({ requestId: randomUUID(), expectedRevision: view.item.revision, id: view.item.id, archived: true });
    await expect(fixture.scheduler.control(archived.runs[0].jobs[0].jobId, "resume")).rejects.toThrow("尚未开始"); expect(archived.runs[0].frozen).toEqual(view.item.runs[0].frozen); expect((await service.item(archived.id)).runs[0].allowed.start).toBe(false);
  });
  it("does not let a stale archive request change execution gates", async () => {
    let view = await prepared(); fixture.scheduler.runtimeReady = () => true; view = await service.startRun(command(view)); await fixture.scheduler.control(view.item.runs[0].jobs[0].jobId, "pause");
    await expect(service.archive({ requestId: randomUUID(), expectedRevision: view.item.revision - 1, id: view.item.id, archived: true })).rejects.toThrow("版本"); expect(fixture.store.data.jobs[0].windowsPlan?.released).toBeDefined();
  });
  it("relocates the project for future plans while preserving historical runtime paths", async () => {
    const view = await prepared(), destination = path.join(root, "new-location"); await fs.mkdir(destination);
    const moved = await service.projectRelocate({ requestId: randomUUID(), expectedRevision: project.revision, id: project.id, cwd: destination }); expect(moved.cwd).toBe(destination);
    const after = await service.item(view.item.id); expect(after.project.cwd).toBe(destination); expect(after.item.runs[0].frozen.project.cwd).toBe(root);
    const next = await service.prepareRun({ requestId: randomUUID(), expectedRevision: after.item.revision, id: after.item.id }); expect(next.item.runs[1].frozen.inputs[0].cwd).toBe(destination);
  });
});

describe("human acceptance binds actual task and artifact evidence", () => {
  it("keeps completed work awaiting review, then preserves an explicit acceptance and decision record", async () => {
    let view = await prepared(); complete(view); view = await service.item(view.item.id); expect(view.runs[0].state).toBe("awaiting-review");
    const request = reviewInput(view); view = await service.review(request); expect(view.runs[0].state).toBe("accepted"); expect(view.item.reviews).toHaveLength(1);
    expect((await service.review(request)).item.reviews).toHaveLength(1);
    const decision = await service.decision({ requestId: randomUUID(), expectedRevision: view.item.revision, id: view.item.id, runId: view.item.runs[0].id, title: "Why this approach", detail: "The acceptance criteria were reviewed against delivered output." }); expect(decision.decisions).toHaveLength(1);
    fixture.store.data.jobs[0].state = "queued"; expect((await service.item(view.item.id)).runs[0].state).not.toBe("accepted");
  });
  it("requires stage-level human criteria and preserves an accepted stage while later stages finish", async () => {
    const content = itemContent(project.id, 2); content.steps[0].criteria = [{ id: randomUUID(), kind: "manual", text: "Review the initial design", required: true }];
    let view = await prepared(content); complete(view, [0]); view = await service.item(view.item.id);
    const stepId = view.item.runs[0].frozen.item.steps[0].id; view = await service.review(reviewInput(view, stepId)); const stageFingerprint = view.item.reviews[0].evidenceFingerprint;
    complete(view, [1]); view = await service.item(view.item.id); expect(view.runs[0].jobs[0].evidenceFingerprint).toBe(stageFingerprint);
    view = await service.review(reviewInput(view)); expect(view.runs[0].state).toBe("accepted");
    fixture.store.data.jobs[0].queueRevision = 2; view = await service.item(view.item.id); await expect(service.review(reviewInput(view))).rejects.toThrow("人工验收条件");
  });
  it("cannot accept the full goal by silently skipping mandatory manual stage review", async () => {
    const content = itemContent(project.id); content.steps[0].criteria = [{ id: randomUUID(), kind: "manual", text: "Approve UX behavior", required: true }];
    let view = await prepared(content); complete(view); view = await service.item(view.item.id); await expect(service.review(reviewInput(view))).rejects.toThrow("人工验收条件"); expect((await service.item(view.item.id)).item.reviews).toHaveLength(0);
  });
  it("detects changed artifacts after a passing stage report and invalidates the old evidence", async () => {
    const content = itemContent(project.id); content.steps[0].criteria = [{ id: randomUUID(), kind: "delivery", text: "A real result exists", required: true, deliveryCheck: { kind: "file", path: "result.txt", label: "Result", minBytes: 1 } }];
    let view = await prepared(content); complete(view); await fs.writeFile(path.join(root, "result.txt"), "original"); await fixture.scheduler.checkDelivery(view.item.runs[0].jobs[0].jobId); view = await service.item(view.item.id);
    await fs.writeFile(path.join(root, "result.txt"), "changed after report"); await expect(service.review(reviewInput(view))).rejects.toThrow("交付文件已变化");
    expect(fixture.store.data.jobs[0].delivery?.staleEvidence).toBeDefined(); expect(fixture.store.data.jobs[0].state).toBe("needs_attention"); expect((await service.item(view.item.id)).item.reviews).toHaveLength(0);
  });
  it("checks objective-level file criteria against the completed whole DAG without inventing a stage", async () => {
    const content = itemContent(project.id, 2); content.criteria = [{ id: randomUUID(), kind: "delivery", text: "Combined result is ready", required: true, deliveryCheck: { kind: "contains", path: "combined.txt", label: "Combined artifact", text: "accepted" } }];
    let view = await prepared(content); expect(fixture.store.data.jobs.every(job => !job.delivery?.checks.length)).toBe(true); complete(view); view = await service.item(view.item.id);
    await expect(service.review(reviewInput(view))).rejects.toThrow("文件检查未通过"); await fs.writeFile(path.join(root, "combined.txt"), "accepted combined output");
    view = await service.review(reviewInput(view)); expect(view.item.reviews[0].deliveryEvidence?.status).toBe("passed"); expect(view.item.reviews[0].deliveryEvidence?.findings[0].sha256).toMatch(/^[a-f0-9]{64}$/); expect(view.runs[0].state).toBe("accepted");
  });
  it("validates actual external verification identity before persisting an acceptance", async () => {
    let allowed = false; const validator = vi.fn(async () => { if (!allowed) throw Error("verification stale"); });
    service = new WindowsWorkbench({ root, platform: "win32", scheduler: fixture.scheduler, validateReviewEvidence: validator }); await service.load();
    let view = await prepared(); complete(view); view = await service.item(view.item.id); const evidence = { id: randomUUID(), sha256: "a".repeat(64) }, request = { ...reviewInput(view), verificationEvidence: [evidence] };
    await expect(service.review(request)).rejects.toThrow("verification stale"); expect((await service.item(view.item.id)).item.reviews).toHaveLength(0);
    allowed = true; view = await service.review(request); expect(view.item.reviews[0].verificationEvidence).toEqual([evidence]); expect(validator).toHaveBeenLastCalledWith(expect.objectContaining({ id: request.runId }), [evidence]);
  });
  it("rejects stale review snapshots and forged criterion identities without recording a decision", async () => {
    let view = await prepared(); complete(view); view = await service.item(view.item.id); const input = reviewInput(view);
    fixture.store.data.jobs[0].queueRevision = 1; await expect(service.review(input)).rejects.toThrow("证据已变化");
    view = await service.item(view.item.id); await expect(service.review({ ...reviewInput(view), criteria: [{ criterionId: randomUUID(), outcome: "accepted" }] })).rejects.toThrow("审阅条件"); expect((await service.item(view.item.id)).item.reviews).toHaveLength(0);
  });
  it("does not review artifacts while another verification owns the same project", async () => {
    let view = await prepared(); complete(view); view = await service.item(view.item.id);
    const request = reviewInput(view), release = await fixture.scheduler.acquireWindowsProjectLease(root, request.requestId);
    await expect(service.review(request)).rejects.toThrow("已有真实验证");
    expect(fixture.scheduler.operations().cards[0].gates.some(gate => gate.code === "windowsVerification")).toBe(true);
    release(); view = await service.review(request); expect(view.runs[0].state).toBe("accepted");
  });
});
