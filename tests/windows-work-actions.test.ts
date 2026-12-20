import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicWrite } from "../src/core/store";
import { WindowsWorkbench } from "../src/main/windows-workbench";
import { WindowsWorkActions, type WindowsWorkActionsOptions } from "../src/main/windows-work-actions";
import type { WindowsProjectProfile, WindowsWorkItemView } from "../src/shared/windows-workbench";
import { reworkPreviewSchema, externalReviewReferenceSchema, workActionSourceSchema, type WorkActionPreview, type ProjectClosePreview } from "../src/shared/windows-work-actions";
import { itemContent, projectContent, planInput, workbenchScheduler } from "./windows-workbench-fixture";

let root: string, fixture: Awaited<ReturnType<typeof workbenchScheduler>>, workbench: WindowsWorkbench, actions: WindowsWorkActions, project: WindowsProjectProfile;
const options = (patch: Partial<WindowsWorkActionsOptions> = {}): WindowsWorkActionsOptions => ({ root, platform: "win32", workbench, jobs: () => fixture.store.data.jobs, acquireLease: (cwd, id) => fixture.scheduler.acquireWindowsProjectLease(cwd, id), ...patch });
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-work-actions-")); fixture = await workbenchScheduler(root);
  workbench = new WindowsWorkbench({ root, platform: "win32", scheduler: fixture.scheduler, withProjectOpen: (projectId, action) => actions.withProjectOpen(projectId, action) }); await workbench.load();
  actions = new WindowsWorkActions(options()); await actions.load();
  project = await workbench.projectCreate({ requestId: randomUUID(), expectedRevision: (await workbench.read()).revision, project: projectContent(root) });
});
afterEach(async () => { vi.restoreAllMocks(); await actions.shutdown(); await workbench.shutdown(); await fixture.close(); await fs.rm(root, { recursive: true, force: true }); });
async function oldJob(state: "completed" | "paused" = "completed") {
  const job = await fixture.scheduler.add(planInput(root)); job.state = state; if (state === "completed") delete job.stopIntent; else job.stopIntent = "pause"; return job;
}
const adoption = async (id: string) => actions.previewAdopt({ projectId: project.id, jobIds: [id], title: "Continue the existing work", purpose: "Inspect what is already delivered, then finish the requested change" });
const apply = (preview: WorkActionPreview) => actions.apply({ previewId: preview.id, requestId: randomUUID(), expectedRevision: preview.actionRevision });
const closeInput = (preview: ProjectClosePreview) => ({ previewId: preview.id, requestId: randomUUID(), expectedRevision: preview.actionRevision, note: "Reviewed scope and ownership at handoff", conditions: preview.blockers.filter(blocker => blocker.severity === "conditional").map(blocker => ({ blockerId: blocker.id, note: "The recipient understands this recorded limitation and will resolve it explicitly." })) });
async function goal(stages = 1) {
  const content = itemContent(project.id, stages); for (let i = 1; i < stages; i++) content.steps[i].dependsOn = [content.steps[i - 1].id];
  return workbench.create({ requestId: randomUUID(), expectedRevision: (await workbench.read()).revision, item: content });
}
async function prepared(stages = 1) { const item = await goal(stages); return workbench.prepareRun({ requestId: randomUUID(), expectedRevision: item.revision, id: item.id }); }
async function finished(view: WindowsWorkItemView, accept = false) {
  for (const link of view.item.runs[0].jobs) { const job = fixture.store.data.jobs.find(job => job.id === link.jobId)!; job.state = "completed"; delete job.stopIntent; }
  view = await workbench.item(view.item.id);
  return accept ? workbench.review({ requestId: randomUUID(), expectedRevision: view.item.revision, id: view.item.id, runId: view.item.runs[0].id, outcome: "accept", note: "Reviewed real goal outcomes", criteria: view.item.runs[0].frozen.item.criteria.map(criterion => ({ criterionId: criterion.id, outcome: "accepted" })), evidenceFingerprint: view.runs[0].evidenceFingerprint }) : view;
}

