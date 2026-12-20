import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { WindowsDeliveries, type WindowsDeliverySource, type WindowsDeliveriesOptions } from "../src/main/windows-deliveries";
import { WindowsContext } from "../src/main/windows-context";
import { contextPrompt } from "../src/shared/windows-context";
import { WindowsVerification } from "../src/main/windows-verification";
import { WindowsWorkbench } from "../src/main/windows-workbench";
import { workbenchScheduler, itemContent, projectContent } from "./windows-workbench-fixture";
import { verifyDelivery } from "../src/core/delivery";
import { atomicWrite } from "../src/core/store";
import { sha256 } from "../src/main/vault-bundle";
import { deliveryReworkPrompt } from "../src/main/windows-delivery-rework";
import { copyVerifiedArtifact } from "../src/main/vault-file";
import type { WindowsProjectProfile, WindowsWorkItemView, WindowsCriterion } from "../src/shared/windows-workbench";
import type { WindowsDeliveryEntry, WindowsDeliveryPreview } from "../src/shared/windows-deliveries";
import type { exportVaultArchive } from "../src/main/vault-archive";

let root: string, cwd: string, now: number, board: WindowsWorkbench, fixture: Awaited<ReturnType<typeof workbenchScheduler>>;
let project: WindowsProjectProfile, accepted: WindowsWorkItemView, source: WindowsDeliverySource, service: WindowsDeliveries;
const services: WindowsDeliveries[] = [];
function build(extra: Partial<WindowsDeliveriesOptions> = {}) {
  const value = new WindowsDeliveries({root, scripts: path.join(root, "scripts"), testAdapter: {}, now: () => now,
    source: async () => structuredClone(source), ...extra}); services.push(value); return value;
}
const refs = (entry: WindowsDeliveryEntry) => ({id: entry.id, manifestSha256: entry.manifestSha256});
const preview = (value = service, title = "Accepted release") => value.preview({workId: source.item.id, runId: source.runView.runId, title});
async function capture(value = service, shown?: WindowsDeliveryPreview) {
  const p = shown ?? await preview(value); const input = {requestId: randomUUID(), expectedRevision: (await value.read()).revision, previewId: p.id, fingerprint: p.fingerprint};
  return {entry: await value.capture(input), input, preview: p};
}
async function refreshSource() {
  accepted = await board.item(accepted.item.id);
  source = {project, item: accepted.item, runView: accepted.runs.find(run => run.runId === accepted.item.runs.at(-1)!.id)!, jobs: structuredClone(fixture.store.data.jobs), contextPacks: [], verification: []};
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-goal-delivery-")); cwd = path.join(root, "project"); await fs.mkdir(cwd); now = Date.now();
  await fs.writeFile(path.join(cwd, "stage.txt"), "implementation accepted\n"); await fs.writeFile(path.join(cwd, "goal.txt"), "goal-level artifact accepted\n");
  fixture = await workbenchScheduler(root); board = new WindowsWorkbench({root, platform: "win32", scheduler: fixture.scheduler}); await board.load();
  project = await board.projectCreate({requestId: randomUUID(), expectedRevision: (await board.read()).revision, project: projectContent(cwd)});
  const content = itemContent(project.id); content.criteria.push({id: randomUUID(), kind: "delivery", required: true, text: "Goal file is complete", deliveryCheck: {kind: "file", path: "goal.txt", label: "Goal artifact", minBytes: 1}});
  content.steps[0].criteria.push({id: randomUUID(), kind: "delivery", required: true, text: "Stage file exists", deliveryCheck: {kind: "file", path: "stage.txt", label: "Stage artifact", minBytes: 1}});
  const item = await board.create({requestId: randomUUID(), expectedRevision: board.store.read().revision, item: content});
  accepted = await board.prepareRun({requestId: randomUUID(), expectedRevision: item.revision, id: item.id});
  const job = fixture.store.data.jobs[0]; job.state = "completed"; delete job.stopIntent;
  job.delivery!.reports.push(await verifyDelivery(job.cwd, job.delivery!.checks, {revision: job.delivery!.revision, source: "manual"}));
  accepted = await board.item(item.id);
  accepted = await board.review({requestId: randomUUID(), expectedRevision: accepted.item.revision, id: item.id, runId: accepted.item.runs[0].id,
    outcome: "accept", note: "I used and accepted this result", criteria: content.criteria.map(c => ({criterionId: c.id, outcome: "accepted"})), evidenceFingerprint: accepted.runs[0].evidenceFingerprint});
  await refreshSource(); service = build();
});
afterEach(async () => { await Promise.all(services.splice(0).map(value => value.shutdown())); await board.shutdown(); await fixture.close(); await fs.rm(root, {recursive: true, force: true}); vi.restoreAllMocks(); });

