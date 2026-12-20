import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { Script } from "node:vm";
import { WindowsFeedback, readFeedbackText, type WindowsFeedbackOptions } from "../src/main/windows-feedback";
import { WindowsDeliveries } from "../src/main/windows-deliveries";
import { WindowsWorkbench } from "../src/main/windows-workbench";
import { workbenchScheduler, itemContent, projectContent } from "./windows-workbench-fixture";
import { verifyDelivery } from "../src/core/delivery";
import { atomicWrite } from "../src/core/store";
import { sha256 } from "../src/main/vault-bundle";
import { copyVerifiedArtifact } from "../src/main/vault-file";
import { inspectPackageZip } from "../src/main/windows-package-zip";
import { packageZipDirectory } from "./windows-package-zip-fixture";
import { feedbackDocumentSchema, feedbackPayloadSchema, type FeedbackDocument } from "../src/shared/windows-feedback";
import type { WindowsDeliveryEntry } from "../src/shared/windows-deliveries";
import type { WindowsPackageEntry } from "../src/shared/windows-packages";
import type { WindowsProjectProfile, WindowsWorkItemView } from "../src/shared/windows-workbench";
import type { exportVaultArchive } from "../src/main/vault-archive";

let root: string, cwd: string, now: number, board: WindowsWorkbench, fixture: Awaited<ReturnType<typeof workbenchScheduler>>;
let project: WindowsProjectProfile, accepted: WindowsWorkItemView, delivery: WindowsDeliveries, sealed: WindowsDeliveryEntry, service: WindowsFeedback;
const services: WindowsFeedback[] = [];
const reference = (entry: { id: string; manifestSha256: string }) => ({ id: entry.id, manifestSha256: entry.manifestSha256 });
const archive: typeof exportVaultArchive = async input => {
  const bytes = await packageZipDirectory(input.directory, input.files), result = { path: input.destination, bytes: bytes.length, sha256: sha256(bytes), files: input.files.length };
  await input.validated?.(result); await fs.writeFile(input.destination, bytes, { flag: "wx" }); return result;
};
function build(extra: Partial<WindowsFeedbackOptions> = {}) {
  const value = new WindowsFeedback({ root, scripts: path.join(root, "scripts"), now: () => now, testAdapter: { archive }, delivery: value => delivery.packageSource(value), item: value => board.item(value), ...extra });
  services.push(value); return value;
}
async function seal(value = service, title = "External review") {
  const preview = await value.preview({ deliveryId: sealed.id, manifestSha256: sealed.manifestSha256, title, questions: ["Does this match the approved scope?"], language: "en" });
  const input = { requestId: randomUUID(), expectedRevision: (await value.read()).packages.revision, previewId: preview.id, fingerprint: preview.fingerprint };
  return { entry: await value.capture(input), preview, input };
}
async function response(entry: WindowsPackageEntry, extra: Partial<FeedbackDocument> = {}) {
  const { payload } = await service.detail(reference(entry));
  return feedbackDocumentSchema.parse({ format: "codex-relay-review-feedback", version: 1, id: randomUUID(), reviewId: payload.id, requestFingerprint: payload.fingerprint, deliveryId: payload.delivery.id, deliveryManifestSha256: payload.delivery.manifestSha256,
    reviewer: "External reviewer (self-declared)", submittedAt: now, entries: [{ id: randomUUID(), target: { kind: "overall" }, verdict: "request-changes", comment: "Make the output clearer and explain the validation." }], ...extra });
}
async function intake(entry: WindowsPackageEntry, document: FeedbackDocument, value = service, rawText = JSON.stringify(document, null, 2) + "\r\n") {
  const preview = await value.inspectFeedback({ ...reference(entry), text: rawText }), input = { requestId: randomUUID(), expectedRevision: (await value.read()).revision, previewId: preview.id, fingerprint: preview.fingerprint };
  return { result: await value.importFeedback(input), input, preview, rawText };
}
async function decide(responseId: string, entryId: string, decision: "adopt" | "decline" | "clarify" = "adopt", value = service, note = "Apply the requested improvement") {
  const view = await value.read(), row = view.responses.find(row => row.id === responseId)!;
  const input = { requestId: randomUUID(), expectedRevision: view.revision, responseId, entryId, responseFingerprint: row.fingerprint, decision, note };
  return { result: await value.decide(input), input };
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-feedback-")); cwd = path.join(root, "project"); await fs.mkdir(cwd); now = Date.now();
  await fs.writeFile(path.join(cwd, "result.txt"), "Accepted output, unchanged by external feedback.\n");
  fixture = await workbenchScheduler(root); board = new WindowsWorkbench({ root, platform: "win32", scheduler: fixture.scheduler }); await board.load();
  project = await board.projectCreate({ requestId: randomUUID(), expectedRevision: (await board.read()).revision, project: projectContent(cwd) });
  const content = itemContent(project.id, 2); content.steps[1].criteria = [{ id: randomUUID(), kind: "delivery", text: "Result is present", required: true, deliveryCheck: { kind: "file", path: "result.txt", label: "Output", minBytes: 1 } }];
  const item = await board.create({ requestId: randomUUID(), expectedRevision: board.store.read().revision, item: content });
  accepted = await board.prepareRun({ requestId: randomUUID(), expectedRevision: item.revision, id: item.id });
  for (const job of fixture.store.data.jobs) { job.state = "completed"; delete job.stopIntent; if (job.delivery) job.delivery.reports.push(await verifyDelivery(job.cwd, job.delivery.checks, { revision: job.delivery.revision, source: "manual" })); }
  accepted = await board.item(item.id);
  accepted = await board.review({ requestId: randomUUID(), expectedRevision: accepted.item.revision, id: item.id, runId: accepted.item.runs[0].id, outcome: "accept", note: "Human acceptance before any offline review", criteria: content.criteria.map(row => ({ criterionId: row.id, outcome: "accepted" })), evidenceFingerprint: accepted.runs[0].evidenceFingerprint });
  delivery = new WindowsDeliveries({ root, scripts: path.join(root, "scripts"), testAdapter: {}, source: async () => ({ project, item: accepted.item, runView: accepted.runs[0], jobs: structuredClone(fixture.store.data.jobs), contextPacks: [], verification: [] }) });
  const preview = await delivery.preview({ workId: accepted.item.id, runId: accepted.item.runs[0].id, title: "Accepted delivery" });
  sealed = await delivery.capture({ requestId: randomUUID(), expectedRevision: (await delivery.read()).revision, previewId: preview.id, fingerprint: preview.fingerprint });
  service = build();
});
afterEach(async () => { await Promise.all(services.splice(0).map(value => value.shutdown())); await delivery.shutdown(); await board.shutdown(); await fixture.close(); await fs.rm(root, { recursive: true, force: true }); vi.restoreAllMocks(); });


