import { expect, it } from "vitest";
import { windowsProjectProfileSchema, windowsWorkItemContentSchema, windowsWorkRunSchema, type WindowsRunView } from "../src/shared/windows-workbench";
import { clearMissionPending, missionExecutionDraftKey, missionPendingBody, missionPendingKey, missionPendingSchema, missionSamePending, persistMissionExecutionDraft, persistMissionPending, readMissionExecutionDraft, readMissionPending, reconcileMissionPending, restoreMissionExecutionDraft, retainInvalidMissionDraft, type MissionExecutionDraft, type MissionRecoveryStorage } from "../src/renderer/windows-mission-recovery";

const id = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
function memory() { const values = new Map<string, string>(); return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } }; }
const project = windowsProjectProfileSchema.parse({ id: id(1), revision: 1, name: "Verified work", cwd: "C:\\Work", createdAt: 1, updatedAt: 1 });
const criterion = { id: id(4), kind: "manual", text: "User completed the workflow", required: true };
const content = windowsWorkItemContentSchema.parse({ projectId: project.id, title: "Review", brief: "Use actual files", criteria: [criterion], steps: [{ id: id(3), title: "Inspect", prompt: "Read actual files", criteria: [{ ...criterion, id: id(5) }] }] });
const run = windowsWorkRunSchema.parse({ id: id(6), requestId: id(7), fingerprint: "a".repeat(64), workItemRevision: 1, projectRevision: 1, createdAt: 2, state: "ready", jobs: [{ stepId: id(3), jobId: id(8) }], frozen: { project, item: content, inputs: [{ title: "Inspect", prompt: "Actual instruction", cwd: project.cwd, mode: "cli", model: "", effort: "medium", bucket: "codex", sandbox: "readOnly", approvalPolicy: "on-request" }], dependencies: [[]], context: { ids: [], prompt: "", fingerprint: "b".repeat(64) } } });
const view: WindowsRunView = { itemId: id(2), runId: run.id, state: "awaiting-review", jobs: [{ stepId: id(3), jobId: id(8), title: "Inspect", state: "completed", gate: "automatic", approved: true, released: true, recoveryRequired: false, evidenceFingerprint: "d".repeat(64) }], blockers: [], evidenceFingerprint: "c".repeat(64), allowed: { start: false, pause: false, review: true, retryAdmission: false, approve: [] } };
const draft = (): MissionExecutionDraft => ({ version: 1, itemId: id(2), runId: run.id, scope: "", outcome: "accept", note: "User checked the actual result", outcomes: { [id(4)]: "accepted" }, evidence: [{ id: id(20), sha256: "e".repeat(64) }], fingerprint: view.evidenceFingerprint, decisionTitle: "Format", decisionDetail: "Choose the reviewed format", gate: { stepId: id(3), note: "Limit write scope" } });

it("restores per-run text and exact criterion decisions, while changed evidence invalidates only prior verification choices", () => {
  const storage = memory(); persistMissionExecutionDraft(storage, draft());
  const recovered = readMissionExecutionDraft(storage, id(2), run.id); expect(recovered.issue).toBeUndefined();
  expect(restoreMissionExecutionDraft(recovered.value, id(2), run, view)).toEqual({ draft: draft(), stale: false });
  const changed = restoreMissionExecutionDraft(recovered.value, id(2), run, { ...view, evidenceFingerprint: "f".repeat(64) });
  expect(changed.stale).toBe(true); expect(changed.draft.outcomes).toEqual({}); expect(changed.draft.evidence).toEqual([]);
  expect(changed.draft.note).toBe(draft().note); expect(changed.draft.decisionDetail).toBe(draft().decisionDetail); expect(changed.draft.gate).toEqual(draft().gate);
  expect(readMissionExecutionDraft(storage, id(2), id(99)).value).toBeUndefined();
});

it("binds stage review to the stage fingerprint and refuses to carry it to a missing scope or unknown projection", () => {
  const stage = { ...draft(), scope: id(3), fingerprint: "d".repeat(64), outcomes: { [id(5)]: "accepted" as const } };
  expect(restoreMissionExecutionDraft(stage, id(2), run, view).stale).toBe(false);
  const absent = restoreMissionExecutionDraft({ ...stage, scope: id(99) }, id(2), run, view); expect(absent.draft.scope).toBe(""); expect(absent.draft.outcomes).toEqual({}); expect(absent.stale).toBe(true);
  expect(restoreMissionExecutionDraft(stage, id(2), run).draft.evidence).toEqual([]);
});