describe("accepted goal → immutable version", () => {
  it("captures actual stage and goal artifacts, human acceptance and full hashes", async () => {
    const {entry} = await capture(); const detail = await service.detail(refs(entry));
    expect(entry.status).toBe("ready"); expect(detail.manifest.artifacts.map(a => a.scope).sort()).toEqual(["goal", "stage"]);
    expect(detail.manifest.acceptance.id).toBe(source.item.reviews.at(-1)!.id);
    for (const artifact of detail.manifest.artifacts) expect(sha256(await fs.readFile(path.join(root, "windows-deliveries", "versions", entry.id, artifact.path)))).toBe(artifact.sha256);
    expect((await service.verify(refs(entry))).valid).toBe(true); expect(fixture.workers).toHaveLength(0);
    const text = JSON.stringify(detail.manifest); expect(text).not.toContain(cwd); expect(text).not.toContain("invalid.test"); expect(text).not.toContain("runtimeHome");
  });
  it("rejects job completion without a current goal acceptance", async () => {
    source.item.reviews = []; source.item.runs[0].state = "awaiting-review"; source.runView.state = "awaiting-review";
    await expect(preview()).rejects.toThrow("只能封存"); expect((await service.read()).entries).toEqual([]);
  });
  it("rejects a changed human decision or missing required outcome", async () => {
    source.item.reviews.at(-1)!.criteria[0].outcome = "failed"; await expect(preview()).rejects.toThrow("人工接受记录");
  });
  it("rechecks goal-level files independently of completed stage jobs", async () => {
    await fs.writeFile(path.join(cwd, "goal.txt"), "new unreviewed goal bytes"); await expect(preview()).rejects.toThrow("源产物");
  });
  it.skipIf(process.platform === "win32")("refuses a file redirected outside the project", async () => {
    const outside = path.join(root, "external.txt"); await fs.copyFile(path.join(cwd, "goal.txt"), outside); await fs.unlink(path.join(cwd, "goal.txt")); await fs.symlink(outside, path.join(cwd, "goal.txt"));
    await expect(preview()).rejects.toThrow("源产物");
  });
  it("refuses an artifact redirected outside the project through a directory link", async () => {
    const artifacts = path.join(cwd, "artifacts"), moved = path.join(root, "redirected-artifacts");
    await fs.mkdir(artifacts); await fs.copyFile(path.join(cwd, "goal.txt"), path.join(artifacts, "goal.txt"));
    await nextAccepted({goalPaths: ["artifacts/goal.txt"]});
    await fs.rename(artifacts, moved); await fs.symlink(moved, artifacts, process.platform === "win32" ? "junction" : "dir");
    await expect(preview()).rejects.toThrow("源产物");
  });
  it("leaves sealed copies independent of later project changes", async () => {
    const {entry} = await capture(); await fs.writeFile(path.join(cwd, "goal.txt"), "subsequent edits"); expect((await service.verify(refs(entry))).valid).toBe(true);
  });
  it("requires fresh preview, revision and exact source before admission", async () => {
    const p = await preview(), input = {requestId: randomUUID(), expectedRevision: 0, previewId: p.id, fingerprint: p.fingerprint};
    now += 16 * 60000; await expect(service.capture(input)).rejects.toThrow("过期"); now -= 16 * 60000;
    await expect(service.capture({...input, expectedRevision: 55})).rejects.toThrow("列表已变化");
    source.item.revision++; await expect(service.capture(input)).rejects.toThrow("已经变化"); expect((await service.read()).entries).toHaveLength(0);
  });
});

