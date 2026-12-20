import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WindowsContinuity } from "../src/main/windows-continuity";
import { WindowsContext } from "../src/main/windows-context";
import { atomicWrite, defaults } from "../src/core/store";
import { windowsProjectProfileSchema, windowsWorkItemContentSchema, windowsWorkItemSchema, windowsWorkRunSchema, type WindowsWorkbenchView } from "../src/shared/windows-workbench";
import { decisionContentSchema, type ContinuityFrame, type ContinuityView, type HandoffCheck, type DecisionCheck } from "../src/shared/windows-continuity";
import type { Snapshot, Job } from "../src/shared/types";
const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const project = windowsProjectProfileSchema.parse({ id: uuid(1), revision: 1, name: "Delivery", cwd: "C:\\Delivery", createdAt: 1, updatedAt: 1 });
const content = windowsWorkItemContentSchema.parse({ projectId: project.id, title: "Deliver checked output", brief: "Check actual source files", scope: ["reports"], criteria: [], steps: [{ id: uuid(3), title: "Inspect report", prompt: "Inspect original files", access: "readOnly" }] });
const run = windowsWorkRunSchema.parse({ id: uuid(4), requestId: uuid(5), fingerprint: "a".repeat(64), workItemRevision: 1, projectRevision: 1, createdAt: 2, state: "paused", jobs: [{ stepId: uuid(3), jobId: uuid(6) }], frozen: { project, item: content, inputs: [{ title: "Inspect", prompt: "Actual frozen input", cwd: project.cwd, mode: "cli", model: "", effort: "medium", bucket: "codex", sandbox: "readOnly", approvalPolicy: "on-request" }], dependencies: [[]], context: { ids: [], prompt: "", fingerprint: "b".repeat(64) } } });
const item = windowsWorkItemSchema.parse({ ...content, id: uuid(2), revision: 2, runs: [run], reviews: [], decisions: [{ id: uuid(7), title: "Keep originals", detail: "Do not alter original report", createdAt: 1 }], createdAt: 1, updatedAt: 2 });
const job: Job = { id: uuid(6), title: "Inspect report", prompt: "Inspect source files", cwd: project.cwd, mode: "cli", model: "", effort: "medium", bucket: "codex", approvalPolicy: "on-request", sandbox: "readOnly", rotations: 0, createdAt: 1, updatedAt: 2, state: "paused", stopIntent: "pause", controlRevision: 2, recoveryRequired: true };
const baseWorkbench = (): WindowsWorkbenchView => ({ schemaVersion: 1, revision: 2, projects: [structuredClone(project)], items: [structuredClone(item)], updatedAt: 2, runViews: [{ itemId: item.id, runId: run.id, state: "paused", jobs: [{ stepId: uuid(3), jobId: job.id, title: job.title, state: "paused", gate: "automatic", approved: false, released: false, recoveryRequired: true, evidenceFingerprint: "c".repeat(64) }], blockers: [{ code: "recovery", message: "Recovery must verify ownership" }], evidenceFingerprint: "d".repeat(64), allowed: { start: false, pause: false, review: false, retryAdmission: false, approve: [] } }] });
const source = { projectId: project.id, itemId: item.id, runId: run.id, decisionIds: [], workDecisionIds: [uuid(7)] };
const notes = { title: "Continue report review", summary: "Inputs checked; output still needs review", nextSteps: ["Check current ownership, then review original report"], blockersNote: "User explicitly paused" };
const roots: string[] = []; afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))); });
async function setup(write?: typeof atomicWrite) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-continuity-")); roots.push(root);
  const workbench = baseWorkbench(), snapshot: Snapshot = { ...structuredClone(defaults), platform: "win32", jobs: [structuredClone(job)], approvals: [{ id: "request-1", reviewId: uuid(8), historyId: uuid(9), jobId: job.id, method: "input", kind: "input", params: { secret: "must not enter handoff" } }] };
  const context = new WindowsContext({ root, project: id => workbench.projects.find(project => project.id === id) });
  const options = { platform: "win32" as const, readWorkbench: async () => structuredClone(workbench), snapshot: () => structuredClone(snapshot), now: () => 100, write, knowledge: { read: () => context.list(), save: (input: Parameters<typeof context.saveNote>[0]) => context.saveNote(input) } };
  const service = new WindowsContinuity(root, options);
  const read = () => service.read(); let request = 100;
  const command = async (name: string, values: Record<string, unknown>) => service.handle(`windows.continuity.${name}`, { requestId: uuid(request++), expectedRevision: (await read()).revision, ...values }) as Promise<ContinuityView>;
  const createHandoff = async () => { const frame = await service.handle("windows.continuity.handoff.preview", { source }) as ContinuityFrame; return command("handoff.create", { source: frame.selection, fingerprint: frame.fingerprint, notes }); };
  const createDecision = async () => command("decision.save", { decision: decisionContentSchema.parse({ projectId: project.id, title: "Choose report delivery", question: "Which report format should be kept?", context: "Original files must remain intact", options: [{ id: uuid(20), title: "PDF", benefits: "Stable rendering", risks: "Less editable" }, { id: uuid(21), title: "CSV", benefits: "Editable", risks: "Rendering differs" }], selectedOptionId: uuid(20), rationale: "Readers need reproducible layout", status: "decided", affectedItemIds: [item.id], nextActions: [{ id: uuid(22), text: "Verify exported PDF", itemId: item.id, done: false }], sources: [{ kind: "work", itemId: item.id, runId: run.id }] }) });
  return { root, workbench, snapshot, context, options, service, command, createHandoff, createDecision };
}

