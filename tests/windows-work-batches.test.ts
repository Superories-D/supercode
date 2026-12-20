import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { WindowsWorkbench } from "../src/main/windows-workbench";
import { WindowsWorkBatches } from "../src/main/windows-work-batches";
import { atomicWrite } from "../src/core/store";
import type { WindowsProjectProfile, WindowsWorkItem, WindowsWorkItemContent } from "../src/shared/windows-workbench";
import { itemContent, projectContent, workbenchScheduler } from "./windows-workbench-fixture";

let root: string, fixture: Awaited<ReturnType<typeof workbenchScheduler>>, workbench: WindowsWorkbench, batches: WindowsWorkBatches, project: WindowsProjectProfile, context: string;
const options = () => ({ root, workbench, platform: "win32" as const });
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-work-batch-")); fixture = await workbenchScheduler(root); context = "Immutable selected reference";
  workbench = new WindowsWorkbench({ root, scheduler: fixture.scheduler, platform: "win32", resolveContext: async () => context }); await workbench.load();
  project = await workbench.projectCreate({ requestId: randomUUID(), expectedRevision: 0, project: projectContent(root) }); batches = new WindowsWorkBatches(options()); await batches.load();
});
afterEach(async () => { vi.restoreAllMocks(); await batches.shutdown(); await workbench.shutdown(); await fixture.close(); await fs.rm(root, { recursive: true, force: true }); });
const goal = async (content: WindowsWorkItemContent = itemContent(project.id)) => workbench.create({ requestId: randomUUID(), expectedRevision: (await workbench.read()).revision, item: content });
const preview = (items: WindowsWorkItem[], mode: "prepare" | "start" = "prepare") => batches.preview({ projectId: project.id, workIds: items.map(item => item.id), mode });
const apply = (value: Awaited<ReturnType<typeof preview>>) => batches.apply({ previewId: value.id, requestId: randomUUID(), expectedRevision: value.revision });
const prepare = (item: WindowsWorkItem) => workbench.prepareRun({ id: item.id, expectedRevision: item.revision, requestId: randomUUID() });

describe("fixed batch preview and admission", () => {
  it("previews actual frozen inputs and admits all selected DAGs paused with stable per-member identities", async () => {
    const first = await goal(itemContent(project.id, 2)), second = await goal(), planned = await preview([first, second]);
    expect(planned.entries.map(entry => entry.action)).toEqual(["prepare", "prepare"]); expect(planned.entries[0].frozen.inputs[0].prompt).toContain(first.brief); expect(fixture.store.data.jobs).toEqual([]);
    const request = { previewId: planned.id, requestId: randomUUID(), expectedRevision: planned.revision }, saved = await batches.apply(request), repeated = await batches.apply(request);
    expect(saved.batchId).toBe(repeated.batchId); expect(saved.view.batches[0].members.every(member => member.state === "applied")).toBe(true);
    expect(new Set(saved.view.batches[0].members.map(member => member.command!.input.requestId)).size).toBe(2);
    expect(fixture.store.data.jobs).toHaveLength(3); expect(fixture.store.data.jobs.every(job => job.state === "paused" && !job.windowsPlan?.released)).toBe(true); expect(fixture.workers).toHaveLength(0);
  });
  it("never prepares new jobs implicitly in start mode", async () => {
    const item = await goal(), planned = await preview([item], "start"); expect(planned.entries[0].blockers.join()).toContain("尚未准备");
    await expect(apply(planned)).rejects.toThrow("阻塞"); expect(fixture.store.data.jobs).toEqual([]); expect((await batches.read()).batches).toEqual([]);
  });
  it("starts the exact original run and preserves manual stage gates", async () => {
    const content = itemContent(project.id); content.steps[0].gate = "approval-before-start";
    const prepared = await prepare(await goal(content)); fixture.scheduler.runtimeReady = () => true;
    const planned = await preview([prepared.item], "start"), ids = fixture.store.data.jobs.map(job => job.id);
    const result = await apply(planned); expect(result.view.batches[0].members[0].resultRunId).toBe(prepared.item.runs[0].id); expect(fixture.store.data.jobs.map(job => job.id)).toEqual(ids);
    expect(fixture.store.data.jobs[0].windowsPlan?.released).toBeDefined(); expect(fixture.store.data.jobs[0].windowsPlan?.approved).toBeUndefined(); await fixture.tick(); expect(fixture.workers).toHaveLength(0);
  });
  it("reuses a compatible ready run but blocks changed context or project permissions", async () => {
    const content = itemContent(project.id); content.contextPackIds = [randomUUID()]; const prepared = await prepare(await goal(content));
    const retained = await preview([prepared.item]); expect(retained.entries[0].action).toBe("reuse"); await apply(retained); expect(fixture.store.data.jobs).toHaveLength(1);
    context = "Different context after the previewed run"; expect((await preview([prepared.item])).entries[0].blockers).not.toEqual([]);
    context = "Immutable selected reference"; await workbench.projectPatch({ requestId: randomUUID(), id: project.id, expectedRevision: project.revision, patch: { defaults: { approvalPolicy: "never" } } });
    expect((await preview([prepared.item], "start")).entries[0].blockers).not.toEqual([]);
  });
  it("keeps completed work for review instead of recreating it during a preparation batch", async () => {
    const prepared = await prepare(await goal()); fixture.store.data.jobs[0].state = "completed"; delete fixture.store.data.jobs[0].stopIntent;
    const planned = await preview([prepared.item]); expect(planned.entries[0].action).toBe("skip"); await apply(planned);
    expect((await workbench.item(prepared.item.id)).item.runs).toHaveLength(1); expect(fixture.store.data.jobs).toHaveLength(1); expect(fixture.store.data.jobs[0].state).toBe("completed");
  });
  it("rejects a changed member before creating the durable batch and never silently substitutes a new revision", async () => {
    const item = await goal(), planned = await preview([item]); await workbench.patch({ requestId: randomUUID(), expectedRevision: item.revision, id: item.id, patch: { brief: "A later request" } });
    await expect(apply(planned)).rejects.toThrow("版本已变化"); expect((await batches.read()).batches).toEqual([]); expect(fixture.store.data.jobs).toEqual([]);
  });
  it("detects generic task-control changes even if the goal revision did not change", async () => {
    const prepared = await prepare(await goal()); fixture.scheduler.runtimeReady = () => true;
    const planned = await preview([prepared.item], "start"); await fixture.scheduler.control(prepared.item.runs[0].jobs[0].jobId, "pause");
    await expect(apply(planned)).rejects.toThrow("原运行"); expect(fixture.store.data.jobs[0].windowsPlan?.released).toBeUndefined();
  });
});

