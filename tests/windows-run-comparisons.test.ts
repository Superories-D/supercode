import { beforeEach, afterEach, it, expect } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { WindowsRunComparisons } from "../src/main/windows-run-comparisons";
import type { Job } from "../src/shared/types";
import { windowsWorkRunSchema, type WindowsWorkItemView, type WindowsWorkItemContent } from "../src/shared/windows-workbench";
import { workbenchFingerprint as hash } from "../src/main/windows-workbench-store";
import { atomicWrite } from "../src/core/store";
import { itemContent, projectContent, planInput } from "./windows-workbench-fixture";
let root: string, view: WindowsWorkItemView, jobs: Job[], clock: number;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-run-comparison-")); const projectId = randomUUID(), project = { ...projectContent(root), id: projectId, revision: 1, createdAt: 1, updatedAt: 1 }, content = itemContent(projectId, 2); jobs = []; clock = 1000;
  const makeRun = (item: WindowsWorkItemContent, at: number) => {
    const frozen = { project, item, inputs: item.steps.map(step => ({ ...planInput(root), prompt: step.prompt })), dependencies: item.steps.map(() => []), context: { ids: [], prompt: "", fingerprint: hash("") } }, links = item.steps.map(step => ({ stepId: step.id, jobId: randomUUID() }));
    const run = windowsWorkRunSchema.parse({ id: randomUUID(), requestId: randomUUID(), fingerprint: hash(frozen), workItemRevision: at, projectRevision: 1, createdAt: at, state: "awaiting-review", frozen, jobs: links });
    jobs.push(...links.map(link => ({ ...planInput(root), id: link.jobId, state: "completed" as const, rotations: 0, createdAt: at, updatedAt: at + 100, completion: { revision: 1, startedAt: at, finishedAt: at + 100 } }))); return run;
  };
  const original = makeRun(content, 1), next = structuredClone(content); next.steps[0].prompt += " Improved interaction"; next.criteria.push({ id: randomUUID(), kind: "manual", text: "Keyboard flow works", required: true }); const changed = makeRun(next, 2);
  view = { project, item: { ...next, id: randomUUID(), revision: 2, createdAt: 1, updatedAt: 2, runs: [original, changed], reviews: [], decisions: [] }, runs: [] };
  view.runs = view.item.runs.map(run => ({ itemId: view.item.id, runId: run.id, state: "awaiting-review", evidenceFingerprint: hash(run.id), blockers: [], jobs: run.jobs.map((link, index) => ({ ...link, title: run.frozen.item.steps[index].title, state: "completed", evidenceFingerprint: hash(link.jobId), gate: "automatic", approved: true, released: true, recoveryRequired: false })), allowed: { start: false, pause: false, review: true, retryAdmission: false, approve: [] } }));
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
const service = (write?: typeof atomicWrite) => new WindowsRunComparisons({ root: path.join(root, "data"), item: async () => structuredClone(view), jobs: () => jobs, now: () => clock, write });
const selection = () => ({ itemId: view.item.id, leftRunId: view.item.runs[0].id, rightRunId: view.item.runs[1].id });
it("compares immutable requirements by stable identity and keeps unchanged stage definitions distinct from output evidence", async () => {
  const s = service(), before = JSON.stringify(view), result = await s.preview(selection()); expect(result.rows.find(row => row.key === `stage/${view.item.steps[0].id}`)?.state).toBe("changed"); expect(result.rows.find(row => row.key === `stage/${view.item.steps[1].id}`)?.state).toBe("same"); expect(result.rows.find(row => row.key === `criterion/${view.item.criteria[1].id}`)?.state).toBe("added"); expect(result.rows.find(row => row.kind === "context")?.state).toBe("same"); expect(JSON.stringify(view)).toBe(before); expect((await s.read({ itemId: view.item.id })).conclusions).toHaveLength(0);
});
it("uses reported usage and recorded completed-stage durations with explicit unknown counts", async () => {
  jobs[0].tokenUsage = { totalTokens: 350, inputTokens: 250, outputTokens: 100, cachedInputTokens: 20 }; delete jobs[1].completion; const result = await service().preview(selection()); expect(result.left.reportedTokens).toBe(350); expect(result.left.jobsWithoutUsage).toBe(1); expect(result.left.completedStageMs).toBe(100); expect(result.left.jobsWithoutDuration).toBe(1); expect(result.right.jobsWithoutUsage).toBe(2);
});
it("rejects same-run and foreign-run comparisons instead of comparing unrelated goals", async () => {
  const s = service(); await expect(s.preview({ ...selection(), rightRunId: selection().leftRunId })).rejects.toThrow("不同"); await expect(s.preview({ ...selection(), rightRunId: randomUUID() })).rejects.toThrow("确实存在");
});
it("revalidates both runtime evidence and human reviews before saving a conclusion", async () => {
  const s = service(), result = await s.preview(selection()), command = { requestId: randomUUID(), expectedRevision: 0, comparisonId: result.id, decision: "investigate", note: "A review of both real runs" };
  jobs[0].lastError = "Later runtime observation"; await expect(s.conclude(command)).rejects.toThrow("已变化"); const refreshed = await s.preview(selection()); view.item.reviews.push({ id: randomUUID(), runId: view.item.runs[1].id, outcome: "request-changes", note: "Changed review", criteria: [], evidenceFingerprint: view.runs[1].evidenceFingerprint, createdAt: clock, verificationEvidence: [] }); await expect(s.conclude({ ...command, comparisonId: refreshed.id })).rejects.toThrow("已变化");
});
it("persists exact conclusions, replays receipt after restart and refuses changed request reuse", async () => {
  const s = service(), comparison = await s.preview(selection()), command = { requestId: randomUUID(), expectedRevision: 0, comparisonId: comparison.id, decision: "rework", note: "The first stage needs refinement" }, record = await s.conclude(command);
  expect((await service().conclude(command))?.id).toBe(record!.id); await expect(s.conclude({ ...command, note: "other" })).rejects.toThrow("编号"); expect((await service().read({ itemId: view.item.id })).conclusions[0].comparison.fingerprint).toBe(comparison.fingerprint);
});
it("turns a saved comparison into an explicit rework draft for changed right-side stages without modifying work", async () => {
  const s = service(), comparison = await s.preview(selection()), record = await s.conclude({ requestId: randomUUID(), expectedRevision: 0, comparisonId: comparison.id, decision: "rework", note: "Improve stage one" }), before = JSON.stringify(view), draft = await s.rework({ id: record!.id });
  expect(draft.stepIds).toEqual([view.item.steps[0].id]); expect(draft.runId).toBe(view.item.runs[1].id); expect(draft.reason).toContain(comparison.fingerprint); expect(JSON.stringify(view)).toBe(before); const exported = JSON.parse((await s.export({ id: record!.id })).content); expect(exported.conclusion.comparison).toEqual(JSON.parse(JSON.stringify(comparison)));
});
it("expires unconfirmed previews but preserves older confirmed comparisons", async () => {
  const s = service(), comparison = await s.preview(selection()); clock += 600001; await expect(s.conclude({ requestId: randomUUID(), expectedRevision: 0, comparisonId: comparison.id, decision: "investigate", note: "late" })).rejects.toThrow("过期");
});
it("reconciles a committed write and rejects modification of the fixed comparison evidence", async () => {
  const s = service(async (file, data) => { await atomicWrite(file, data); if (file.endsWith("windows-run-comparisons.json")) throw Error("lost ack"); }), comparison = await s.preview(selection()); await s.conclude({ requestId: randomUUID(), expectedRevision: 0, comparisonId: comparison.id, decision: "retain-left", note: "Preserve old evidence" });
  expect((await service().read({ itemId: view.item.id })).conclusions).toHaveLength(1); const file = path.join(root, "data/windows-run-comparisons.json"), state = JSON.parse(await fs.readFile(file, "utf8")); state.conclusions[0].comparison.left.reportedTokens = 500; await fs.writeFile(file, JSON.stringify(state)); await expect(service().read({ itemId: view.item.id })).rejects.toThrow("原文件已保留");
});
it("requires a real rework conclusion and validates the exact goal, run and comparison proof", async () => {
  const s = service(), comparison = await s.preview(selection()), record = await s.conclude({ requestId: randomUUID(), expectedRevision: 0, comparisonId: comparison.id, decision: "investigate", note: "Investigation is not yet a rework decision" });
  await expect(s.rework({ id: record!.id })).rejects.toThrow("明确保存要求返工");
  const next = await s.preview(selection()), approved = await s.conclude({ requestId: randomUUID(), expectedRevision: 1, comparisonId: next.id, decision: "rework", note: "Now prepare a deliberate revision" }), intent = await s.rework({ id: approved!.id });
  expect(await s.resolveRework(intent.comparisonReview, { workId: intent.workId, runId: intent.runId })).toBe(intent.reason);
  await expect(s.resolveRework({ ...intent.comparisonReview, comparisonFingerprint: "0".repeat(64) }, { workId: intent.workId, runId: intent.runId })).rejects.toThrow("固定结论");
  await expect(s.resolveRework(intent.comparisonReview, { workId: randomUUID(), runId: intent.runId })).rejects.toThrow("所选目标");
});
it("does not overwrite a newer comparison ledger opened by another service instance", async () => {
  const first = service(), stale = service(), initial = await first.preview(selection()), other = await stale.preview(selection());
  await first.conclude({ requestId: randomUUID(), expectedRevision: 0, comparisonId: initial.id, decision: "rework", note: "First durable judgment" });
  await expect(stale.conclude({ requestId: randomUUID(), expectedRevision: 0, comparisonId: other.id, decision: "investigate", note: "Stale alternate judgment" })).rejects.toThrow("其他写入改变");
  expect((await service().read({ itemId: view.item.id })).conclusions.map(row => row.note)).toEqual(["First durable judgment"]);
});