describe("durability, leases and recovery", () => {
  it("keeps one version and one receipt across retries and a complete service restart", async () => {
    const {entry, input} = await capture(); const reopened = build(); expect((await reopened.capture(input)).id).toBe(entry.id);
    await expect(reopened.capture({...input, fingerprint: "a".repeat(64)})).rejects.toThrow("其他内容");
    expect((await reopened.read()).entries).toHaveLength(1); expect((await fs.readdir(path.join(root, "windows-deliveries", "versions")))).toEqual([entry.id]);
  });
  it("reconciles an exact committed index after the write acknowledgement is lost", async () => {
    const lost = build({write: async (file, data) => { await atomicWrite(file, data); throw Error("lost acknowledgement"); }});
    const {entry, input} = await capture(lost); expect(entry.status).toBe("ready"); expect((await build().capture(input)).status).toBe("ready");
  });
  it("does not admit or copy after a definite disk failure before the index commit", async () => {
    const copy = vi.fn(copyVerifiedArtifact), writer = vi.fn(atomicWrite); writer.mockRejectedValueOnce(Error("disk full"));
    const failed = build({write: writer, testAdapter: {copy}}), p = await preview(failed);
    const request = {requestId: randomUUID(), expectedRevision: 0, previewId: p.id, fingerprint: p.fingerprint};
    await expect(failed.capture(request)).rejects.toThrow("disk full"); expect(copy).not.toHaveBeenCalled(); expect((await failed.read()).entries).toHaveLength(0);
    expect((await failed.capture(request)).status).toBe("ready");
  });
  it("blocks further writes when a failed index write leaves unknown different bytes", async () => {
    const unknown = build({write: async (file) => { await fs.writeFile(file, "unexpected partial write"); throw Error("uncertain disk write"); }});
    await expect(capture(unknown)).rejects.toThrow(); await expect(preview(unknown)).rejects.toThrow();
    expect((await build().read()).issue).toContain("原文件已保留"); expect(await fs.readFile(path.join(root, "windows-deliveries", "index.json"), "utf8")).toBe("unexpected partial write");
  });
  it("recovers a published directory whose ready-index update was interrupted without recopying", async () => {
    const {entry, input} = await capture(); const index = path.join(root, "windows-deliveries", "index.json"), json = JSON.parse(await fs.readFile(index, "utf8"));
    json.entries[0].status = "copying"; await fs.writeFile(index, JSON.stringify(json)); await fs.writeFile(path.join(cwd, "goal.txt"), "later change");
    const copy = vi.fn(copyVerifiedArtifact), reopened = build({testAdapter: {copy}});
    expect((await reopened.read()).entries[0].status).toBe("ready"); expect((await reopened.capture(input)).id).toBe(entry.id); expect(copy).not.toHaveBeenCalled();
  });
  it("keeps interrupted staging visible and never guesses a published version", async () => {
    const p = await preview(); const failing = vi.fn(async () => { throw Error("read interrupted"); });
    const interrupted = build({testAdapter: {copy: failing}}); const shown = await preview(interrupted); await expect(capture(interrupted, shown)).rejects.toThrow("read interrupted");
    const index = path.join(root, "windows-deliveries", "index.json"), json = JSON.parse(await fs.readFile(index, "utf8")); json.entries[0].status = "copying";
    const staging = path.join(root, "windows-deliveries", "staging", shown.manifest.id); await fs.mkdir(staging); await fs.writeFile(path.join(staging, "partial"), "unfinished"); await fs.writeFile(index, JSON.stringify(json));
    const reopened = build(); expect((await reopened.read()).entries[0].status).toBe("interrupted"); expect(await fs.readFile(path.join(staging, "partial"), "utf8")).toBe("unfinished"); expect(p.manifest.id).not.toBe(shown.manifest.id);
  });
  it("holds the project lease through fresh checks and all artifact copies", async () => {
    let held = false; const release = vi.fn(() => { held = false; });
    const leased = build({acquireLease: async (directory, identity) => { expect(directory).toBe(cwd); expect(identity).toMatch(/^[a-f0-9-]{36}$/); held = true; return release; },
      testAdapter: {copy: async input => { expect(held).toBe(true); return copyVerifiedArtifact(input); }}});
    expect((await capture(leased)).entry.status).toBe("ready"); expect(held).toBe(false); expect(release).toHaveBeenCalledOnce();
  });
  it("cancels an active copy, records interruption and releases the lease", async () => {
    const release = vi.fn(), blocked = build({acquireLease: async () => release, testAdapter: {copy: async input => {
      return await new Promise<Awaited<ReturnType<typeof copyVerifiedArtifact>>>((_, reject) => { input.signal!.addEventListener("abort", () => reject(Error("cancelled by user")), {once: true}); });
    }}});
    const p = await preview(blocked), promise = capture(blocked, p); const rejected = expect(promise).rejects.toThrow("cancelled");
    await vi.waitFor(async () => expect((await blocked.read()).entries).toHaveLength(1)); await blocked.cancel(p.manifest.id); await rejected;
    expect((await blocked.read()).entries[0].status).toBe("interrupted"); expect(release).toHaveBeenCalledOnce(); await expect(blocked.drain()).resolves.toBeUndefined();
  });
  it("does not overwrite a pre-existing immutable version directory", async () => {
    const p = await preview(), directory = path.join(root, "windows-deliveries", "versions", p.manifest.id); await fs.mkdir(directory); await fs.writeFile(path.join(directory, "original"), "keep");
    await expect(capture(service, p)).rejects.toThrow("目标目录已存在"); expect(await fs.readFile(path.join(directory, "original"), "utf8")).toBe("keep"); expect((await service.read()).entries[0].status).toBe("failed");
  });
  it("rejects redirected sealed storage and detects altered full-file bytes", async () => {
    const {entry} = await capture(), detail = await service.detail(refs(entry)), directory = path.join(root, "windows-deliveries", "versions", entry.id);
    await fs.writeFile(path.join(directory, detail.manifest.artifacts[0].path), "tampered"); expect((await service.verify(refs(entry))).valid).toBe(false);
    await expect(service.exportPreview(refs(entry))).rejects.toThrow(); const moved = `${directory}-moved`; await fs.rename(directory, moved); await fs.symlink(moved, directory, process.platform === "win32" ? "junction" : "dir");
    await expect(service.detail(refs(entry))).rejects.toThrow("重定向");
  });
  it("keeps saved state usable if a progress observer throws", async () => {
    const observer = build({changed: () => { throw Error("view detached"); }}); expect((await capture(observer)).entry.status).toBe("ready");
  });
});

