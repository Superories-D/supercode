import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { workbenchFingerprint } from "../src/main/windows-workbench-store";
import { feedbackDocumentSchema, type FeedbackView, type FeedbackResponse, type FeedbackDecision, type FeedbackDetail } from "../src/shared/windows-feedback";
import { blankFeedbackDraft, feedbackDraftKey, feedbackPendingKey, feedbackPendingSchema, readFeedbackDraft, readFeedbackPending, persistFeedbackDraft, persistFeedbackPending, clearFeedbackPending, retainFeedbackLocal, feedbackPendingResult, latestFeedbackDecision, feedbackReworkEligibility, feedbackExportCancelled, feedbackResponseDetailMatches, type FeedbackPending, type FeedbackRecoveryStorage } from "../src/renderer/windows-feedback-draft";
const hash = "a".repeat(64), changedHash = "b".repeat(64), projectId = randomUUID(), packageId = randomUUID();
const document = feedbackDocumentSchema.parse({ format: "codex-relay-review-feedback", version: 1, id: randomUUID(), reviewId: randomUUID(), requestFingerprint: hash, deliveryId: randomUUID(), deliveryManifestSha256: hash, reviewer: "Declared reviewer", submittedAt: 1, entries: [{ id: randomUUID(), target: { kind: "overall" }, verdict: "request-changes", comment: "Please handle recovery" }, { id: randomUUID(), target: { kind: "overall" }, verdict: "accept", comment: "I accept this part" }] });
const response = (): FeedbackResponse => ({ id: document.id, packageId, manifestSha256: hash, projectId, workId: randomUUID(), runId: randomUUID(), receivedAt: 2, document, rawText: JSON.stringify(document), rawSha256: hash, fingerprint: hash });
const view = (): FeedbackView => ({ version: 1, revision: 9, responses: [response()], decisions: [], receipts: [], packages: { revision: 10, entries: [{ id: packageId, requestId: randomUUID(), intentFingerprint: hash, projectId, ownerId: document.reviewId, title: "Frozen request", createdAt: 1, status: "ready", manifestSha256: hash, files: [], totalBytes: 0 }], exports: [] } });
function storage(initial: Record<string, string> = {}) { const values = new Map(Object.entries(initial)); const adapter: FeedbackRecoveryStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: key => { values.delete(key); } }; return { values, adapter }; }
function capture(): FeedbackPending { return feedbackPendingSchema.parse({ version: 1, projectId, packageId, kind: "capture", input: { requestId: randomUUID(), expectedRevision: 0, previewId: randomUUID(), fingerprint: hash } }); }
function importCommand(duplicateResponseId?: string): FeedbackPending { return feedbackPendingSchema.parse({ version: 1, projectId, packageId, kind: "import", externalId: document.id, rawSha256: hash, ...(duplicateResponseId ? { duplicateResponseId } : {}), input: { requestId: randomUUID(), expectedRevision: 0, previewId: randomUUID(), fingerprint: hash } }); }
function decision(kind: FeedbackDecision["decision"], revision: number): FeedbackDecision { return { id: randomUUID(), requestId: randomUUID(), responseId: document.id, entryId: document.entries[0].id, revision, responseFingerprint: hash, decision: kind, note: `Owner reason ${revision}`, createdAt: 3 }; }