describe("existing sessions become explicit new work", () => {
  it("previews source identities and creates an unexecuted goal without inheriting completion or native permissions", async () => {
    const source = await oldJob(); source.sandbox = "dangerFullAccess";
    project = await workbench.projectPatch({ requestId: randomUUID(), expectedRevision: project.revision, id: project.id, patch: { defaults: { sandbox: "readOnly" } } });
    const preview = await adoption(source.id); expect(preview.source.jobs[0]).toMatchObject({ id: source.id, state: "completed" }); expect(preview.proposed.steps[0].access).toBe("readOnly"); expect(preview.proposed.steps[0].gate).toBe("approval-before-start");
    const result = await apply(preview); expect(result.item.runs).toEqual([]); expect(result.item.reviews).toEqual([]); expect(fixture.store.data.jobs).toHaveLength(1); expect(source.state).toBe("completed");
    expect(result.view.intents[0].source.jobs[0].id).toBe(source.id); expect(result.view.intents[0].itemId).toBe(result.item.id);
  });
  it("supports explicit omission of long source instructions without storing them behind the preview", async () => {
    const source = await oldJob(); source.prompt = "private-source-instruction".repeat(3000);
    await expect(adoption(source.id)).rejects.toThrow("取消包含原始说明");
    const preview = await actions.previewAdopt({ projectId: project.id, jobIds: [source.id], title: "New purpose only", purpose: "Inspect results and implement this specific follow-up", includeOriginal: false });
    const result = await apply(preview); expect(JSON.stringify(result.view)).not.toContain("private-source-instruction"); expect(result.item.steps[0].prompt).toContain("chose not to include");
  });
  it("deduplicates overlapping apply requests and recovers a lost workbench acknowledgement", async () => {
    const source = await oldJob(), preview = await adoption(source.id), input = { previewId: preview.id, requestId: randomUUID(), expectedRevision: preview.actionRevision };
    const create = workbench.create.bind(workbench); vi.spyOn(workbench, "create").mockImplementationOnce(async input => { await create(input); throw Error("response lost"); });
    const [a, b] = await Promise.all([actions.apply(input), actions.apply(input)]); expect(a.item.id).toBe(b.item.id); expect((await workbench.read()).items).toHaveLength(1); expect((await actions.read()).intents).toHaveLength(1);
    await expect(actions.apply({ ...input, previewId: randomUUID() })).rejects.toThrow("另一份预览");
  });
  it("does not regenerate an inner creation request after an intent write loses its rename acknowledgement", async () => {
    let lost = false; actions = new WindowsWorkActions(options({ write: async (file, value) => { await atomicWrite(file, value); if (file.endsWith("windows-work-actions.json") && !lost) { lost = true; throw Error("rename acknowledgement lost"); } } })); await actions.load();
    const source = await oldJob(), preview = await adoption(source.id), result = await apply(preview);
    const disk = JSON.parse(await fs.readFile(actions.file, "utf8")); expect(disk.intents[0].commandId).toBe(result.view.intents[0].commandId); expect(disk.intents[0].state).toBe("applied"); expect((await workbench.read()).items).toHaveLength(1);
  });
  it("finishes the exact original goal after ledger linking fails and the services restart", async () => {
    let writes = 0; actions = new WindowsWorkActions(options({ write: async (file, value) => { if (file.endsWith("windows-work-actions.json") && ++writes === 2) throw Error("ledger link unavailable"); await atomicWrite(file, value); } })); await actions.load();
    const source = await oldJob(), preview = await adoption(source.id), input = { previewId: preview.id, requestId: randomUUID(), expectedRevision: preview.actionRevision };
    await expect(actions.apply(input)).rejects.toThrow("ledger link"); const created = (await workbench.read()).items[0]; source.title = "Source changed after known acceptance";
    await actions.shutdown(); actions = new WindowsWorkActions(options()); await actions.load(); const recovered = await actions.retry({ id: input.requestId });
    expect(recovered.item.id).toBe(created.id); expect(recovered.view.intents[0].state).toBe("applied"); expect((await workbench.read()).items).toHaveLength(1);
  });
  it("keeps active or changed source sessions out of an acknowledged new goal", async () => {
    const source = await oldJob(), preview = await adoption(source.id); source.state = "queued";
    await expect(apply(preview)).rejects.toThrow("来源任务已经变化"); expect((await workbench.read()).items).toHaveLength(0);
    const activePreview = await adoption(source.id); expect(activePreview.blockers).toHaveLength(1); await expect(apply(activePreview)).rejects.toThrow("先暂停");
  });
  it("lets users discard an authoritatively unaccepted stale intent without creating its goal later", async () => {
    const source = await oldJob(), preview = await adoption(source.id); await goal();
    const input = { previewId: preview.id, requestId: randomUUID(), expectedRevision: preview.actionRevision }; await expect(actions.apply(input)).rejects.toThrow("版本已变化");
    const state = await actions.read(); expect(state.intents[0].state).toBe("pending");
    await actions.discard({ id: input.requestId, expectedRevision: state.revision }); await expect(actions.retry({ id: input.requestId })).rejects.toThrow("已取消"); expect((await workbench.read()).items).toHaveLength(1);
  });
});

