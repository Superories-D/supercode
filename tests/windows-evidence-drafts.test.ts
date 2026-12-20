import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { traceReportSchema, type TraceState } from "../src/shared/windows-traceability";
import { traceDraftSchema, traceDraftFromReport, traceDraftStatus, rebaseTraceDraft, tracePendingSchema, tracePendingResult } from "../src/renderer/windows-traceability-draft";
import { baselinePendingSchema, baselinePendingResult, baselineDraftMatches, baselineDraftSchema } from "../src/renderer/windows-evidence-drafts";
import { evidenceNoteFor, evidenceNotesSchema, evidencePendingSchema } from "../src/renderer/windows-evidence-search-draft";
import type { BaselineState } from "../src/shared/windows-baselines";
const digest = "a".repeat(64), changedDigest = "b".repeat(64);
function report() { const stepId = randomUUID(), criterionId = randomUUID(); return traceReportSchema.parse({ id: randomUUID(), itemId: randomUUID(), projectId: randomUUID(), checkedAt: 1, planFingerprint: digest, sourceFingerprint: digest, fingerprint: digest, mappingCurrent: false, currentGoalMatches: true, rows: [{ key: `goal:${criterionId}`, criterion: { id: criterionId, kind: "manual", text: "Reviewed outcome", required: true }, ownerIds: [stepId], human: "unverified", stageStates: [{ stepId, title: "Implementation", state: "draft" }] }], gaps: [], orphanStepIds: [] }); }
it("restores responsibility edits and notes without allowing an audit to use a different unsaved mapping", () => {
  const source = report(), draft = traceDraftFromReport(source, "Remaining review notes"); draft.links[0].stepIds = [];
  const restored = traceDraftSchema.parse(JSON.parse(JSON.stringify(draft))); expect(restored.note).toBe(draft.note); expect(traceDraftStatus(restored, source)).toMatchObject({ linksChanged: true, dirty: true, canAudit: false }); expect(source.rows[0].ownerIds).toHaveLength(1);
  const stable = traceDraftFromReport(source, "A saved mapping, still drafting a note"); expect(traceDraftStatus(stable, source).canAudit).toBe(true);
});
it("requires explicit rebase after a saved mapping changes and includes newly added criteria without losing old edits", () => {
  const original = report(), draft = traceDraftFromReport(original, "Keep this note"), fresh = structuredClone(original); draft.links[0].stepIds = []; fresh.planFingerprint = changedDigest; const criterionId = randomUUID(); fresh.rows.push({ ...fresh.rows[0], key: `goal:${criterionId}`, criterion: { ...fresh.rows[0].criterion, id: criterionId } });
  expect(traceDraftStatus(draft, fresh)).toMatchObject({ sourceChanged: true, canAudit: false, canRebase: true }); const rebased = rebaseTraceDraft(draft, fresh); expect(rebased.links).toHaveLength(2); expect(rebased.links[0].stepIds).toEqual([]); expect(rebased.note).toBe(draft.note); expect(traceDraftStatus(rebased, fresh).sourceChanged).toBe(false);
  fresh.runId = randomUUID(); expect(traceDraftStatus(draft, fresh).canRebase).toBe(false);
});
it("does not silently drop a deleted criterion or apply a local draft to another goal", () => {
  const original = report(), draft = traceDraftFromReport(original), removed = { ...original, rows: [] }; expect(() => rebaseTraceDraft(draft, removed)).toThrow("逐项合并");
  const other = { ...original, itemId: randomUUID() }; expect(traceDraftStatus(draft, other)).toMatchObject({ sourceChanged: true, canAudit: false, canRebase: false });
});
it("uses a durable trace receipt and verifies its target before retiring an unconfirmed operation", () => {
  const source = report(), requestId = randomUUID(), input = { requestId, expectedRevision: 0, itemId: source.itemId, planFingerprint: source.planFingerprint, links: traceDraftFromReport(source).links }, pending = tracePendingSchema.parse({ version: 1, itemId: source.itemId, kind: "mapping", input });
  const state: TraceState = { version: 1, revision: 0, mappings: [], audits: [], receipts: [] }; expect(tracePendingResult(pending, state)).toBe("absent"); const mapping = { id: randomUUID(), itemId: source.itemId, planFingerprint: source.planFingerprint, links: input.links, createdAt: 1 }; state.mappings.push(mapping); state.receipts.push({ requestId, fingerprint: digest, resultId: mapping.id }); expect(tracePendingResult(pending, state)).toBe("saved"); mapping.itemId = randomUUID(); expect(() => tracePendingResult(pending, state)).toThrow("当前目标"); expect(tracePendingSchema.safeParse({ ...pending, itemId: randomUUID() }).success).toBe(false);
});
it("restores the exact baseline capture and archive commands, including an acknowledged archive subsequently reopened", () => {
  const itemId = randomUUID(), baselineId = randomUUID(), requestId = randomUUID(), capture = baselinePendingSchema.parse({ version: 1, itemId, baselineId, kind: "capture", input: { previewId: baselineId, expectedRevision: 0 } });
  const state: BaselineState = { version: 1, revision: 3, baselines: [{ id: baselineId, itemId, projectId: randomUUID(), title: "File baseline", createdAt: 1, projectRevision: 1, itemFingerprint: digest, cwd: "C:\\Project", fingerprint: digest, files: [{ path: "result.txt", status: "missing", representation: "missing" }] }], decisions: [], receipts: [{ id: baselineId, requestId, fingerprint: digest, kind: "archive" }] };
  expect(baselinePendingResult(capture, state)).toBe("saved"); const archive = baselinePendingSchema.parse({ version: 1, itemId, baselineId, kind: "archive", input: { id: baselineId, requestId, expectedRevision: 1, archived: true } }); expect(baselinePendingResult(archive, state)).toBe("saved"); expect(state.baselines[0].archivedAt).toBeUndefined();
  state.baselines[0].itemId = randomUUID(); expect(() => baselinePendingResult(capture, state)).toThrow("当前目标");
});
it("retains separate baseline notes and refuses to apply a conclusion to a new file observation without explicit adoption", () => {
  const baselineId = randomUUID(), draft = baselineDraftSchema.parse({ version: 1, itemId: randomUUID(), capture: { title: "Source baseline", paths: "source.ts", runId: "" }, decisions: [{ baselineId, comparisonFingerprint: digest, outcome: "needs-review", note: "Need to inspect removal" }, { baselineId: randomUUID(), comparisonFingerprint: digest, outcome: "rework", note: "Another file scope" }] });
  expect(baselineDraftMatches(draft.decisions[0], baselineId, digest)).toBe(true); expect(baselineDraftMatches(draft.decisions[0], baselineId, changedDigest)).toBe(false); expect(baselineDraftMatches(draft.decisions[0], randomUUID(), digest)).toBe(false); expect(draft.decisions[1].note).toBe("Another file scope");
});
it("keeps a search note on its exact source fingerprint and recovers bookmark removals with their original request", () => {
  const notes = evidenceNotesSchema.parse([{ key: "work:goal/a", fingerprint: digest, note: "Reason to reuse" }]); expect(evidenceNoteFor(notes, "work:goal/a", digest).current?.note).toBe("Reason to reuse"); expect(evidenceNoteFor(notes, "work:goal/a", changedDigest)).toEqual({ current: undefined, stale: notes[0] }); expect(evidenceNoteFor(notes, "work:goal/b", digest)).toEqual({ current: undefined, stale: undefined });
  const requestId = randomUUID(), pending = evidencePendingSchema.parse({ kind: "remove", input: { id: randomUUID(), requestId, expectedRevision: 2 } }); expect(evidencePendingSchema.parse(JSON.parse(JSON.stringify(pending))).input.requestId).toBe(requestId);
});