it("retains the complete original capture, import, decision and export commands without changing their observed revisions", () => {
  const chosen = decision("adopt", 1), commands = [capture(), importCommand(), feedbackPendingSchema.parse({ version: 1, projectId, packageId, kind: "decide", input: { requestId: chosen.requestId, expectedRevision: 0, responseId: chosen.responseId, entryId: chosen.entryId, responseFingerprint: chosen.responseFingerprint, decision: chosen.decision, note: chosen.note } }), feedbackPendingSchema.parse({ version: 1, projectId, packageId, kind: "export", manifestSha256: hash, input: { requestId: randomUUID(), previewId: randomUUID(), fingerprint: hash } })];
  for (const command of commands) { const { adapter } = storage(); persistFeedbackPending(adapter, command); expect(readFeedbackPending(adapter, projectId).value).toEqual(command); persistFeedbackPending(adapter, command); clearFeedbackPending(adapter, command); expect(readFeedbackPending(adapter, projectId).value).toBeUndefined(); }
});
it("does not overwrite a different unconfirmed request or retire its marker using a new identity", () => {
  const { adapter } = storage(), original = capture(), changed = capture(); persistFeedbackPending(adapter, original);
  expect(() => persistFeedbackPending(adapter, changed)).toThrow("另一条"); expect(() => clearFeedbackPending(adapter, changed)).toThrow("另一条"); expect(readFeedbackPending(adapter, projectId).value).toEqual(original);
});
it("keeps malformed or foreign-project records intact and prevents silent replacement", () => {
  const wrong = capture(); wrong.projectId = randomUUID(); const raw = JSON.stringify(wrong), { adapter, values } = storage({ [feedbackPendingKey(projectId)]: raw });
  expect(readFeedbackPending(adapter, projectId)).toMatchObject({ raw, issue: expect.any(String) }); expect(() => persistFeedbackPending(adapter, capture())).toThrow("无法恢复"); expect(values.get(feedbackPendingKey(projectId))).toBe(raw);
  values.set(feedbackDraftKey(projectId), "{ damaged"); expect(readFeedbackDraft(adapter, projectId).raw).toBe("{ damaged"); expect(() => persistFeedbackDraft(adapter, blankFeedbackDraft(projectId, "en"))).toThrow("无法恢复");
});
it("requires a confirmed local write before a command may be sent and does not discard records when retention fails", () => {
  const real = storage(), broken = { ...real.adapter, setItem: () => {} };
  expect(() => persistFeedbackPending(broken, capture())).toThrow("尚未发送"); expect(() => persistFeedbackDraft(broken, blankFeedbackDraft(projectId, "en"))).toThrow("可靠保存");
  real.values.set(feedbackPendingKey(projectId), "original unknown request"); expect(() => retainFeedbackLocal(broken, projectId, "pending", randomUUID())).toThrow("未能保留"); expect(real.values.get(feedbackPendingKey(projectId))).toBe("original unknown request");
});
it("retains original recovery material before explicit reconciliation removes an unknown marker", () => {
  const command = capture(), { adapter, values } = storage(); persistFeedbackPending(adapter, command); const suffix = randomUUID(); retainFeedbackLocal(adapter, projectId, "pending", suffix);
  expect(adapter.getItem(feedbackPendingKey(projectId))).toBeNull(); expect(values.get(`${feedbackPendingKey(projectId)}:retained:${suffix}`)).toBe(JSON.stringify(command));
});
it("keeps independent author, per-entry decision and rework drafts bound to their original response", () => {
  const { adapter } = storage(), draft = blankFeedbackDraft(projectId, "ja"); draft.request.questions = "Unfinished question\n"; draft.decisions.push({ responseId: document.id, entryId: document.entries[0].id, responseFingerprint: hash, decision: "clarify", note: "Explain recovery first" }); draft.rework.push({ responseId: document.id, responseFingerprint: hash, entryIds: [document.entries[0].id] });
  persistFeedbackDraft(adapter, draft); expect(readFeedbackDraft(adapter, projectId).value).toEqual(draft); expect(readFeedbackDraft(adapter, randomUUID()).value).toBeUndefined();
});
it("distinguishes a copying, failed or completed capture without falsely accepting an incomplete package", () => {
  const command = capture(), state = view(); expect(feedbackPendingResult(command, state).state).toBe("absent"); state.packages.active = { id: packageId, kind: "capture" }; expect(feedbackPendingResult(command, state).state).toBe("active"); state.packages.entries[0].requestId = command.input.requestId;
  for (const [status, expected] of [["copying", "active"], ["failed", "failed"], ["interrupted", "failed"], ["ready", "confirmed"]] as const) { state.packages.entries[0].status = status; expect(feedbackPendingResult(command, state).state).toBe(expected); }
  state.packages.entries[0].projectId = randomUUID(); expect(() => feedbackPendingResult(command, state)).toThrow("其他项目");
});
it("accepts an import receipt only for the original file or the explicitly previewed semantic duplicate", () => {
  const command = importCommand(), state = view(); state.receipts.push({ requestId: command.input.requestId, kind: "import", fingerprint: hash, resultId: document.id, resultFingerprint: workbenchFingerprint(state.responses[0]) }); expect(feedbackPendingResult(command, state)).toMatchObject({ state: "confirmed", responseId: document.id });
  state.responses[0].rawSha256 = changedHash; expect(() => feedbackPendingResult(command, state)).toThrow("原文件"); const duplicate = importCommand(document.id); state.receipts[0].requestId = duplicate.input.requestId; state.receipts[0].resultFingerprint = workbenchFingerprint(state.responses[0]); expect(feedbackPendingResult(duplicate, state).state).toBe("confirmed"); state.responses[0].document = { ...document, id: randomUUID() }; expect(() => feedbackPendingResult(duplicate, state)).toThrow("原文件");
});
it("reconciles an old saved decision without replaying it over a later decision", () => {
  const state = view(), original = decision("adopt", 1), later = decision("decline", 2); state.decisions = [original, later]; state.receipts.push({ requestId: original.requestId, kind: "decision", fingerprint: hash, resultId: original.id, resultFingerprint: workbenchFingerprint(original) });
  const command = feedbackPendingSchema.parse({ version: 1, projectId, packageId, kind: "decide", input: { requestId: original.requestId, expectedRevision: 0, responseId: original.responseId, entryId: original.entryId, responseFingerprint: original.responseFingerprint, decision: original.decision, note: original.note } });
  expect(feedbackPendingResult(command, state).state).toBe("confirmed"); expect(latestFeedbackDecision(state.decisions, document.id, original.entryId)?.decision).toBe("decline"); expect(feedbackReworkEligibility(state.responses[0], state.decisions, [original.entryId]).valid).toBe(false);
  state.decisions[0].note = "different saved content"; expect(() => feedbackPendingResult(command, state)).toThrow("原提交");
});
it("binds a ZIP export receipt to the original package, manifest and exact export preview", () => {
  const command = feedbackPendingSchema.parse({ version: 1, projectId, packageId, kind: "export", manifestSha256: hash, input: { requestId: randomUUID(), previewId: randomUUID(), fingerprint: hash } }), state = view();
  if (command.kind !== "export") throw Error("fixture");
  state.packages.exports.push({ requestId: command.input.requestId, packageId, intentFingerprint: hash, previewId: command.input.previewId, fingerprint: hash, destination: "C:\\Review.zip", createdAt: 1, state: "publishing" }); expect(feedbackPendingResult(command, state).state).toBe("active"); state.packages.exports[0].state = "ready"; expect(feedbackPendingResult(command, state).state).toBe("confirmed"); state.packages.entries[0].manifestSha256 = changedHash; expect(() => feedbackPendingResult(command, state)).toThrow("固定清单");
});
it("allows rework selection only for unique change requests with the current adopt decision", () => {
  const first = decision("adopt", 1), second = { ...decision("adopt", 1), entryId: document.entries[1].id }, current = response();
  expect(feedbackReworkEligibility(current, [first, second], [first.entryId])).toMatchObject({ eligible: [first.entryId], valid: true }); expect(feedbackReworkEligibility(current, [first, second], [second.entryId]).valid).toBe(false); expect(feedbackReworkEligibility(current, [first], [first.entryId, first.entryId]).valid).toBe(false); expect(feedbackReworkEligibility(current, [first, decision("clarify", 2)], [first.entryId]).valid).toBe(false);
});