it("preserves corrupted draft bytes, blocks overwrites, and only resets after a verified retained copy", () => {
  const storage = memory(), key = missionExecutionDraftKey(id(2), run.id), original = "{broken recovery content"; storage.setItem(key, original);
  expect(readMissionExecutionDraft(storage, id(2), run.id)).toMatchObject({ raw: original, issue: expect.any(String) });
  expect(() => persistMissionExecutionDraft(storage, draft())).toThrow("原记录已保留"); expect(storage.getItem(key)).toBe(original);
  retainInvalidMissionDraft(storage, id(2), run.id); expect([...storage.values.values()]).toContain(original);
  persistMissionExecutionDraft(storage, draft()); expect(readMissionExecutionDraft(storage, id(2), run.id).value?.note).toBe(draft().note);
});

it("keeps the complete original review request across reopening and blocks changed payloads and unrelated controls", () => {
  const storage = memory(), request = missionPendingSchema.parse({ command: "windows.workbench.review.submit", payload: { requestId: id(30), expectedRevision: 5, id: id(2), runId: run.id, outcome: "accept", note: "Verified result", criteria: [{ criterionId: id(4), outcome: "accepted" }], evidenceFingerprint: view.evidenceFingerprint, verificationEvidence: draft().evidence } });
  persistMissionPending(storage, id(2), run.id, request);
  const restored = readMissionPending(storage, id(2), run.id).value!; expect(restored).toEqual(request); expect(missionPendingBody(restored)).toMatchObject({ evidenceFingerprint: view.evidenceFingerprint, verificationEvidence: draft().evidence });
  expect(missionSamePending(request, missionPendingSchema.parse({ command: request.command, payload: { ...request.payload } }))).toBe(true);
  expect(() => persistMissionPending(storage, id(2), run.id, missionPendingSchema.parse({ ...request, payload: { ...request.payload, requestId: id(31), expectedRevision: 6 } }))).toThrow("另一条执行请求");
  expect(() => clearMissionPending(storage, id(2), run.id, id(31))).toThrow("另一条执行请求");
  clearMissionPending(storage, id(2), run.id, id(30)); expect(readMissionPending(storage, id(2), run.id).value).toBeUndefined();
});

it("does not acknowledge writes when storage fails or cannot read back the persisted bytes", () => {
  const storage = memory(); const denied: MissionRecoveryStorage = { ...storage, setItem: () => { throw Error("storage unavailable"); } };
  expect(() => persistMissionExecutionDraft(denied, draft())).toThrow("unavailable");
  const request = missionPendingSchema.parse({ command: "windows.workbench.run.start", payload: { requestId: id(40), expectedRevision: 2, id: id(2), runId: run.id } });
  expect(() => persistMissionPending({ ...storage, setItem: () => {} }, id(2), run.id, request)).toThrow("未能可靠保存");
  expect(() => persistMissionPending(denied, id(2), run.id, request)).toThrow("unavailable"); expect(storage.values.size).toBe(0);
});

it("quarantines invalid control requests and uses a separate exact preparation request identity", () => {
  const storage = memory(), key = missionPendingKey(id(2), run.id), original = JSON.stringify({ command: "job.start", payload: { id: id(8) } }); storage.setItem(key, original);
  expect(readMissionPending(storage, id(2), run.id).issue).toContain("无法恢复");
  const request = missionPendingSchema.parse({ command: "windows.workbench.run.prepare", payload: { requestId: id(50), expectedRevision: 2, id: id(2), expectedProjectRevision: 3 } });
  persistMissionPending(storage, id(2), undefined, request); expect(readMissionPending(storage, id(2)).value).toEqual(request);
  expect(() => persistMissionPending(storage, id(2), run.id, request)).toThrow("不匹配");
  reconcileMissionPending(storage, id(2), run.id); expect([...storage.values.values()]).toContain(original); expect(readMissionPending(storage, id(2), run.id).value).toBeUndefined();
  expect(readMissionPending(storage, id(2)).value).toEqual(request);
});