/** Tiny STORE-only ZIP producer for portable state-machine tests, not a native PowerShell test. */
function fixtureZip(files: {path: string; bytes: Buffer}[]) {
  const locals: Buffer[] = [], central: Buffer[] = []; let offset = 0;
  const crc32 = (data: Buffer) => { let crc = 0xffffffff; for (const byte of data) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1; } return (crc ^ 0xffffffff) >>> 0; };
  for (const file of files) {
    const name = Buffer.from(file.path), local = Buffer.alloc(30), centre = Buffer.alloc(46), crc = crc32(file.bytes);
    local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt32LE(crc, 14); local.writeUInt32LE(file.bytes.length, 18); local.writeUInt32LE(file.bytes.length, 22); local.writeUInt16LE(name.length, 26);
    centre.writeUInt32LE(0x02014b50); centre.writeUInt16LE(20, 4); centre.writeUInt16LE(20, 6); centre.writeUInt16LE(0x800, 8); centre.writeUInt32LE(crc, 16); centre.writeUInt32LE(file.bytes.length, 20); centre.writeUInt32LE(file.bytes.length, 24); centre.writeUInt16LE(name.length, 28); centre.writeUInt32LE(offset, 42);
    locals.push(local, name, file.bytes); central.push(centre, name); offset += local.length + name.length + file.bytes.length;
  }
  const directory = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