describe("rework and historical plan restoration", () => {
  it("restores precise historical fields as a new CAS revision and retains both old versions", async () => {
    const original = await goal(2), firstVersion = (await workbench.history(original.id))[0];
    const steps = structuredClone(original.steps); steps[1].prompt = "Changed stage instruction"; steps[1].dependsOn = [];
    await workbench.patch({ requestId: randomUUID(), expectedRevision: original.revision, id: original.id, patch: { title: "Different plan", scope: ["Changed scope"], criteria: [], steps } });
    const preview = await actions.previewRestore({ workId: original.id, versionId: firstVersion.id });
    expect(preview.changes.some(change => change.path.endsWith("/prompt") && change.before.includes("Changed stage"))).toBe(true); expect(preview.changes.some(change => change.path === "scope")).toBe(true);
    const restored = await apply(preview); expect(restored.item.revision).toBe(3); expect(restored.item.steps).toEqual(original.steps); expect(restored.item.criteria).toEqual(original.criteria); expect(restored.item.title).toBe(original.title);
    const history = await workbench.history(original.id); expect(history.map(version => version.content.title)).toEqual([original.title, "Different plan", original.title]); expect(fixture.store.data.jobs).toHaveLength(0);
  });
  it("never overwrites a later goal edit using an old restoration preview", async () => {
    const item = await goal(), version = (await workbench.history(item.id))[0], preview = await actions.previewRestore({ workId: item.id, versionId: version.id });
    await workbench.patch({ requestId: randomUUID(), expectedRevision: item.revision, id: item.id, patch: { brief: "A later explicit instruction" } });
    await expect(apply(preview)).rejects.toThrow("不会覆盖后来的修改"); expect((await workbench.item(item.id)).item.brief).toBe("A later explicit instruction"); expect((await actions.read()).intents).toHaveLength(0);
  });
  it("reruns an affected stage and all descendants, preserves original run evidence and requires reuse review", async () => {
    let view = await prepared(4); view = await finished(view); const run = view.item.runs[0];
    view = await workbench.review({ requestId: randomUUID(), expectedRevision: view.item.revision, id: view.item.id, runId: run.id, outcome: "request-changes", note: "The middle transformation and its outputs need correction", criteria: [], evidenceFingerprint: view.runs[0].evidenceFingerprint });
    const preview = await actions.previewRework({ workId: view.item.id, runId: run.id, stepIds: [run.frozen.item.steps[1].id], reason: "Correct the middle transformation" });
    expect(preview.source.rerunSteps).toEqual(run.frozen.item.steps.slice(1).map(step => step.id)); expect(preview.source.retainedSteps).toEqual([run.frozen.item.steps[0].id]); expect(preview.proposed.steps[0].dependsOn).toEqual([]); expect(preview.proposed.steps[0].gate).toBe("approval-before-start");
    const result = await apply(preview); expect(result.item.steps).toHaveLength(3); expect(result.item.criteria.some(criterion => criterion.text.includes("保留的历史阶段"))).toBe(true);
    expect(result.item.runs[0]).toEqual(view.item.runs[0]); expect(fixture.store.data.jobs).toHaveLength(4); expect(result.item.runs).toHaveLength(1);
  });
  it("binds verification repair to the exact run and refuses a stale failure before changing the plan", async () => {
    let valid = true; const repair = vi.fn(async () => { if (!valid) throw Error("verification changed"); return "Repair the actual failing assertion from this verification record."; });
    actions = new WindowsWorkActions(options({ resolveVerificationRepair: repair })); await actions.load(); const view = await finished(await prepared()), run = view.item.runs[0], evidence = { id: randomUUID(), sha256: "b".repeat(64) };
    const preview = await actions.previewRework({ workId: view.item.id, runId: run.id, stepIds: [run.frozen.item.steps[0].id], reason: "Fix the verified failure", verification: evidence });
    expect(preview.proposed.steps[0].prompt).toContain("actual failing assertion"); expect(repair).toHaveBeenCalledWith(evidence, { workId: view.item.id, runId: run.id });
    valid = false; await expect(apply(preview)).rejects.toThrow("verification changed"); expect((await workbench.item(view.item.id)).item.revision).toBe(view.item.revision);
  });
});