/** Independent regressions that reproduced the original integrity defects.
 * The production fixes now pass these same assertions without weakening them. */
describe("independent feedback integrity and ownership review", () => {
  it("preserves a valid UTF-8 BOM as part of the original selected file and its byte hash", async () => {
    const file = path.join(root, "bom-feedback.json"), original = Buffer.from("\uFEFF{\"message\":\"original evidence\"}\r\n", "utf8");
    await fs.writeFile(file, original);
    const returned = await readFeedbackText(file);
    expect(Buffer.from(returned, "utf8")).toEqual(original);
    expect(sha256(returned)).toBe(sha256(original));
  });
  it("rejects a redirected application root before creating package folders in the target workspace", async () => {
    const link = path.join(root, "redirected-data-root"), before = (await fs.readdir(cwd)).sort();
    await fs.symlink(cwd, link, "junction");
    const redirected = build({ root: link });
    const result = await redirected.read();
    expect(result.issue).toBeTruthy();
    expect((await fs.readdir(cwd)).sort()).toEqual(before);
  });
  it("preserves the first sealed review when an already-loaded second package writer is stale", async () => {
    const stale = build(); await stale.read();
    const first = await seal(service, "First retained review");
    let rejected = false;
    try { await seal(stale, "Stale second review"); } catch { rejected = true; }
    const persisted = await build().read();
    expect(persisted.packages.entries.map(entry => entry.id)).toContain(first.entry.id);
    expect(rejected).toBe(true);
  });
  it("refuses a decision changed on disk without its original request receipt changing", async () => {
    const { entry } = await seal(), document = await response(entry);
    await intake(entry, document); await decide(document.id, document.entries[0].id, "decline");
    const file = path.join(root, "windows-feedback.json"), state = JSON.parse(await fs.readFile(file, "utf8"));
    state.decisions[0].decision = "adopt";
    const altered = JSON.stringify(state); await fs.writeFile(file, altered);
    const reopened = build(), view = await reopened.read();
    expect.soft(view.issue).toBeTruthy();
    await expect(reopened.rework({ responseId: document.id, entryIds: [document.entries[0].id] })).rejects.toThrow();
    expect(await fs.readFile(file, "utf8")).toBe(altered);
  });
});