it("clears an explicit native save cancellation without requiring a nonexistent receipt and permits a later fresh export", () => {
  const { adapter } = storage();
  for (const answer of [{ canceled: true }, { cancelled: true }, { saved: false }]) {
    const command = feedbackPendingSchema.parse({ version: 1, projectId, packageId, kind: "export", manifestSha256: hash, input: { requestId: randomUUID(), previewId: randomUUID(), fingerprint: hash } });
    persistFeedbackPending(adapter, command); expect(feedbackExportCancelled(answer)).toBe(true); clearFeedbackPending(adapter, command); expect(readFeedbackPending(adapter, projectId).value).toBeUndefined();
  }
  for (const answer of [undefined, null, {}, { canceled: false }, { canceled: "true" }, { state: "failed", issue: "archive write failed" }, { state: "ready" }]) expect(feedbackExportCancelled(answer)).toBe(false);
});

it("does not attach received feedback to a different package, project, goal, run or request fingerprint", () => {
  const original = response(), detail = { entry: { id: packageId, manifestSha256: hash, projectId }, payload: { id: document.reviewId, fingerprint: hash, delivery: { id: document.deliveryId, manifestSha256: hash, projectId, workId: original.workId, runId: original.runId } } } as FeedbackDetail;
  expect(feedbackResponseDetailMatches(original, detail)).toBe(true);
  const mutate = [(value: FeedbackDetail) => { value.entry.id = randomUUID(); }, (value: FeedbackDetail) => { value.entry.manifestSha256 = changedHash; }, (value: FeedbackDetail) => { value.payload.fingerprint = changedHash; }, (value: FeedbackDetail) => { value.payload.delivery.projectId = randomUUID(); }, (value: FeedbackDetail) => { value.payload.delivery.workId = randomUUID(); }, (value: FeedbackDetail) => { value.payload.delivery.runId = randomUUID(); }, (value: FeedbackDetail) => { value.payload.delivery.id = randomUUID(); }];
  for (const change of mutate) { const altered = structuredClone(detail); change(altered); expect(feedbackResponseDetailMatches(original, altered)).toBe(false); }
  expect(original.rawText).toBe(JSON.stringify(document));
});