function archiveAdapter(options: {afterWrite?: boolean; conflict?: boolean} = {}) {
  return vi.fn<typeof exportVaultArchive>(async input => {
    expect(input.createOnly).toBe(true); expect(path.basename(input.script)).toBe("vault-archive.ps1");
    const files = [] as {path: string; bytes: Buffer}[];
    for (const file of input.files) { const bytes = await fs.readFile(path.join(input.directory, file.path)); expect(bytes.length).toBe(file.bytes); expect(sha256(bytes)).toBe(file.sha256); files.push({path: file.path, bytes}); }
    const bytes = fixtureZip(files), result = {path: input.destination, bytes: bytes.length, sha256: sha256(bytes), files: files.length};
    await input.validated?.(result); input.signal.throwIfAborted();
    if (options.conflict) await fs.writeFile(input.destination, "intervening user file");
    await fs.writeFile(input.destination, bytes, {flag: "wx"});
    if (options.afterWrite) throw Error("archive acknowledgement lost"); return result;
  });
}
async function exportRequest(value: WindowsDeliveries, entry: WindowsDeliveryEntry, name = "accepted.zip") {
  const p = await value.exportPreview(refs(entry)); return {requestId: randomUUID(), previewId: p.id, fingerprint: p.fingerprint, destination: path.join(root, name)};
}
describe("exact inventory → explicit ZIP export", () => {
  it("exports the frozen inventory and preserves exact idempotent receipts across restart", async () => {
    const archive = archiveAdapter(), target = build({testAdapter: {archive}}), {entry} = await capture(target), request = await exportRequest(target, entry);
    const receipt = await target.export(request); expect(receipt.state).toBe("ready"); expect(sha256(await fs.readFile(request.destination))).toBe(receipt.sha256); expect((await target.export(request)).sha256).toBe(receipt.sha256);
    expect((await build().exportStatus({requestId: request.requestId, previewId: request.previewId, fingerprint: request.fingerprint}))?.state).toBe("ready"); expect(archive).toHaveBeenCalledOnce();
    await expect(target.export({...request, destination: path.join(root, "other.zip")})).rejects.toThrow("另一保存位置");
  });
  it("rejects expired export previews, tampered inventory and an existing destination", async () => {
    const archive = archiveAdapter(), target = build({testAdapter: {archive}}), {entry} = await capture(target), request = await exportRequest(target, entry);
    now += 11 * 60000; await expect(target.export(request)).rejects.toThrow("预览已过期"); now -= 11 * 60000;
    await fs.writeFile(request.destination, "existing file"); await expect(target.export(request)).rejects.toThrow("已存在文件"); expect(await fs.readFile(request.destination, "utf8")).toBe("existing file"); await fs.unlink(request.destination);
    const detail = await target.detail(refs(entry)); await fs.writeFile(path.join(root, "windows-deliveries", "versions", entry.id, detail.manifest.artifacts[0].path), "changed"); await expect(target.export(request)).rejects.toThrow(); expect(archive).not.toHaveBeenCalled();
  });
  it("does not overwrite a destination created after inspection", async () => {
    const target = build({testAdapter: {archive: archiveAdapter({conflict: true})}}), {entry} = await capture(target), request = await exportRequest(target, entry);
    await expect(target.export(request)).rejects.toThrow(); expect(await fs.readFile(request.destination, "utf8")).toBe("intervening user file"); expect((await target.read()).exports[0].state).toBe("failed");
  });
  it("recognizes a fully published ZIP after the adapter acknowledgement is lost", async () => {
    const target = build({testAdapter: {archive: archiveAdapter({afterWrite: true})}}), {entry} = await capture(target), request = await exportRequest(target, entry);
    expect((await target.export(request)).state).toBe("ready");
  });
  it("reconciles interrupted publishing only against the complete destination hash", async () => {
    const target = build({testAdapter: {archive: archiveAdapter()}}), {entry} = await capture(target), request = await exportRequest(target, entry); await target.export(request);
    const index = path.join(root, "windows-deliveries", "index.json"), state = JSON.parse(await fs.readFile(index, "utf8")); state.exports[0].state = "publishing"; await fs.writeFile(index, JSON.stringify(state));
    expect((await build().read()).exports[0].state).toBe("ready");
    await fs.writeFile(request.destination, "incomplete ZIP"); await fs.writeFile(index, JSON.stringify(state)); expect((await build().read()).exports[0].state).toBe("interrupted");
  });
});