const reviewSources = [
  { key: "externalReview", option: "resolveExternalReviewRepair", reference: () => ({ responseId: randomUUID(), responseFingerprint: "c".repeat(64), entryIds: [randomUUID()], decisionIds: [randomUUID()] }) },
  { key: "comparisonReview", option: "resolveComparisonRepair", reference: () => ({ conclusionId: randomUUID(), comparisonFingerprint: "d".repeat(64) }) },
  { key: "deliveryReview", option: "resolveDeliveryRepair", reference: () => ({ deliveryId: randomUUID(), manifestSha256: "e".repeat(64) }) },
] as const;
describe("accepted results can enter explicit, source-verified rework", () => {
  it.each(reviewSources)("$key creates only a new plan revision and preserves its accepted run and jobs", async ({ key, option, reference }) => {
    const repair = vi.fn(async () => "Verified source: repair the reviewed recovery defect; retain the accepted delivery as history.");
    actions = new WindowsWorkActions(options({ [option]: repair })); await actions.load();
    const view = await finished(await prepared(2), true), run = view.item.runs[0], originalJobs = structuredClone(fixture.store.data.jobs), ref = reference();
    const preview = await actions.previewRework({ workId: view.item.id, runId: run.id, stepIds: [run.frozen.item.steps[0].id], reason: "Address the explicitly reviewed defect", [key]: ref });
    expect(preview.source[key]).toEqual(ref); expect(preview.source.reviewRepair).toContain("Verified source"); expect(preview.proposed.steps.every(step => step.prompt.includes(preview.source.reviewRepair!))).toBe(true);
    expect(repair).toHaveBeenCalledWith(ref, { workId: view.item.id, runId: run.id }); expect(preview.blockers).toEqual([]);
    const saved = await apply(preview); expect(saved.item.revision).toBe(view.item.revision + 1); expect(saved.item.runs).toEqual(view.item.runs); expect(saved.item.reviews).toEqual(view.item.reviews);
    expect(fixture.store.data.jobs).toEqual(originalJobs); expect((await workbench.item(view.item.id)).runs[0].state).toBe("accepted"); expect(saved.view.intents[0].source[key]).toEqual(ref);
    await actions.shutdown(); actions = new WindowsWorkActions(options({ [option]: repair })); await actions.load(); expect((await actions.read()).intents[0].source.reviewRepair).toBe(preview.source.reviewRepair);
  });
  it.each(reviewSources)("$key cannot authorize accepted-source rework without its authoritative resolver", async ({ key, reference }) => {
    const view = await finished(await prepared(), true), run = view.item.runs[0];
    await expect(actions.previewRework({ workId: view.item.id, runId: run.id, stepIds: [run.frozen.item.steps[0].id], reason: "A claimed review source is not sufficient", [key]: reference() })).rejects.toThrow("权威返工来源");
    expect((await workbench.item(view.item.id)).item).toEqual(view.item); expect((await actions.read()).intents).toHaveLength(0);
  });
  it.each(reviewSources)("$key is rechecked before any plan change and cannot silently change the frozen repair text", async ({ key, option, reference }) => {
    let text = "Original authoritative repair instructions"; const repair = vi.fn(async () => text);
    actions = new WindowsWorkActions(options({ [option]: repair })); await actions.load(); const view = await finished(await prepared(), true), run = view.item.runs[0];
    const preview = await actions.previewRework({ workId: view.item.id, runId: run.id, stepIds: [run.frozen.item.steps[0].id], reason: "Fix the reviewed result", [key]: reference() });
    text = "Later changed review instructions"; await expect(apply(preview)).rejects.toThrow("审阅返工依据已经变化");
    expect((await workbench.item(view.item.id)).item).toEqual(view.item); expect((await actions.read()).intents).toHaveLength(0); expect(fixture.store.data.jobs).toHaveLength(1);
  });
  it("recovers a known saved revision after ledger acknowledgement loss even if the later feedback decision changes", async () => {
    let valid = true, writes = 0; const resolveExternalReviewRepair = async () => { if (!valid) throw Error("feedback decision changed later"); return "The verified feedback requires an explicit recovery fix."; };
    actions = new WindowsWorkActions(options({ resolveExternalReviewRepair, write: async (file, value) => { if (file.endsWith("windows-work-actions.json") && ++writes === 2) throw Error("link acknowledgement unavailable"); await atomicWrite(file, value); } })); await actions.load();
    const view = await finished(await prepared(), true), run = view.item.runs[0], preview = await actions.previewRework({ workId: view.item.id, runId: run.id, stepIds: [run.frozen.item.steps[0].id], reason: "Fix the chosen feedback", externalReview: reviewSources[0].reference() });
    const input = { previewId: preview.id, requestId: randomUUID(), expectedRevision: preview.actionRevision }; await expect(actions.apply(input)).rejects.toThrow("link acknowledgement");
    const committed = (await workbench.item(view.item.id)).item; expect(committed.revision).toBe(view.item.revision + 1); valid = false;
    await actions.shutdown(); actions = new WindowsWorkActions(options({ resolveExternalReviewRepair })); await actions.load(); const recovered = await actions.retry({ id: input.requestId });
    expect(recovered.item).toEqual(committed); expect(recovered.view.intents[0].state).toBe("applied"); expect(fixture.store.data.jobs).toHaveLength(1); expect(recovered.item.runs).toEqual(view.item.runs);
  });
  it("rejects multiple, duplicate, fabricated and unpaired review references at the persisted boundary", () => {
    const external = reviewSources[0].reference(), comparison = reviewSources[1].reference(), delivery = reviewSources[2].reference();
    expect(externalReviewReferenceSchema.safeParse({ ...external, entryIds: [external.entryIds[0], external.entryIds[0]], decisionIds: [randomUUID(), randomUUID()] }).success).toBe(false);
    expect(externalReviewReferenceSchema.safeParse({ ...external, decisionIds: [] }).success).toBe(false);
    const input = { workId: randomUUID(), runId: randomUUID(), stepIds: [randomUUID()], reason: "Explicitly review the proposed change" };
    for (const references of [{ externalReview: external, comparisonReview: comparison }, { externalReview: external, deliveryReview: delivery }, { comparisonReview: comparison, deliveryReview: delivery }]) expect(reworkPreviewSchema.safeParse({ ...input, ...references }).success).toBe(false);
    const source = { projectId: project.id, projectRevision: 1, jobs: [], purpose: "A reviewed follow-up" };
    expect(workActionSourceSchema.safeParse({ ...source, externalReview: external }).success).toBe(false); expect(workActionSourceSchema.safeParse({ ...source, reviewRepair: "Unbound repair text" }).success).toBe(false);
    expect(workActionSourceSchema.safeParse({ ...source, deliveryReview: delivery, reviewRepair: "Bound verified repair text" }).success).toBe(true);
  });
});