describe("Windows work handoff lifecycle", () => {
  it("captures real pause/recovery/request identities and explicitly chosen decisions without secret params", async () => {
    const f = await setup(), frame = await f.service.handle("windows.continuity.handoff.preview", { source }) as ContinuityFrame;
    expect(frame.run?.jobs[0]).toMatchObject({ state: "paused", stopIntent: "pause", recoveryRequired: true });
    expect(frame.approvals[0]).toMatchObject({ reviewId: uuid(8), historyId: uuid(9) }); expect(frame.decisions).toHaveLength(1); expect(JSON.stringify(frame)).not.toContain("must not enter handoff");
    const empty = await f.service.handle("windows.continuity.handoff.preview", { source: { ...source, workDecisionIds: [] } }) as ContinuityFrame; expect(empty.decisions).toEqual([]);
    const saved = await f.createHandoff(), restarted = new WindowsContinuity(f.root, f.options);
    expect((await restarted.read()).handoffs[0].frame).toEqual(saved.handoffs[0].frame); expect(f.snapshot.jobs[0].stopIntent).toBe("pause");
  });
  it("rejects changed capture and rechecks drift between check and confirmation without starting a job", async () => {
    const f = await setup(), frame = await f.service.handle("windows.continuity.handoff.preview", { source }) as ContinuityFrame;
    f.snapshot.jobs[0].controlRevision = 3;
    await expect(f.command("handoff.create", { source, fingerprint: frame.fingerprint, notes })).rejects.toThrow("现场已经变化");
    const view = await f.createHandoff(), id = view.resultId!;
    f.workbench.items[0].brief = "Changed scope"; f.workbench.items[0].revision++; f.snapshot.approvals = [];
    const check = await f.service.handle("windows.continuity.handoff.check", { id }) as HandoffCheck;
    expect(check.differences).toContain("工作目标的范围、标准、计划或资料已变化"); expect(check.differences).toContain("当前审批或回答请求已变化");
    f.snapshot.jobs[0].controlRevision++;
    await expect(f.command("handoff.confirm", { id, fingerprint: check.fingerprint, note: "I checked these differences" })).rejects.toThrow("现场再次变化");
    const fresh = await f.service.handle("windows.continuity.handoff.check", { id }) as HandoffCheck;
    const confirmed = await f.command("handoff.confirm", { id, fingerprint: fresh.fingerprint, note: "Inspect before explicitly resuming" });
    expect(confirmed.handoffs[0].acknowledgements[0].location).toMatchObject({ itemId: item.id, runId: run.id, tab: "runs" }); expect(f.snapshot.jobs[0].state).toBe("paused");
  });
  it("retains missing or archived original targets and never substitutes a similar name", async () => {
    const f = await setup(), view = await f.createHandoff(), id = view.resultId!;
    f.workbench.projects[0].archivedAt = 4;
    expect(await f.service.handle("windows.continuity.handoff.check", { id })).toMatchObject({ available: false });
    f.workbench.items = [{ ...f.workbench.items[0], id: uuid(30) }];
    const check = await f.service.handle("windows.continuity.handoff.check", { id }) as HandoffCheck; expect(check.available).toBe(false); expect(check.issues.join(" ")).toContain("目标已不存在");
    expect((await f.service.read()).handoffs[0].frame.work.id).toBe(item.id);
  });
  it("replays exact writes before CAS and refuses a reused request for changed content", async () => {
    const f = await setup(), frame = await f.service.handle("windows.continuity.handoff.preview", { source }) as ContinuityFrame;
    const input = { requestId: uuid(40), expectedRevision: 0, source, fingerprint: frame.fingerprint, notes };
    const first = await f.service.handle("windows.continuity.handoff.create", input) as ContinuityView;
    const replay = await new WindowsContinuity(f.root, f.options).handle("windows.continuity.handoff.create", input) as ContinuityView; expect(replay.resultId).toBe(first.resultId); expect(replay.handoffs).toHaveLength(1);
    await expect(f.service.handle("windows.continuity.handoff.create", { ...input, notes: { ...notes, summary: "Different" } })).rejects.toThrow("其他内容");
  });
});