async function nextAccepted(options: {goalPaths?: string[]; contextPackIds?: string[]} = {}) {
  const content = structuredClone(source.item), goalPaths = options.goalPaths ?? ["goal.txt"];
  const criteria: WindowsCriterion[] = content.criteria.filter(c => c.kind === "manual");
  criteria.push(...goalPaths.map(relative => ({id: randomUUID(), kind: "delivery" as const, required: true, text: `Accept ${relative}`, deliveryCheck: {kind: "file" as const, path: relative, label: relative, minBytes: 0}})));
  const updated = await board.patch({requestId: randomUUID(), expectedRevision: content.revision, id: content.id, patch: {criteria, contextPackIds: options.contextPackIds ?? []}});
  accepted = await board.prepareRun({requestId: randomUUID(), expectedRevision: updated.revision, id: content.id}); const run = accepted.item.runs.at(-1)!;
  for (const binding of run.jobs) { const job = fixture.store.data.jobs.find(value => value.id === binding.jobId)!; job.state = "completed"; delete job.stopIntent;
    job.delivery!.reports.push(await verifyDelivery(job.cwd, job.delivery!.checks, {revision: job.delivery!.revision, source: "manual"})); }
  accepted = await board.item(content.id); const view = accepted.runs.find(value => value.runId === run.id)!;
  accepted = await board.review({requestId: randomUUID(), expectedRevision: accepted.item.revision, id: content.id, runId: run.id, outcome: "accept", note: "I reviewed this new version", criteria: run.frozen.item.criteria.map(c => ({criterionId: c.id, outcome: "accepted"})), evidenceFingerprint: view.evidenceFingerprint});
  await refreshSource();
}
describe("historical versions → comparison and rework", () => {
  it("compares actual added, removed, changed and identical sealed artifacts across accepted runs", async () => {
    await fs.writeFile(path.join(cwd, "removed.txt"), "old file"); await nextAccepted({goalPaths: ["goal.txt", "removed.txt"]}); const first = (await capture()).entry;
    await fs.writeFile(path.join(cwd, "goal.txt"), "goal-level artifact revised\n"); await fs.writeFile(path.join(cwd, "added.txt"), "new file"); await nextAccepted({goalPaths: ["goal.txt", "added.txt"]}); const second = (await capture()).entry;
    const input = {leftId: first.id, leftSha256: first.manifestSha256, rightId: second.id, rightSha256: second.manifestSha256};
    const comparison = await service.compare(input); expect(comparison.counts).toEqual({added: 1, removed: 1, changed: 1, same: 1});
    const row = comparison.rows.find(row => row.relative === "goal.txt")!, diff = await service.diff({...input, artifactKey: row.key});
    expect(diff.kind).toBe("text"); expect(diff.lines).toContainEqual({kind: "remove", text: "goal-level artifact accepted"}); expect(diff.lines).toContainEqual({kind: "add", text: "goal-level artifact revised"});
    const sourceJobs = fixture.store.data.jobs.length, draft = await service.rework(refs(first)); expect(draft.deliveryId).toBe(first.id); expect(draft.prompt).toContain(first.manifestSha256); expect(fixture.store.data.jobs).toHaveLength(sourceJobs); expect(fixture.workers).toHaveLength(0);
  });
  it("classifies non-UTF8/binary files and large text without fabricating a diff", async () => {
    const first = (await capture()).entry; await fs.writeFile(path.join(cwd, "goal.txt"), Buffer.from([0, 255, 1])); await nextAccepted(); const binary = (await capture()).entry;
    expect((await service.diff({leftId: first.id, leftSha256: first.manifestSha256, rightId: binary.id, rightSha256: binary.manifestSha256, artifactKey: "goal:goal.txt"})).kind).toBe("binary");
    await fs.writeFile(path.join(cwd, "goal.txt"), "x".repeat(140000)); await nextAccepted(); const large = (await capture()).entry;
    expect((await service.diff({leftId: first.id, leftSha256: first.manifestSha256, rightId: large.id, rightSha256: large.manifestSha256, artifactKey: "goal:goal.txt"})).kind).toBe("tooLarge");
  });
  it("bounds line comparisons and rejects stale manifests and tampered comparison inputs", async () => {
    const first = (await capture()).entry; await fs.writeFile(path.join(cwd, "goal.txt"), Array.from({length: 550}, (_, i) => `line ${i}`).join("\n")); await nextAccepted(); const second = (await capture()).entry;
    const input = {leftId: first.id, leftSha256: first.manifestSha256, rightId: second.id, rightSha256: second.manifestSha256}; const diff = await service.diff({...input, artifactKey: "goal:goal.txt"}); expect(diff.truncated).toBe(true); expect(diff.lines.length).toBeLessThanOrEqual(800);
    await expect(service.compare({...input, leftSha256: "a".repeat(64)})).rejects.toThrow("清单已经变化");
    await fs.writeFile(path.join(root, "windows-deliveries", "versions", second.id, "artifacts/goal/goal.txt"), "tampered"); await expect(service.diff({...input, artifactKey: "goal:goal.txt"})).rejects.toThrow();
  });
  it("rejects duplicate authoritative identities and required manual stage review gaps", async () => {
    source.jobs.push(structuredClone(source.jobs[0])); await expect(preview()).rejects.toThrow("重复身份"); source.jobs.pop();
    source.item.runs.at(-1)!.frozen.item.steps[0].criteria.push({id: randomUUID(), kind: "manual", text: "Required human review", required: true});
    await expect(preview()).rejects.toThrow("人工接受条件");
  });
  it("binds immutable context provenance from a real captured and frozen context pack", async () => {
    const context = new WindowsContext({root, project: identity => identity === project.id ? project : undefined}); const p = await context.preview({projectId: project.id, title: "Accepted references", paths: ["stage.txt"], noteIds: []});
    const {pack} = await context.capture({revision: (await context.list()).revision, previewId: p.id});
    board = new WindowsWorkbench({root, platform: "win32", scheduler: fixture.scheduler, resolveContext: async (ids) => contextPrompt(await Promise.all(ids.map(id => context.get(id))))}); await board.load();
    await nextAccepted({contextPackIds: [pack.id]}); source.contextPacks = [pack];
    const {entry} = await capture(), detail = await service.detail(refs(entry)); expect(detail.manifest.context.packs[0].fingerprint).toBe(pack.fingerprint); expect(detail.manifest.context.packs[0].files[0].sha256).toBe(pack.files[0].sha256); expect(JSON.stringify(detail.manifest.context)).not.toContain("implementation accepted");
    source.contextPacks[0].files[0].content = "tampered context"; await expect(preview()).rejects.toThrow("上下文来源完整性");
  });
  it("binds a real verification service receipt and excludes raw command/log/path payloads", async () => {
    const executable = path.join(root, "private-check.exe"); await fs.writeFile(executable, "controlled fixture binary");
    const verifier = new WindowsVerification({root, validateAssociation: async (association, directory) => { expect(association.workId).toBe(source.item.id); expect(association.runId).toBe(source.runView.runId); expect(directory).toBe(cwd); }, testAdapter: {launch: async input => { input.stdout(Buffer.from("private raw log content")); return {completed: Promise.resolve({version: 1, id: input.id, exitCode: 0, signal: null}), stop: async () => {}, release: async () => {}}; }, recover: async () => {}}});
    try {
      const run = source.item.runs.at(-1)!, p = await verifier.preview({recipe: {name: "Delivery verification", executable, cwd, args: ["private argument"], expectedExitCode: 0, timeoutMs: 10000, sourcePaths: ["goal.txt"]}, association: {workId: source.item.id, runId: run.id, sourceFingerprint: run.fingerprint}});
      const started = await verifier.start({previewId: p.id, fingerprint: p.fingerprint}); await vi.waitFor(async () => expect((await verifier.detail(started.id)).status).toBe("passed")); const record = await verifier.detail(started.id);
      board = new WindowsWorkbench({root, platform: "win32", scheduler: fixture.scheduler, validateReviewEvidence: async (linked, evidence) => { expect(linked.id).toBe(run.id); expect(evidence[0].sha256).toBe(record.evidenceSha256); }}); await board.load(); accepted = await board.item(source.item.id);
      await board.review({requestId: randomUUID(), expectedRevision: accepted.item.revision, id: accepted.item.id, runId: run.id, outcome: "accept", note: "Accepted with actual program evidence", criteria: run.frozen.item.criteria.map(c => ({criterionId: c.id, outcome: "accepted"})), evidenceFingerprint: accepted.runs[0].evidenceFingerprint, verificationEvidence: [{id: record.id, sha256: record.evidenceSha256}]});
      await refreshSource(); source.verification = [record]; const {entry} = await capture(), detail = await service.detail(refs(entry));
      expect(detail.manifest.verification[0].evidenceSha256).toBe(record.evidenceSha256); const output = JSON.stringify(detail.manifest); for (const secret of [executable, cwd, "private raw log content", "private argument"]) expect(output).not.toContain(secret);
      await fs.writeFile(executable, "replaced executable"); await expect(preview()).rejects.toThrow();
    } finally { await verifier.shutdown(); }
  });
});