describe("project handoff is conditional on actual work state", () => {
  it("refuses ready and paused runs even when they have never dispatched a worker", async () => {
    await prepared(); const preview = await actions.previewClose({ projectId: project.id }); expect(preview.blockers.some(blocker => blocker.code === "unfinished-run" && blocker.severity === "hard")).toBe(true);
    await expect(actions.closeProject(closeInput(preview))).rejects.toThrow("不能结项"); expect((await actions.read()).handoffs).toEqual([]); expect(fixture.workers).toHaveLength(0);
  });
  it("records explicit conditions for completed but unaccepted work, blocks admissions and can reopen", async () => {
    const view = await finished(await prepared()), preview = await actions.previewClose({ projectId: project.id });
    expect(preview.blockers.every(blocker => blocker.severity === "conditional")).toBe(true); await expect(actions.closeProject({ ...closeInput(preview), conditions: [] })).rejects.toThrow("逐项说明");
    const input = closeInput(preview), closed = await actions.closeProject(input); expect(closed.handoff.status).toBe("conditional"); expect(closed.view.projectStates[0].state).toBe("closed");
    await expect(goal()).rejects.toThrow("项目已经结项"); await expect(workbench.prepareRun({ requestId: randomUUID(), expectedRevision: view.item.revision, id: view.item.id })).rejects.toThrow("项目已经结项");
    const reopened = await actions.reopenProject({ projectId: project.id, requestId: randomUUID(), expectedRevision: closed.view.revision, note: "The recipient requested an explicit follow-up" }); expect(reopened.view.projectStates[0].state).toBe("open");
    expect((await actions.closeProject(input)).view.projectStates[0].state).toBe("open"); await expect(goal()).resolves.toHaveProperty("id");
  });
  it("does not use an accepted historical run to close a changed current goal", async () => {
    const view = await finished(await prepared(), true); expect(view.runs[0].state).toBe("accepted");
    await workbench.patch({ requestId: randomUUID(), expectedRevision: view.item.revision, id: view.item.id, patch: { brief: "This is new work beyond the accepted result" } });
    const preview = await actions.previewClose({ projectId: project.id }); expect(preview.blockers.some(blocker => blocker.code === "new-plan" && blocker.severity === "hard")).toBe(true); await expect(actions.closeProject(closeInput(preview))).rejects.toThrow("不能结项");
  });
  it("keeps acceptance valid after scheduling-only changes to priority and due date", async () => {
    const view = await finished(await prepared(), true);
    await workbench.patch({ requestId: randomUUID(), expectedRevision: view.item.revision, id: view.item.id, patch: { priority: "high", dueAt: Date.now() + 86_400_000 } });
    const preview = await actions.previewClose({ projectId: project.id });
    expect(preview.work[0].currentPlan).toBe(true); expect(preview.blockers).toEqual([]);
    const result = await actions.closeProject(closeInput(preview)); expect(result.handoff.status).toBe("complete");
  });
  it("reports original sessions separately and does not silently claim to close access to their directory", async () => {
    const job = await oldJob("paused"), preview = await actions.previewClose({ projectId: project.id }); const blocker = preview.blockers.find(blocker => blocker.jobId === job.id)!;
    expect(blocker.code).toBe("legacy-unreviewed"); expect(blocker.detail).toContain("目录仍可从原会话访问");
    job.state = "queued"; const activePreview = await actions.previewClose({ projectId: project.id }); expect(activePreview.blockers.some(blocker => blocker.code === "legacy-active" && blocker.severity === "hard")).toBe(true);
  });
  it("holds the project permission mutex from final inspection to durable close", async () => {
    let entered!: () => void, continueClose!: () => void;
    const acquiring = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { continueClose = resolve; });
    actions = new WindowsWorkActions(options({ acquireLease: async (cwd, id) => { const release = await fixture.scheduler.acquireWindowsProjectLease(cwd, id); entered(); await gate; return release; } })); await actions.load();
    const preview = await actions.previewClose({ projectId: project.id }), closing = actions.closeProject(closeInput(preview)); await acquiring;
    const creation = goal(); void creation.catch(() => {}); continueClose(); await closing; await expect(creation).rejects.toThrow("项目已经结项"); expect((await workbench.read()).items).toHaveLength(0);
  });
  it("rechecks a create that won the permission mutex before closing", async () => {
    const preview = await actions.previewClose({ projectId: project.id }); let entered!: () => void, continueCreate!: () => void;
    const creating = new Promise<void>(resolve => { entered = resolve; }), gate = new Promise<void>(resolve => { continueCreate = resolve; }), create = workbench.store.create.bind(workbench.store);
    vi.spyOn(workbench.store, "create").mockImplementationOnce(async value => { entered(); await gate; return create(value); });
    const creation = goal(); await creating; const closing = actions.closeProject(closeInput(preview)); void closing.catch(() => {}); continueCreate(); await creation;
    await expect(closing).rejects.toThrow("项目状态已变化"); expect((await actions.read()).projectStates).toEqual([]); expect((await workbench.read()).items).toHaveLength(1);
  });
  it("recovers a committed close after a lost rename acknowledgement without duplicate handoffs", async () => {
    let lost = false; actions = new WindowsWorkActions(options({ write: async (file, value) => { await atomicWrite(file, value); if (file.endsWith("windows-work-actions.json") && !lost) { lost = true; throw Error("lost close receipt"); } } })); await actions.load();
    const preview = await actions.previewClose({ projectId: project.id }), input = closeInput(preview), first = await actions.closeProject(input);
    expect((await actions.closeProject(input)).handoff.id).toBe(first.handoff.id); expect((await actions.read()).handoffs).toHaveLength(1); await expect(goal()).rejects.toThrow("已经结项");
  });
  it("fails closed when both action generations are corrupt", async () => {
    await fs.writeFile(actions.file, "bad primary"); await fs.writeFile(actions.file + ".previous", "bad previous");
    const broken = new WindowsWorkActions(options()); await expect(broken.load()).rejects.toThrow("无法校验"); await expect(broken.withProjectOpen(project.id, async () => true)).rejects.toThrow("无法校验"); expect(await fs.readFile(actions.file, "utf8")).toBe("bad primary");
  });
});