describe("decision reasoning, impacts and explicit reference publication", () => {
  it("validates actual affected goals and requires a chosen option plus rationale", async () => {
    const f = await setup(), view = await f.createDecision(), record = view.decisions[0];
    await expect(f.command("decision.save", { id: record.id, decisionRevision: record.revision, decision: { ...record.content, selectedOptionId: undefined } })).rejects.toThrow("选择方案");
    await expect(f.command("decision.save", { id: record.id, decisionRevision: record.revision, decision: { ...record.content, affectedItemIds: [uuid(999)] } })).rejects.toThrow("真实目标");
    expect((await f.service.read()).decisions[0].revision).toBe(1);
  });
  it("tracks changed goal impact, requires fresh review and records reopen, action and history revisions", async () => {
    const f = await setup(), record = (await f.createDecision()).decisions[0];
    f.workbench.items[0].brief = "Different requested outcome"; f.workbench.items[0].revision++;
    const check = await f.service.handle("windows.continuity.decision.check", { id: record.id }) as DecisionCheck; expect(check.impact[0].changed).toBe(true);
    f.workbench.items[0].revision++;
    await expect(f.command("decision.review", { id: record.id, fingerprint: check.fingerprint, outcome: "reopen", note: "Need reconsideration" })).rejects.toThrow("核对后变化");
    const fresh = await f.service.handle("windows.continuity.decision.check", { id: record.id }) as DecisionCheck;
    const reopened = await f.command("decision.review", { id: record.id, fingerprint: fresh.fingerprint, outcome: "reopen", note: "New outcome requires revisiting format" });
    expect(reopened.decisions[0].content.status).toBe("open"); expect(reopened.decisions[0].reviews).toHaveLength(1);
    const changed = structuredClone(reopened.decisions[0].content); changed.nextActions[0].done = true;
    await f.command("decision.save", { id: record.id, decisionRevision: reopened.decisions[0].revision, decision: changed });
    const history = await f.service.handle("windows.continuity.decision.history", { id: record.id }) as { revision: number }[]; expect(history.map(value => value.revision)).toEqual([1, 2, 3]);
    expect((await f.context.list()).notes).toHaveLength(0);
  });
  it("keeps explicit handoff decision snapshots immutable when registry decisions are revised", async () => {
    const f = await setup(), decision = (await f.createDecision()).decisions[0], selected = { ...source, decisionIds: [decision.id] };
    const frame = await f.service.handle("windows.continuity.handoff.preview", { source: selected }) as ContinuityFrame;
    const handoff = await f.command("handoff.create", { source: selected, fingerprint: frame.fingerprint, notes });
    await f.command("decision.save", { id: decision.id, decisionRevision: decision.revision, decision: { ...decision.content, rationale: "Updated justification" } });
    const check = await f.service.handle("windows.continuity.handoff.check", { id: handoff.resultId }) as HandoffCheck;
    expect(check.differences).toContain("交接引用的决策已变化或不可用"); expect((await f.service.read()).handoffs[0].frame.decisions[0].body).not.toContain("Updated justification");
  });
  it("publishes an explicit immutable knowledge candidate exactly once, without attaching a pack", async () => {
    const f = await setup(), record = (await f.createDecision()).decisions[0], revision = (await f.service.read()).revision;
    const input = { requestId: uuid(50), expectedRevision: revision, id: record.id, decisionRevision: record.revision };
    const result = await f.service.handle("windows.continuity.decision.publish", input) as ContinuityView;
    expect(result.publications[0].state).toBe("published");
    await new WindowsContinuity(f.root, f.options).handle("windows.continuity.decision.publish", input);
    const context = await f.context.list(); expect(context.notes).toHaveLength(1); expect(context.notes[0].body).toContain(record.id); expect(context.packs).toHaveLength(0); expect(f.workbench.items[0].contextPackIds).toEqual([]);
  });
  it("recovers knowledge saved before a lost continuity acknowledgement without creating another note", async () => {
    let failPublished = false;
    const f = await setup(async (file, text) => { if (failPublished && file.endsWith("windows-continuity.json") && String(text).includes('"state":"published"')) throw Error("continuity disk unavailable"); await atomicWrite(file, text); });
    const record = (await f.createDecision()).decisions[0]; failPublished = true;
    const input = { requestId: uuid(51), expectedRevision: (await f.service.read()).revision, id: record.id, decisionRevision: record.revision };
    await expect(f.service.handle("windows.continuity.decision.publish", input)).rejects.toThrow("unavailable");
    expect((await f.context.list()).notes).toHaveLength(1); expect((await f.service.read()).publications[0].state).toBe("pending");
    failPublished = false; const restarted = new WindowsContinuity(f.root, f.options), pending = (await restarted.read()).publications[0];
    const reconciled = await restarted.handle("windows.continuity.publication.reconcile", { requestId: uuid(52), expectedRevision: (await restarted.read()).revision, publicationId: pending.id, abandonIfMissing: false }) as ContinuityView;
    expect(reconciled.publications[0].state).toBe("published");
    await restarted.handle("windows.continuity.decision.publish", input); expect((await f.context.list()).notes).toHaveLength(1);
  });
});

