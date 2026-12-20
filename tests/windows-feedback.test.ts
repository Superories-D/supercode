import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { Script } from "node:vm";
import { WindowsFeedback, readFeedbackText, type WindowsFeedbackOptions } from "../src/main/windows-feedback";
import { WindowsDeliveries } from "../src/main/windows-deliveries";
import { WindowsWorkbench } from "../src/main/windows-workbench";
import { WindowsWorkActions } from "../src/main/windows-work-actions";
import { WindowsRunComparisons } from "../src/main/windows-run-comparisons";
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

describe("accepted delivery to fixed offline review", () => {
  it("seals actual accepted bytes and exports a separately verified complete ZIP", async () => {
    const { entry } = await seal(), detail = await service.detail(reference(entry));
    expect(detail.payload.delivery.runId).toBe(accepted.item.runs[0].id); expect(detail.localSource.state).toBe("matching-plan");
    expect(detail.manifest.files.map(row => row.path)).toContain("review/review.html");
    expect((await service.verify(reference(entry))).valid).toBe(true);
    const preview = await service.exportPreview(reference(entry)), command = { requestId: randomUUID(), previewId: preview.id, fingerprint: preview.fingerprint, destination: path.join(root, "review.zip") }, exported = await service.export(command);
    const inspected = await inspectPackageZip(await fs.readFile(exported.destination), { archiveBytes: 256 * 1024 * 1024, contentBytes: 256 * 1024 * 1024, files: 2000, manifestBytes: 8 * 1024 * 1024 });
    expect(inspected.archiveSha256).toBe(exported.sha256); expect(inspected.manifest.kind).toBe("external-review");
    for (const artifact of detail.payload.artifacts) expect(inspected.contents.get(`delivery/${artifact.path}`)?.toString()).toBe("Accepted output, unchanged by external feedback.\n");
    expect((await build().export(command)).requestId).toBe(command.requestId); expect(fixture.workers).toHaveLength(0);
  });
  it("retains exact request identity through capture acknowledgement loss and restart", async () => {
    const lost = build({ write: async (file, text) => { await atomicWrite(file, text); throw Error("lost acknowledgement"); } });
    const { entry, input } = await seal(lost); now += 3600000;
    expect((await build().capture(input)).id).toBe(entry.id);
    await expect(build().capture({ ...input, expectedRevision: 100 })).rejects.toThrow("其他内容");
    expect((await service.read()).packages.entries).toHaveLength(1);
  });
  it("rejects stale or changed package previews before admitting a new version", async () => {
    const shown = await service.preview({ deliveryId: sealed.id, manifestSha256: sealed.manifestSha256, title: "Review", questions: [] });
    const input = { requestId: randomUUID(), expectedRevision: 0, previewId: shown.id, fingerprint: shown.fingerprint };
    await expect(service.capture({ ...input, expectedRevision: 9 })).rejects.toThrow("已经变化");
    now += 16 * 60000; await expect(service.capture(input)).rejects.toThrow("过期"); expect((await service.read()).packages.entries).toHaveLength(0);
  });
  it("detects sealed source corruption and never substitutes live project files", async () => {
    const detail = await delivery.detail(reference(sealed)), file = path.join(root, "windows-deliveries", "versions", sealed.id, detail.manifest.artifacts[0].path);
    await fs.writeFile(file, "unreviewed replacement");
    await expect(seal()).rejects.toThrow(); expect((await service.read()).packages.entries).toHaveLength(0);
    expect(await fs.readFile(path.join(cwd, "result.txt"), "utf8")).toBe("Accepted output, unchanged by external feedback.\n");
  });
  it("escapes authored HTML and binds both executable script and styles with exact CSP hashes", async () => {
    const attack = '</script><img src="https://invalid.test" onerror="alert(1)">', { entry } = await seal(service, attack);
    const html = await fs.readFile(path.join(root, "windows-external-reviews", "versions", entry.id, "review/review.html"), "utf8");
    expect(html).not.toContain(attack); expect(html.match(/<script>/g)).toHaveLength(1); expect(html.match(/<\/script>/g)).toHaveLength(1);
    const script = html.match(/<script>([\s\S]*?)<\/script>/)![1], style = html.match(/<style>([\s\S]*?)<\/style>/)![1];
    expect(() => new Script(script)).not.toThrow();
    for (const value of [script, style]) expect(html).toContain(`sha256-${createHash("sha256").update(value).digest("base64")}`);
    expect(html).toContain("connect-src &#39;none&#39;"); expect(script).not.toMatch(/\b(?:fetch|XMLHttpRequest|WebSocket|eval)\s*\(/);
    expect(script).toContain("textContent"); expect(script).toContain("\\u003c/script\\u003e");
  });
});

describe("strict external feedback and durable intake", () => {
  it("stores exact original text, its full hash and the fixed source across restart", async () => {
    const { entry } = await seal(), document = await response(entry), saved = await intake(entry, document), restarted = build(), view = await restarted.read();
    expect(view.responses).toHaveLength(1); expect(view.responses[0].rawText).toBe(saved.rawText); expect(view.responses[0].rawSha256).toBe(sha256(saved.rawText));
    expect(view.responses[0]).toMatchObject({ id: document.id, projectId: project.id, workId: accepted.item.id, runId: accepted.item.runs[0].id, packageId: entry.id });
    now += 3600000; expect((await restarted.importFeedback(saved.input)).responseId).toBe(document.id); expect((await restarted.read()).responses).toHaveLength(1);
    expect(await restarted.read({ projectId: randomUUID() })).toMatchObject({ responses: [], decisions: [], receipts: [], packages: { entries: [] } });
  });
  it("recognizes semantically identical reimports and rejects a changed response with the same identity", async () => {
    const { entry } = await seal(), document = await response(entry), first = await intake(entry, document);
    const repeated = await intake(entry, document, service, JSON.stringify(document));
    expect(repeated.preview.duplicateResponseId).toBe(document.id); expect(repeated.result.duplicate).toBe(true);
    expect((await service.read()).responses[0].rawText).toBe(first.rawText);
    document.entries[0].comment = "Changed after being imported";
    await expect(service.inspectFeedback({ ...reference(entry), text: JSON.stringify(document) })).rejects.toThrow("同一反馈编号");
  });
  it("preserves a Windows UTF-8 BOM and CRLF in the original file hash while parsing the JSON", async () => {
    const { entry } = await seal(), document = await response(entry), text = "\uFEFF" + JSON.stringify(document, null, 2).replaceAll("\n", "\r\n") + "\r\n", file = path.join(root, "bom-feedback.json");
    await fs.writeFile(file, text); const selected = await readFeedbackText(file); expect(selected).toBe(text);
    await intake(entry, document, service, selected);
    const saved = (await build().read()).responses[0]; expect(saved.rawText).toBe(text); expect(saved.rawSha256).toBe(sha256(await fs.readFile(file)));
  });
  it.each(["reviewId", "requestFingerprint", "deliveryId", "deliveryManifestSha256"] as const)("rejects a mismatched %s", async field => {
    const { entry } = await seal(), document = await response(entry);
    document[field] = field.includes("Fingerprint") || field.includes("Sha256") ? "a".repeat(64) : randomUUID();
    await expect(service.inspectFeedback({ ...reference(entry), text: JSON.stringify(document) })).rejects.toThrow("并非针对");
    expect((await service.read()).responses).toHaveLength(0);
  });
  it.each([{ kind: "criterion", id: randomUUID() }, { kind: "artifact", path: "artifacts/not-in-review.txt" }, { kind: "question", id: randomUUID() }] as const)("rejects a missing $kind target", async target => {
    const { entry } = await seal(), document = await response(entry); document.entries[0].target = target;
    await expect(service.inspectFeedback({ ...reference(entry), text: JSON.stringify(document) })).rejects.toThrow("不存在的条件");
  });
  it("rejects duplicate entries, unknown fields, empty authors and oversized UTF-8 documents", async () => {
    const { entry } = await seal(), document = await response(entry);
    for (const candidate of [{ ...document, entries: [...document.entries, ...document.entries] }, { ...document, automaticAccept: true }, { ...document, reviewer: " " }, { ...document, entries: [{ ...document.entries[0], comment: " " }] }])
      await expect(service.inspectFeedback({ ...reference(entry), text: JSON.stringify(candidate) })).rejects.toThrow("JSON 格式无效");
    await expect(service.inspectFeedback({ ...reference(entry), text: "字".repeat(800000) })).rejects.toThrow("2 MiB");
    expect((await service.read()).responses).toHaveLength(0);
  });
  it("reconciles a committed import and decision after write acknowledgements are lost", async () => {
    const { entry } = await seal(), lost = build({ write: async (file, text) => { await atomicWrite(file, text); if (path.basename(file) === "windows-feedback.json") throw Error("lost response"); } }), document = await response(entry);
    const saved = await intake(entry, document, lost), decision = await decide(document.id, document.entries[0].id, "adopt", lost), reopened = build();
    expect((await reopened.importFeedback(saved.input)).responseId).toBe(document.id); expect((await reopened.decide(decision.input)).decision.id).toBe(decision.result.decision.id);
    await expect(reopened.decide({ ...decision.input, note: "different content" })).rejects.toThrow("请求编号");
    expect((await reopened.read()).decisions).toHaveLength(1);
  });
  it("preserves pending intake after a definite disk failure and blocks an uncertain overwrite", async () => {
    const { entry } = await seal(), writer = vi.fn(atomicWrite); writer.mockRejectedValueOnce(Error("disk full"));
    const failed = build({ write: writer }), document = await response(entry), preview = await failed.inspectFeedback({ ...reference(entry), text: JSON.stringify(document) }), input = { requestId: randomUUID(), expectedRevision: 0, previewId: preview.id, fingerprint: preview.fingerprint };
    await expect(failed.importFeedback(input)).rejects.toThrow("disk full"); expect((await failed.read()).responses).toHaveLength(0);
    expect((await failed.importFeedback(input)).responseId).toBe(document.id);
    const unknown = build({ write: async file => { await fs.writeFile(file, "partial unknown bytes"); throw Error("uncertain"); } });
    await expect(decide(document.id, document.entries[0].id, "adopt", unknown)).rejects.toThrow("无法确认");
    expect((await build().read()).issue).toContain("原文件已保留"); expect(await fs.readFile(path.join(root, "windows-feedback.json"), "utf8")).toBe("partial unknown bytes");
  });
  it("rejects concurrent stale writers without discarding the first response", async () => {
    const { entry } = await seal(), stale = build(); await stale.read();
    const first = await response(entry), second = await response(entry); await intake(entry, first);
    await expect(intake(entry, second, stale)).rejects.toThrow("其他写入改变");
    const reopened = await build().read(); expect(reopened.responses.map(row => row.id)).toEqual([first.id]);
  });
  it("reverifies the exact review package before admitting externally edited JSON", async () => {
    const { entry } = await seal(), document = await response(entry), shown = await service.inspectFeedback({ ...reference(entry), text: JSON.stringify(document) });
    await fs.writeFile(path.join(root, "windows-external-reviews", "versions", entry.id, "review/review.html"), "changed");
    await expect(service.importFeedback({ requestId: randomUUID(), expectedRevision: 0, previewId: shown.id, fingerprint: shown.fingerprint })).rejects.toThrow();
    expect((await service.read()).responses).toHaveLength(0);
  });
});

describe("owner decisions and deliberate rework", () => {
  it("takes adopted external feedback on an accepted run through real rework preview and explicit new revision", async () => {
    const { entry } = await seal(), document = await response(entry); await intake(entry, document); await decide(document.id, document.entries[0].id);
    const intent = await service.rework({ responseId: document.id, entryIds: [document.entries[0].id] });
    const actions = new WindowsWorkActions({ root, platform: "win32", workbench: board, jobs: () => fixture.store.data.jobs, resolveExternalReviewRepair: (reference, source) => service.resolveRework(reference, source) });
    const before = await board.item(accepted.item.id), jobs = structuredClone(fixture.store.data.jobs), preview = await actions.previewRework({ workId: intent.workId, runId: intent.runId, stepIds: intent.stepIds, reason: "Apply the explicitly adopted review", externalReview: intent.externalReview });
    expect(preview.source.externalReview).toEqual(intent.externalReview); expect(preview.proposed.steps[0].prompt).toContain(document.entries[0].comment);
    expect((await board.item(before.item.id)).item.revision).toBe(before.item.revision);
    const applied = await actions.apply({ requestId: randomUUID(), expectedRevision: preview.actionRevision, previewId: preview.id });
    expect(applied.item.revision).toBe(before.item.revision + 1); expect(applied.item.runs).toEqual(before.item.runs); expect(applied.item.reviews).toEqual(before.item.reviews);
    expect(fixture.store.data.jobs).toEqual(jobs); expect(fixture.workers).toHaveLength(0); await actions.shutdown();
  });
  it("rejects a superseded adoption between a real rework preview and confirmation", async () => {
    const { entry } = await seal(), document = await response(entry); await intake(entry, document); await decide(document.id, document.entries[0].id);
    const intent = await service.rework({ responseId: document.id, entryIds: [document.entries[0].id] }), actions = new WindowsWorkActions({ root, platform: "win32", workbench: board, jobs: () => fixture.store.data.jobs, resolveExternalReviewRepair: (reference, source) => service.resolveRework(reference, source) });
    const preview = await actions.previewRework({ workId: intent.workId, runId: intent.runId, stepIds: intent.stepIds, reason: "An approved change", externalReview: intent.externalReview }), before = await board.read();
    await decide(document.id, document.entries[0].id, "decline", service, "The requested change is no longer intended");
    await expect(actions.apply({ requestId: randomUUID(), expectedRevision: preview.actionRevision, previewId: preview.id })).rejects.toThrow("已采纳");
    expect(await board.read()).toEqual(before); expect((await actions.read()).intents).toHaveLength(0); await actions.shutdown();
  });
  it("takes a real comparison of two accepted runs through deliberate rework without rerunning either", async () => {
    const previous = await board.item(accepted.item.id), steps = structuredClone(previous.item.steps); steps[0].prompt += "\nRefine the explanation.";
    const changed = await board.patch({ requestId: randomUUID(), expectedRevision: previous.item.revision, id: previous.item.id, patch: { steps } });
    let next = await board.prepareRun({ requestId: randomUUID(), expectedRevision: changed.revision, id: changed.id });
    for (const link of next.item.runs.at(-1)!.jobs) { const job = fixture.store.data.jobs.find(job => job.id === link.jobId)!; job.state = "completed"; delete job.stopIntent; if (job.delivery) job.delivery.reports.push(await verifyDelivery(job.cwd, job.delivery.checks, { revision: job.delivery.revision, source: "manual" })); }
    next = await board.item(changed.id); const run = next.item.runs.at(-1)!;
    next = await board.review({ requestId: randomUUID(), expectedRevision: next.item.revision, id: next.item.id, runId: run.id, outcome: "accept", note: "Accepted the second actual run", criteria: next.item.criteria.map(row => ({ criterionId: row.id, outcome: "accepted" })), evidenceFingerprint: next.runs.find(row => row.runId === run.id)!.evidenceFingerprint });
    const comparisons = new WindowsRunComparisons({ root, item: id => board.item(id), jobs: () => fixture.store.data.jobs }), compared = await comparisons.preview({ itemId: next.item.id, leftRunId: previous.item.runs[0].id, rightRunId: run.id });
    const conclusion = await comparisons.conclude({ requestId: randomUUID(), expectedRevision: 0, comparisonId: compared.id, decision: "rework", note: "Carry forward this improvement with an explicit plan revision" }), intent = await comparisons.rework({ id: conclusion!.id });
    const actions = new WindowsWorkActions({ root, platform: "win32", workbench: board, jobs: () => fixture.store.data.jobs, resolveComparisonRepair: (reference, source) => comparisons.resolveRework(reference, source) }), jobs = structuredClone(fixture.store.data.jobs);
    const preview = await actions.previewRework({ workId: intent.workId, runId: intent.runId, stepIds: intent.stepIds, reason: intent.reason, comparisonReview: intent.comparisonReview }), applied = await actions.apply({ requestId: randomUUID(), expectedRevision: preview.actionRevision, previewId: preview.id });
    expect(applied.item.revision).toBe(next.item.revision + 1); expect(applied.item.runs).toEqual(next.item.runs); expect(applied.item.reviews).toEqual(next.item.reviews); expect(fixture.store.data.jobs).toEqual(jobs); expect(fixture.workers).toHaveLength(0);
    await actions.shutdown(); await comparisons.drain();
  });
  it("appends per-entry decision history without changing human acceptance or spawning work", async () => {
    const before = await board.read(), { entry } = await seal(), document = await response(entry); await intake(entry, document);
    const first = await decide(document.id, document.entries[0].id, "adopt"), second = await decide(document.id, document.entries[0].id, "clarify", service, "Please clarify the exact requested behavior");
    expect(first.result.decision.revision).toBe(1); expect(second.result.decision.revision).toBe(2);
    expect((await service.read()).decisions.map(row => row.decision)).toEqual(["adopt", "clarify"]);
    expect(await board.read()).toEqual(before); expect(fixture.workers).toHaveLength(0);
    await expect(service.decide({ ...second.input, requestId: randomUUID(), expectedRevision: 0 })).rejects.toThrow("已更新");
  });
  it("prefills only a selected adopted change request and derives its exact original stage", async () => {
    const { entry } = await seal(), payload = (await service.detail(reference(entry))).payload, criterion = payload.criteria.find(row => row.stepId)!;
    const document = await response(entry, { entries: [{ id: randomUUID(), target: { kind: "criterion", id: criterion.id }, verdict: "request-changes", comment: "Improve the wording in the result." }, { id: randomUUID(), target: { kind: "overall" }, verdict: "accept", comment: "The direction is acceptable." }] });
    await intake(entry, document); await decide(document.id, document.entries[0].id); await decide(document.id, document.entries[1].id);
    const before = await board.read(), intent = await service.rework({ responseId: document.id, entryIds: [document.entries[0].id] });
    expect(intent).toMatchObject({ workId: accepted.item.id, runId: accepted.item.runs[0].id, stepIds: [criterion.stepId] });
    expect(intent.reason).toContain(document.entries[0].comment); expect(intent.reason).toContain("self-declared"); expect(intent.reason).not.toContain(document.entries[1].comment);
    expect(await board.read()).toEqual(before); expect(fixture.workers).toHaveLength(0);
    await expect(service.rework({ responseId: document.id, entryIds: [document.entries[1].id] })).rejects.toThrow("请求修改");
    await decide(document.id, document.entries[0].id, "decline");
    await expect(service.rework({ responseId: document.id, entryIds: [document.entries[0].id] })).rejects.toThrow("已采纳");
  });
  it("treats later local edits as a different plan while keeping historical feedback inspectable", async () => {
    const { entry } = await seal(), document = await response(entry); await intake(entry, document); await decide(document.id, document.entries[0].id);
    const original = await board.item(accepted.item.id);
    await board.patch({ requestId: randomUUID(), expectedRevision: original.item.revision, id: original.item.id, patch: { brief: "A later different agreement" } });
    expect((await service.detail(reference(entry))).localSource.state).toBe("changed-plan");
    expect((await service.rework({ responseId: document.id, entryIds: [document.entries[0].id] })).runId).toBe(original.item.runs[0].id);
    expect((await board.item(original.item.id)).item.brief).toBe("A later different agreement");
    const unavailable = build({ item: async () => { throw Error("Local original missing"); } });
    expect((await unavailable.detail(reference(entry))).localSource.state).toBe("unavailable");
    await expect(unavailable.rework({ responseId: document.id, entryIds: [document.entries[0].id] })).rejects.toThrow();
  });
  it("does not silently truncate rework evidence beyond the input limit", async () => {
    const { entry } = await seal(), document = await response(entry, { entries: [{ id: randomUUID(), target: { kind: "overall" }, verdict: "request-changes", comment: "e".repeat(8000) }] });
    await intake(entry, document); await decide(document.id, document.entries[0].id, "adopt", service, "n".repeat(8000));
    await expect(service.rework({ responseId: document.id, entryIds: [document.entries[0].id] })).rejects.toThrow("减少本次选择");
    expect((await service.read()).responses[0].document.entries[0].comment).toHaveLength(8000);
  });
  it("exports the complete original response and all owner decisions with a reproducible hash", async () => {
    const { entry } = await seal(), document = await response(entry), saved = await intake(entry, document);
    await decide(document.id, document.entries[0].id, "adopt"); await decide(document.id, document.entries[0].id, "decline");
    const exported = await service.exportFeedback({ responseId: document.id }), content = JSON.parse(exported.content);
    expect(exported.sha256).toBe(sha256(exported.content)); expect(content.response.rawText).toBe(saved.rawText); expect(content.decisions).toHaveLength(2); expect(content.response.document).toEqual(document);
  });
});

describe("bounded native intake and original preservation", () => {
  it("reads a regular UTF-8 file exactly and rejects oversized or invalid bytes", async () => {
    const file = path.join(root, "feedback.json"), text = "{\"message\":\"原文\"}\r\n"; await fs.writeFile(file, text); expect(await readFeedbackText(file)).toBe(text);
    await fs.writeFile(file, Buffer.from([0xc3, 0x28])); await expect(readFeedbackText(file)).rejects.toThrow("UTF-8");
    await fs.writeFile(file, Buffer.alloc(2 * 1024 * 1024 + 1)); await expect(readFeedbackText(file)).rejects.toThrow("2 MiB");
  });
  it.skipIf(process.platform === "win32")("rejects a symbolic link selected as feedback", async () => {
    const file = path.join(root, "feedback.json"), linked = path.join(root, "linked.json"); await fs.writeFile(file, "{}");
    await fs.symlink(file, linked); await expect(readFeedbackText(linked)).rejects.toThrow("普通文件");
  });
  it("rejects a directory link selected as feedback without opening its target", async () => {
    const directory = path.join(root, "outside"), linked = path.join(root, "linked.json"); await fs.mkdir(directory);
    await fs.symlink(directory, linked, process.platform === "win32" ? "junction" : "dir"); await expect(readFeedbackText(linked)).rejects.toThrow("普通文件");
  });
  it("retains malformed journals and refuses to write over them", async () => {
    await fs.writeFile(path.join(root, "windows-feedback.json"), "malformed-original");
    expect((await service.read()).issue).toContain("原文件已保留"); await expect(seal()).rejects.toThrow("原文件已保留");
    expect(await fs.readFile(path.join(root, "windows-feedback.json"), "utf8")).toBe("malformed-original");
  });
  it("detects a changed retained raw response instead of accepting its old canonical hash", async () => {
    const { entry } = await seal(), document = await response(entry); await intake(entry, document);
    const file = path.join(root, "windows-feedback.json"), state = JSON.parse(await fs.readFile(file, "utf8")); state.responses[0].rawText += " "; await fs.writeFile(file, JSON.stringify(state));
    expect((await build().read()).issue).toContain("原文与固定指纹不一致");
  });
  it("cancels an actual pending package copy while preserving an explicit interrupted receipt", async () => {
    const copy = vi.fn(async (input: Parameters<typeof copyVerifiedArtifact>[0]) => new Promise<Awaited<ReturnType<typeof copyVerifiedArtifact>>>((_, reject) => { input.signal!.addEventListener("abort", () => reject(Error("cancelled")), { once: true }); }));
    const blocked = build({ testAdapter: { copy } }), preview = await blocked.preview({ deliveryId: sealed.id, manifestSha256: sealed.manifestSha256, title: "Cancel review", questions: [] });
    const operation = blocked.capture({ requestId: randomUUID(), expectedRevision: 0, previewId: preview.id, fingerprint: preview.fingerprint }), rejected = expect(operation).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(copy).toHaveBeenCalled()); await blocked.cancel(preview.manifest.id); await rejected;
    expect((await blocked.read()).packages.entries[0].status).toBe("interrupted");
  });
});