describe("bounded delivery rework authority", () => {
  it("bounds a 400-artifact long-path summary without truncating a listed path or its evidence identities", async () => {
    const {entry} = await capture(), {manifest} = await service.detail(refs(entry));
    const artifacts = Array.from({length: 400}, (_, index) => {
      const relative = Array.from({length: 10}, (_, segment) => `segment-${segment}-${"x".repeat(175)}`).join("/") + `/artifact-${index}.txt`;
      return {...manifest.artifacts[0], relative, path: `artifacts/goal/${relative}`, key: `goal:${relative}`};
    });
    const original = structuredClone(artifacts), text = deliveryReworkPrompt(entry, {...manifest, artifacts});
    expect(text.length).toBeLessThanOrEqual(12000);
    for (const reference of [entry.manifestSha256, entry.runId, manifest.run.fingerprint, manifest.acceptance.id, manifest.acceptance.evidenceFingerprint, "400", "manifest.json"]) expect(text).toContain(reference);
    const listed = text.split("\n").filter(line => line.startsWith("- "));
    expect(listed.length).toBeGreaterThan(0); expect(listed.length).toBeLessThanOrEqual(16);
    expect(text).toContain(`其余 ${400 - listed.length} 个产物`);
    for (const [index, line] of listed.entries()) expect(line).toBe(`- ${JSON.stringify(artifacts[index].relative)} · ${artifacts[index].sha256} · ${artifacts[index].bytes} bytes`);
    expect(artifacts).toEqual(original);
  });
  it("resolves a real sealed version and its original acceptance without mutating work or spawning tasks", async () => {
    const {entry} = await capture(), before = await board.read(), jobs = structuredClone(fixture.store.data.jobs), input = {deliveryId: entry.id, manifestSha256: entry.manifestSha256};
    const expected = await service.rework(refs(entry));
    expect(await service.resolveRework(input, {workId: entry.workId, runId: entry.runId})).toBe(expected.prompt);
    expect(await board.read()).toEqual(before); expect(fixture.store.data.jobs).toEqual(jobs); expect(fixture.workers).toHaveLength(0);
    expect(await build().resolveRework(input, {workId: entry.workId, runId: entry.runId})).toBe(expected.prompt);
  });
  it("refuses a mismatched goal or run before treating a delivery as a rework source", async () => {
    const {entry} = await capture(), input = {deliveryId: entry.id, manifestSha256: entry.manifestSha256};
    await expect(service.resolveRework(input, {workId: randomUUID(), runId: entry.runId})).rejects.toThrow("所选目标或运行");
    await expect(service.resolveRework(input, {workId: entry.workId, runId: randomUUID()})).rejects.toThrow("所选目标或运行");
  });
  it.each(["fingerprint", "frozen", "acceptance", "missing-acceptance"] as const)("rejects changed authoritative %s while retaining the sealed version", async change => {
    const {entry} = await capture();
    if (change === "fingerprint") source.item.runs[0].fingerprint = "b".repeat(64);
    else if (change === "frozen") source.item.runs[0].frozen.item.brief += "changed frozen content";
    else if (change === "acceptance") source.item.reviews.find(row => !row.stepId)!.note += "changed acceptance";
    else source.item.reviews = [];
    await expect(service.resolveRework({deliveryId: entry.id, manifestSha256: entry.manifestSha256}, {workId: entry.workId, runId: entry.runId})).rejects.toThrow("冻结内容或接受记录");
    expect((await service.verify(refs(entry))).valid).toBe(true); expect(fixture.workers).toHaveLength(0);
  });
  it("allows a later local draft while continuing to reference the exact historical accepted run", async () => {
    const {entry} = await capture(), original = (await service.rework(refs(entry))).prompt;
    await board.patch({requestId: randomUUID(), expectedRevision: accepted.item.revision, id: accepted.item.id, patch: {brief: "Later local draft to preserve"}});
    await refreshSource();
    expect(await service.resolveRework({deliveryId: entry.id, manifestSha256: entry.manifestSha256}, {workId: entry.workId, runId: entry.runId})).toBe(original);
    expect((await board.item(entry.workId)).item.brief).toBe("Later local draft to preserve");
  });
  it("resolves an older accepted delivery after a newer accepted run changed the live artifacts", async () => {
    const {entry} = await capture(), original = (await service.rework(refs(entry))).prompt;
    await fs.writeFile(path.join(cwd, "goal.txt"), "A later accepted artifact"); await nextAccepted();
    const resolver = build({source: async ({workId, runId}) => {
      const view = await board.item(workId);
      return {project: view.project, item: view.item, runView: view.runs.find(run => run.runId === runId)!, jobs: structuredClone(fixture.store.data.jobs), contextPacks: [], verification: []};
    }});
    expect(await resolver.resolveRework({deliveryId: entry.id, manifestSha256: entry.manifestSha256}, {workId: entry.workId, runId: entry.runId})).toBe(original);
    expect(await fs.readFile(path.join(cwd, "goal.txt"), "utf8")).toBe("A later accepted artifact"); expect(fixture.workers).toHaveLength(0);
  });
  it("rejects a corrupted sealed file and an archived source before returning an authoritative repair prompt", async () => {
    const {entry} = await capture(), {manifest} = await service.detail(refs(entry)), input = {deliveryId: entry.id, manifestSha256: entry.manifestSha256}, binding = {workId: entry.workId, runId: entry.runId};
    source.item.archivedAt = 1; await expect(service.resolveRework(input, binding)).rejects.toThrow("本机原目标或原运行"); delete source.item.archivedAt;
    await fs.writeFile(path.join(root, "windows-deliveries", "versions", entry.id, manifest.artifacts[0].path), "changed sealed content");
    await expect(service.resolveRework(input, binding)).rejects.toThrow(); expect(fixture.workers).toHaveLength(0);
  });
});