it("preserves damaged continuity files and uses validated backup; non-Windows never writes", async () => {
  const f = await setup(); await f.createHandoff(); await f.createDecision();
  await fs.writeFile(f.service.store.file, "{broken"); const recovered = new WindowsContinuity(f.root, f.options), view = await recovered.read(); expect(view.issue).toContain("上一版");
  await recovered.handle("windows.continuity.handoff.archive", { requestId: uuid(70), expectedRevision: view.revision, id: view.handoffs[0].id, archived: true });
  expect((await fs.readdir(f.root)).some(file => file.includes(".invalid-"))).toBe(true);
  const linux = new WindowsContinuity(f.root, { ...f.options, platform: "linux" }); await expect(linux.read()).rejects.toThrow("仅在 Windows");
});

it("does not lose a confirmed handoff when the rename completed before acknowledgement failed", async () => {
  const f = await setup(async (file, text) => { await atomicWrite(file, text); if (file.endsWith("windows-continuity.json")) throw Error("reply lost after rename"); });
  const view = await f.createHandoff(); expect(view.handoffs).toHaveLength(1); expect((await new WindowsContinuity(f.root, f.options).read()).handoffs).toHaveLength(1);
});

it("rejects stale decision editor baselines even when the global revision has been refreshed", async () => {
  const f = await setup(), old = (await f.createDecision()).decisions[0];
  await f.command("decision.save", { id: old.id, decisionRevision: old.revision, decision: { ...old.content, context: "Saved by another window" } });
  await expect(f.command("decision.save", { id: old.id, decisionRevision: old.revision, decision: { ...old.content, rationale: "Local unsaved draft" } })).rejects.toThrow("编辑基线已有变化");
  expect((await f.service.read()).decisions[0].content.context).toBe("Saved by another window");
});

it("tracks changed source-run evidence separately from affected goal definition and resets only after explicit review", async () => {
  const f = await setup(), record = (await f.createDecision()).decisions[0];
  expect((await f.service.handle("windows.continuity.decision.check", { id: record.id }) as DecisionCheck).sources[0].changed).toBe(false);
  f.workbench.runViews[0].evidenceFingerprint = "e".repeat(64);
  const check = await f.service.handle("windows.continuity.decision.check", { id: record.id }) as DecisionCheck;
  expect(check.impact[0].changed).toBe(false); expect(check.sources[0].changed).toBe(true);
  await f.command("decision.review", { id: record.id, fingerprint: check.fingerprint, outcome: "affirm", note: "I inspected the updated evidence" });
  expect((await f.service.handle("windows.continuity.decision.check", { id: record.id }) as DecisionCheck).sources[0].changed).toBe(false);
});

it("refuses a contradictory scheduler projection instead of freezing a falsely coherent handoff", async () => {
  const f = await setup(); f.snapshot.jobs[0].state = "running";
  await expect(f.service.handle("windows.continuity.handoff.preview", { source })).rejects.toThrow("现场正在变化");
  expect((await f.service.read()).handoffs).toHaveLength(0);
});