describe("partial recovery retains exact accepted work", () => {
  it("continues independent members after a failure and resumes only that same failed member after restart", async () => {
    const first = await goal(), second = await goal(), planned = await preview([first, second]);
    const original = workbench.prepareRun.bind(workbench), failure = vi.spyOn(workbench, "prepareRun").mockImplementation(async input => { if ((input as any).id === first.id) throw Error("first target unavailable"); return original(input); });
    const result = await apply(planned), members = result.view.batches[0].members; expect(members.map(member => member.state)).toEqual(["attention", "applied"]); expect(fixture.store.data.jobs).toHaveLength(1);
    const originalSecond = members[1].jobIds[0], originalFirstRequest = members[0].command!.input.requestId; failure.mockRestore(); await batches.shutdown(); batches = new WindowsWorkBatches(options()); await batches.load();
    const recovered = await batches.retry({ batchId: result.batchId, expectedRevision: (await batches.read()).revision });
    expect(recovered.view.batches[0].members[0].command!.input.requestId).toBe(originalFirstRequest); expect(recovered.view.batches[0].members[1].jobIds).toEqual([originalSecond]); expect(fixture.store.data.jobs).toHaveLength(2);
    await batches.retry({ batchId: result.batchId, expectedRevision: recovered.view.revision }); expect(fixture.store.data.jobs).toHaveLength(2);
  });
  it("recovers an admitted run whose preparation reply was lost without creating a duplicate", async () => {
    const item = await goal(), planned = await preview([item]), original = workbench.prepareRun.bind(workbench);
    const failure = vi.spyOn(workbench, "prepareRun").mockImplementationOnce(async input => { await original(input); throw Error("prepare reply lost"); });
    const result = await apply(planned), originalJob = fixture.store.data.jobs[0].id; expect(result.view.batches[0].members[0].state).toBe("attention"); failure.mockRestore();
    const recovered = await batches.retry({ batchId: result.batchId, expectedRevision: result.view.revision }); expect(recovered.view.batches[0].members[0].jobIds).toEqual([originalJob]); expect(fixture.store.data.jobs).toHaveLength(1);
  });
  it("does not undo a later user pause when an older batch start response was lost", async () => {
    const prepared = await prepare(await goal()); fixture.scheduler.runtimeReady = () => true; const planned = await preview([prepared.item], "start");
    const original = workbench.startRun.bind(workbench), failure = vi.spyOn(workbench, "startRun").mockImplementationOnce(async input => { await original(input); throw Error("start reply lost"); });
    const result = await apply(planned); failure.mockRestore(); let current = await workbench.item(prepared.item.id);
    current = await workbench.pauseRun({ requestId: randomUUID(), expectedRevision: current.item.revision, id: current.item.id, runId: current.item.runs[0].id });
    const recovered = await batches.retry({ batchId: result.batchId, expectedRevision: result.view.revision }); expect(recovered.view.batches[0].members[0].state).toBe("applied");
    expect(recovered.view.runtime[0].state).toBe("paused"); expect(fixture.store.data.jobs[0].windowsPlan?.released).toBeUndefined(); expect(fixture.store.data.jobs).toHaveLength(1);
  });
  it("handles a lost batch-intent rename acknowledgement with the same inner command", async () => {
    let lost = false; batches = new WindowsWorkBatches({ ...options(), write: async (file, raw) => { await atomicWrite(file, raw); if (file.endsWith("windows-work-batches.json") && !lost) { lost = true; throw Error("rename acknowledgement lost"); } } });
    const item = await goal(), result = await apply(await preview([item])); const disk = JSON.parse(await fs.readFile(path.join(root, "windows-work-batches.json"), "utf8"));
    expect(result.view.batches[0].members[0].command).toEqual(disk.batches[0].members[0].command); expect(fixture.store.data.jobs).toHaveLength(1);
  });
  it("recovers a failed result-link write from the authoritative original preparation receipt", async () => {
    let writes = 0; batches = new WindowsWorkBatches({ ...options(), write: async (file, raw) => { if (file.endsWith("windows-work-batches.json") && ++writes === 2) throw Error("link storage unavailable"); await atomicWrite(file, raw); } });
    const item = await goal(), result = await apply(await preview([item])), originalJob = fixture.store.data.jobs[0].id; expect(result.view.batches[0].members[0].state).toBe("attention");
    await batches.shutdown(); batches = new WindowsWorkBatches(options()); const recovered = await batches.retry({ batchId: result.batchId, expectedRevision: result.view.revision });
    expect(recovered.view.batches[0].members[0].jobIds).toEqual([originalJob]); expect(fixture.store.data.jobs).toHaveLength(1);
  });
  it("cannot follow changed context after preview even when goal and project revisions are unchanged", async () => {
    const content = itemContent(project.id); content.contextPackIds = [randomUUID()]; const item = await goal(content), planned = await preview([item]); context = "Context content changed after exact input preview";
    const result = await apply(planned); expect(result.view.batches[0].members[0].state).toBe("attention"); expect(result.view.batches[0].members[0].issue).toContain("执行输入已变化"); expect(fixture.store.data.jobs).toEqual([]);
    const replay = await batches.retry({ batchId: result.batchId, expectedRevision: result.view.revision }); expect(replay.view.batches[0].members[0].state).toBe("attention"); expect(fixture.store.data.jobs).toEqual([]);
  });
  it("does not expand an existing batch to a new member during recovery", async () => {
    const first = await goal(), second = await goal(), result = await apply(await preview([first]));
    await expect(batches.retry({ batchId: result.batchId, expectedRevision: result.view.revision, memberIds: [second.id] })).rejects.toThrow("原批次以外"); expect(fixture.store.data.jobs).toHaveLength(1);
  });
  it("rechecks a later generic pause inside serialized Workbench start after the batch's outer inspection", async () => {
    const prepared = await prepare(await goal()); fixture.scheduler.runtimeReady = () => true; const planned = await preview([prepared.item], "start");
    const original = workbench.startRun.bind(workbench); vi.spyOn(workbench, "startRun").mockImplementationOnce(async input => { await fixture.scheduler.control(prepared.item.runs[0].jobs[0].jobId, "pause"); return original(input); });
    const result = await apply(planned); expect(result.view.batches[0].members[0].state).toBe("attention"); expect(result.view.batches[0].members[0].issue).toContain("任务控制已变化"); expect(fixture.store.data.jobs[0].windowsPlan?.released).toBeUndefined();
  });
  it("hands an unaccepted stale member back to its goal and permanently retires its original batch command", async () => {
    const item = await goal(), planned = await preview([item]), failure = vi.spyOn(workbench, "prepareRun").mockRejectedValueOnce(Error("temporarily unavailable"));
    const result = await apply(planned); failure.mockRestore(); await workbench.patch({ requestId: randomUUID(), id: item.id, expectedRevision: item.revision, patch: { brief: "A later explicit plan" } });
    const command = { batchId: result.batchId, workId: item.id, requestId: randomUUID(), expectedRevision: result.view.revision, note: "Continue the later plan from the original goal." };
    const resolved = await batches.handoff(command); expect(resolved.view.batches[0].members[0].state).toBe("handed-off");
    expect((await batches.handoff(command)).view.revision).toBe(resolved.view.revision);
    await batches.retry({ batchId: result.batchId, expectedRevision: resolved.view.revision }); expect(fixture.store.data.jobs).toEqual([]);
  });
  it("links an already accepted preparation before handing a lost response back to the goal", async () => {
    const item = await goal(), planned = await preview([item]), original = workbench.prepareRun.bind(workbench);
    vi.spyOn(workbench, "prepareRun").mockImplementationOnce(async input => { await original(input); throw Error("reply lost"); });
    const result = await apply(planned), originalJob = fixture.store.data.jobs[0].id;
    const resolved = await batches.handoff({ batchId: result.batchId, workId: item.id, requestId: randomUUID(), expectedRevision: result.view.revision, note: "Review the original paused run manually." });
    expect(resolved.view.batches[0].members[0].jobIds).toEqual([originalJob]); expect(fixture.store.data.jobs).toHaveLength(1); expect(fixture.store.data.jobs[0].state).toBe("paused");
  });
  it("keeps a corrupt batch ledger intact and never replays work on load", async () => {
    const file = path.join(root, "windows-work-batches.json"); await fs.writeFile(file, "{broken batch"); batches = new WindowsWorkBatches(options());
    await expect(batches.read()).rejects.toThrow("原文件已保留"); expect(await fs.readFile(file, "utf8")).toBe("{broken batch"); expect(fixture.store.data.jobs).toEqual([]);
  });
});
