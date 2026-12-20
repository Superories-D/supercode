import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Job } from "../shared/types";
import type { WindowsProjectProfile, WindowsWorkItem, WindowsRunView, WindowsWorkRun, WindowsReviewDecision } from "../shared/windows-workbench";
import { windowsProjectProfileSchema, windowsWorkItemSchema } from "../shared/windows-workbench";
import { contextPackSchema, contextPrompt, contextPath, type ContextPack } from "../shared/windows-context";
import { deliveryAccepted, type DeliveryCheck, type DeliveryReport } from "../shared/delivery";
import { verificationRecordSchema, type VerificationRecord } from "../shared/windows-verification";
import { verifyDelivery } from "../core/delivery";
import { atomicWrite } from "../core/store";
import { redact } from "../core/redact";
import { copyVerifiedArtifact, verifyVaultFile } from "./vault-file";
import { exportVaultArchive, cleanupVaultExport, type ArchiveFile, type ArchiveResult } from "./vault-archive";
import { sha256 } from "./vault-bundle";
import { writeWindowsJson, WindowsUncertainWrite } from "./windows-durable-json";
import { workbenchFingerprint } from "./windows-workbench-store";
import { verificationRecordDigest } from "./windows-verification";
import { assertWindowsLocalFilePath } from "./windows-files";
import { deliveryReworkPrompt } from "./windows-delivery-rework";
import { DELIVERY_LIMITS, windowsDeliveryStateSchema, windowsDeliveryManifestSchema, windowsDeliveryCompareInputSchema,
  type WindowsDeliveryState, type WindowsDeliveryManifest, type WindowsDeliveryArtifact, type WindowsDeliveryEntry,
  type WindowsDeliveryPreview, type WindowsDeliveryExportPreview, type WindowsDeliveryExport, type WindowsDeliveriesView,
  type WindowsDeliveryComparison, type WindowsDeliveryDiff, type WindowsDeliveryRework,
} from "../shared/windows-deliveries";
import type { VaultProgress } from "../shared/vault";

const id = z.string().uuid(), digest = z.string().regex(/^[a-f0-9]{64}$/), revision = z.number().int().nonnegative();
const ref = z.object({id, manifestSha256: digest}).strict();
const exportIntent = z.object({requestId: id, previewId: id, fingerprint: digest}).strict();
const captureInput = z.object({requestId: id, expectedRevision: revision, previewId: id, fingerprint: digest}).strict();
const message = (error: unknown) => redact(error instanceof Error ? error.message : String(error)).slice(0, 4000);
const samePath = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const signature = (report: DeliveryReport) => workbenchFingerprint(report.findings.map(f => ({check: f.check, status: f.status, code: f.code, bytes: f.bytes, sha256: f.sha256})));
const strictUtf8 = (value: Buffer) => { const decoded = new TextDecoder("utf-8", {fatal: true}).decode(value); if (decoded.includes("\0")) throw Error("binary"); return decoded; };

export interface WindowsDeliverySource {
  project: WindowsProjectProfile; item: WindowsWorkItem; runView: WindowsRunView; jobs: Job[];
  contextPacks: ContextPack[]; verification: VerificationRecord[];
}
type Prepared = {view: WindowsDeliveryPreview; sourceFingerprint: string; cwd: string; sources: {cwd: string; artifact: WindowsDeliveryArtifact}[]};
type Operation = {id: string; kind: "capture" | "verify" | "export"; controller: AbortController};
export interface WindowsDeliveriesOptions {
  root: string; scripts: string;
  source: (input: {workId: string; runId: string}) => Promise<WindowsDeliverySource>;
  acquireLease?: (cwd: string, ownerId: string) => Promise<() => void | Promise<void>>;
  changed?: () => void; now?: () => number; write?: typeof atomicWrite;
  testAdapter?: {archive?: typeof exportVaultArchive; copy?: typeof copyVerifiedArtifact};
}
export class WindowsDeliveries {
  private root: string;
  private canonicalRoot?: string; private indexText?: string;
  private state: WindowsDeliveryState = {version: 1, revision: 0, entries: [], receipts: [], exports: []};
  private issue?: string; private uncertain = false; private loaded = false; private loading?: Promise<void>;
  private chain: Promise<unknown> = Promise.resolve(); private active?: Operation; private progress?: VaultProgress; private closing = false;
  private previews = new Map<string, Prepared>();
  private exportPreviews = new Map<string, WindowsDeliveryExportPreview>();
  constructor(private options: WindowsDeliveriesOptions) { this.root = path.join(options.root, "windows-deliveries"); }
  private async assertStorePath(directory = this.root) {
    if (!this.canonicalRoot || !samePath(await fs.realpath(this.root), this.canonicalRoot)) throw Error("交付存储位置已变化，未继续写入");
    const relative = path.relative(this.root, directory);
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw Error("交付存储路径无效");
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(await fs.realpath(directory), path.join(this.canonicalRoot, relative))) throw Error("交付存储目录已被重定向");
  }
  private now() { return this.options.now?.() ?? Date.now(); }
  private available() { if (process.platform !== "win32" && !this.options.testAdapter) throw Error("目标交付版本仅支持 Windows"); }
  private notify() { try { this.options.changed?.(); } catch {} }
  private queue<T>(action: () => Promise<T>) { const task = this.chain.then(action); this.chain = task.catch(() => {}); return task; }
  private get index() { return path.join(this.root, "index.json"); }
  private directory(identity: string) { return path.join(this.root, "versions", id.parse(identity)); }
  private writable(expected?: number) { if (this.closing || this.issue || this.uncertain) throw Error(this.issue || "交付版本服务正在关闭"); if (expected !== undefined && expected !== this.state.revision) throw Error("交付版本列表已变化，请刷新后重试"); }
  private entry(identity: string) { const value = this.state.entries.find(item => item.id === id.parse(identity)); if (!value) throw Error("交付版本不存在"); return value; }
  private async commit(next: WindowsDeliveryState) {
    if (this.uncertain) throw Error(this.issue || "交付版本保存结果无法确认");
    const checked = windowsDeliveryStateSchema.parse(next), text = JSON.stringify(checked);
    if (Buffer.byteLength(text) > 24 * 1024 * 1024) throw Error("交付版本索引超过容量上限");
    await this.assertStorePath();
    try { await writeWindowsJson(this.index, text, this.indexText, this.options.write); }
    catch (error) { if (error instanceof WindowsUncertainWrite) { this.uncertain = true; this.issue = error.message; } throw error; }
    this.state = checked; this.indexText = text; this.notify();
  }
  private async change(action: (next: WindowsDeliveryState) => void) { const next = structuredClone(this.state); action(next); next.revision++; await this.commit(next); }
  async load() {
    this.available(); if (this.loaded) return; if (this.loading) return this.loading;
    this.loading = (async () => {
      await fs.mkdir(this.root, {recursive: true, mode: 0o700});
      if ((await fs.lstat(this.root)).isSymbolicLink()) throw Error("交付存储根目录不可为链接");
      this.canonicalRoot = await fs.realpath(this.root);
      await fs.mkdir(path.join(this.root, "versions"), {recursive: true, mode: 0o700});
      await fs.mkdir(path.join(this.root, "staging"), {recursive: true, mode: 0o700});
      await fs.mkdir(path.join(this.root, "requests"), {recursive: true, mode: 0o700});
      for (const part of ["versions", "staging", "requests"]) await this.assertStorePath(path.join(this.root, part));
      try {
        if ((await fs.lstat(this.index)).isSymbolicLink()) throw Error("index redirected");
        if ((await fs.stat(this.index)).size > 24 * 1024 * 1024) throw Error("index too large");
        const raw = await fs.readFile(this.index, "utf8");
        this.state = windowsDeliveryStateSchema.parse(JSON.parse(raw)); this.indexText = raw;
        if (new Set(this.state.entries.map(item => item.id)).size !== this.state.entries.length || new Set(this.state.receipts.map(item => item.requestId)).size !== this.state.receipts.length || new Set(this.state.exports.map(item => item.requestId)).size !== this.state.exports.length) throw Error("duplicate identities");
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") { this.issue = "交付版本索引无法读取，原文件已保留；请先检查恢复数据"; this.loaded = true; return; } }
      const next = structuredClone(this.state); let changed = false;
      for (const entry of next.entries) if (entry.status === "copying") {
        changed = true;
        try { await this.stored(entry, true); entry.status = "ready"; entry.sealedAt = this.now(); entry.issue = "已从完整封存文件恢复确认，未重新复制源项目"; }
        catch { entry.status = "interrupted"; entry.issue = "上次封存未完成，原暂存文件已保留；请重新预览后创建新版本"; }
      }
      for (const exported of next.exports) if (["packing", "publishing"].includes(exported.state)) {
        changed = true;
        try {
          if (exported.state !== "publishing" || exported.bytes === undefined || !exported.sha256 || !exported.files) throw Error("unpublished");
          await this.checkExport(exported); exported.state = "ready"; exported.finishedAt = this.now();
        } catch { exported.state = "interrupted"; exported.issue = "上次导出未确认完成，未自动覆盖目标文件"; }
        if (exported.temporary) await cleanupVaultExport(exported.temporary, exported.destination, path.join(this.root, "requests")).catch(() => {});
      }
      if (changed) { next.revision++; await this.commit(next); }
      this.loaded = true;
    })();
    try { await this.loading; } catch (error) { this.issue = `交付版本恢复未完成：${message(error)}`; throw error; } finally { this.loading = undefined; }
  }
  async read(input: unknown = {}): Promise<WindowsDeliveriesView> {
    await this.load(); const filter = z.object({projectId: id.optional(), workId: id.optional()}).strict().parse(input);
    const entries = this.state.entries.filter(item => (!filter.projectId || item.projectId === filter.projectId) && (!filter.workId || item.workId === filter.workId));
    return {revision: this.state.revision, entries: structuredClone(entries).sort((a, b) => b.createdAt - a.createdAt),
      exports: structuredClone(this.state.exports.filter(item => entries.some(entry => entry.id === item.deliveryId))), issue: this.issue,
      active: this.active && {id: this.active.id, kind: this.active.kind}, progress: structuredClone(this.progress)};
  }
  private async inspect(workId: string, runId: string, title: string, versionId: string, sealedAt: number): Promise<Prepared> {
    const source = await this.options.source({workId, runId});
    if (new Set(source.jobs.map(value => value.id)).size !== source.jobs.length || new Set(source.verification.map(value => value.id)).size !== source.verification.length) throw Error("交付来源存在重复身份，无法可靠关联证据");
    const item = windowsWorkItemSchema.parse(source.item), project = windowsProjectProfileSchema.parse(source.project), run = item.runs.find(value => value.id === runId), runView = source.runView;
    if (item.id !== workId || item.projectId !== project.id || !run || run.frozen.project.id !== project.id || runView.itemId !== workId || runView.runId !== runId || run.acceptedAt === undefined || runView.state !== "accepted") throw Error("只能封存用户已经接受的目标运行，任务完成不能替代接受");
    const review = item.reviews.filter(value => value.runId === run.id && !value.stepId).at(-1);
    if (!review || review.outcome !== "accept" || review.evidenceFingerprint !== runView.evidenceFingerprint || review.criteria.some(value => !run.frozen.item.criteria.some(criterion => criterion.id === value.criterionId)) ||
      run.frozen.item.criteria.some(criterion => criterion.required && !review.criteria.some(value => value.criterionId === criterion.id && value.outcome === "accepted"))) throw Error("目标的人工接受记录已变化或缺少必需条件");
    const stageReviews: WindowsReviewDecision[] = [], evidence: WindowsDeliveryManifest["criteriaEvidence"] = [], sources: Prepared["sources"] = [];
    const jobs: Job[] = [];
    const add = async (cwd: string, checks: DeliveryCheck[], report: DeliveryReport | undefined, scope: "goal" | "stage", stepId?: string, jobId?: string) => {
      if (!checks.length) return;
      if (!report || report.status !== "passed" || workbenchFingerprint(report.findings.map(f => f.check)) !== workbenchFingerprint(checks)) throw Error("接受时的文件检查不完整，请重新检查并审阅目标");
      const current = await verifyDelivery(cwd, checks, {revision: report.revision, source: "manual"});
      if (current.status !== "passed" || signature(current) !== signature(report)) throw Error("源产物与接受时的完整文件指纹不一致，未创建交付版本");
      evidence.push({scope, stepId, jobId, report: structuredClone(report)});
      const known = new Map<string, WindowsDeliveryArtifact>();
      for (const [index, finding] of current.findings.entries()) {
        if (finding.status !== "passed" || finding.sha256 === undefined || finding.bytes === undefined || finding.bytes > DELIVERY_LIMITS.fileBytes) throw Error("产物缺少完整指纹或超过单文件 256 MiB 上限");
        const relative = contextPath.parse(finding.check.path).replaceAll("\\", "/"), key = `${scope === "goal" ? "goal" : stepId}:${relative.toLowerCase()}`;
        const prior = known.get(key);
        if (prior) { if (prior.bytes !== finding.bytes || prior.sha256 !== finding.sha256) throw Error("同一产物的接受证据不一致"); prior.checkIndices.push(index); }
        else {
          const artifact: WindowsDeliveryArtifact = {key, scope, stepId, jobId, relative, path: `artifacts/${scope === "goal" ? "goal" : `stages/${stepId}`}/${relative}`, bytes: finding.bytes, sha256: finding.sha256, checkIndices: [index]};
          known.set(key, artifact); sources.push({cwd, artifact});
        }
      }
    };
    for (const [index, step] of run.frozen.item.steps.entries()) {
      const link = run.jobs.find(link => link.stepId === step.id), job = source.jobs.find(job => job.id === link?.jobId);
      if (!job || job.windowsPlan?.runId !== run.id || job.windowsPlan.workItemId !== item.id || job.windowsPlan.stepId !== step.id || job.state !== "completed" || job.recoveryRequired || job.completionPending || job.autoRecovery || !deliveryAccepted(job.delivery)) throw Error("关联阶段的真实状态或进程归属已变化");
      if (workbenchFingerprint(job.delivery?.checks || []) !== workbenchFingerprint(run.frozen.inputs[index]?.deliveryChecks || [])) throw Error("阶段文件检查与冻结计划不一致");
      jobs.push(job);
      const stageReview = item.reviews.filter(value => value.runId === run.id && value.stepId === step.id).at(-1);
      if (step.criteria.some(c => c.kind === "manual" && c.required)) {
        if (stageReview?.outcome !== "accept" || stageReview.evidenceFingerprint !== runView.jobs.find(value => value.stepId === step.id)?.evidenceFingerprint || step.criteria.some(c => c.required && !stageReview.criteria.some(value => value.criterionId === c.id && value.outcome === "accepted"))) throw Error("阶段的人工接受条件未保持有效");
      }
      if (stageReview?.outcome === "accept") stageReviews.push(stageReview);
      await add(job.cwd, job.delivery?.checks || [], job.delivery?.reports.at(-1), "stage", step.id, job.id);
    }
    const checks = run.frozen.item.criteria.filter(c => c.kind === "delivery" && (c.required || review.criteria.some(value => value.criterionId === c.id && value.outcome === "accepted"))).map(c => c.kind === "delivery" ? c.deliveryCheck : null).filter((value): value is DeliveryCheck => !!value);
    await add(run.frozen.project.cwd, checks, review.deliveryEvidence, "goal");
    if (!sources.length) throw Error("此已接受目标没有可封存的文件产物，请先声明文件验收条件");
    const totalBytes = sources.reduce((sum, source) => sum + source.artifact.bytes, 0);
    if (sources.length > DELIVERY_LIMITS.artifacts || totalBytes > DELIVERY_LIMITS.bytes) throw Error("目标交付超过 400 个产物或 1 GiB 上限");
    const packs = run.frozen.context.ids.map(identity => {
      const pack = source.contextPacks.find(value => value.id === identity);
      if (!pack || pack.projectId !== project.id) throw Error("冻结运行的上下文来源缺失");
      const parsed = contextPackSchema.parse(pack);
      if (sha256(JSON.stringify({projectId: parsed.projectId, title: parsed.title, files: parsed.files, notes: parsed.notes})) !== parsed.fingerprint || parsed.files.some(file => Buffer.byteLength(file.content) !== file.bytes || sha256(file.content) !== file.sha256)) throw Error("上下文来源完整性检查失败");
      return parsed;
    });
    if (new Set(source.contextPacks.map(pack => pack.id)).size !== source.contextPacks.length || contextPrompt(packs) !== run.frozen.context.prompt || workbenchFingerprint(run.frozen.context.prompt) !== run.frozen.context.fingerprint) throw Error("上下文资料与冻结运行不一致");
    const verification: WindowsDeliveryManifest["verification"] = [];
    for (const reference of review.verificationEvidence) {
      const candidate = source.verification.find(value => value.id === reference.id);
      if (!candidate) throw Error("人工接受引用的程序验收记录缺失");
      const record = verificationRecordSchema.parse(candidate);
      if (record.evidenceSha256 !== reference.sha256 || verificationRecordDigest(record) !== reference.sha256 || record.status !== "passed" || !record.outputComplete || record.timedOut || record.cancelled || record.exitCode == null || record.signal || !record.finishedAt || !record.source.files.length || record.sourceAfter?.status !== "current" || record.association?.workId !== workId || record.association.runId !== runId || record.association.sourceFingerprint !== run.fingerprint || !samePath(await fs.realpath(record.recipe.cwd), await fs.realpath(run.frozen.project.cwd))) throw Error("人工接受引用的真实验收证据已变化或未关联本轮运行");
      for (const file of record.source.files) await verifyVaultFile(record.recipe.cwd, file);
      await verifyVaultFile(path.dirname(record.recipe.executable), {path: path.basename(record.recipe.executable), bytes: record.executableBytes, sha256: record.executableSha256});
      verification.push({id: record.id, evidenceSha256: reference.sha256, executableName: path.basename(record.recipe.executable), executableSha256: record.executableSha256,
        sourceFingerprint: record.source.fingerprint, source: record.source.files, expectedExitCode: record.recipe.expectedExitCode, exitCode: record.exitCode,
        timedOut: false, cancelled: false, outputComplete: true, startedAt: record.startedAt, finishedAt: record.finishedAt,
        stdout: {bytes: record.stdout.bytes, sha256: record.stdout.sha256}, stderr: {bytes: record.stderr.bytes, sha256: record.stderr.sha256}});
    }
    const manifest = windowsDeliveryManifestSchema.parse({format: "codex-relay-accepted-delivery", version: 1, id: versionId, title, sealedAt,
      project: {id: project.id, name: run.frozen.project.name}, work: {id: item.id, title: run.frozen.item.title, brief: run.frozen.item.brief, scope: run.frozen.item.scope, exclusions: run.frozen.item.exclusions, criteria: run.frozen.item.criteria, steps: run.frozen.item.steps},
      run: {id: run.id, fingerprint: run.fingerprint, workItemRevision: run.workItemRevision, projectRevision: run.projectRevision, createdAt: run.createdAt, acceptedAt: run.acceptedAt ?? review.createdAt, evidenceFingerprint: runView.evidenceFingerprint},
      acceptance: review, stageAcceptance: stageReviews, criteriaEvidence: evidence,
      context: {fingerprint: run.frozen.context.fingerprint, packs: packs.map(pack => ({id: pack.id, title: pack.title, fingerprint: pack.fingerprint,
        files: pack.files.map(({path, bytes, sha256}) => ({path, bytes, sha256})), notes: pack.notes.map(note => ({id: note.id, title: note.title, kind: note.kind, revision: note.revision, bodySha256: sha256(note.body)}))}))},
      verification, artifacts: sources.map(source => source.artifact), totalBytes});
    const sourceFingerprint = workbenchFingerprint({projectRevision: project.revision, itemRevision: item.revision, run, review, stageReviews, evidence: runView.evidenceFingerprint,
      jobs: jobs.map(job => ({id: job.id, cwd: job.cwd, projectCwd: job.projectCwd, state: job.state, delivery: job.delivery, windowsPlan: job.windowsPlan})), context: manifest.context, verification});
    return {view: {id: randomUUID(), fingerprint: workbenchFingerprint({sourceFingerprint, manifest}), createdAt: this.now(), expiresAt: this.now() + 15 * 60000, manifest}, sourceFingerprint, cwd: run.frozen.project.cwd, sources};
  }
  async preview(input: unknown) {
    await this.load(); this.writable(); const value = z.object({workId: id, runId: id, title: z.string().trim().min(1).max(200)}).strict().parse(input);
    const prepared = await this.inspect(value.workId, value.runId, value.title, randomUUID(), this.now());
    while (this.previews.size >= 8) this.previews.delete(this.previews.keys().next().value!);
    this.previews.set(prepared.view.id, prepared); return structuredClone(prepared.view);
  }
  private metadata(manifest: WindowsDeliveryManifest) {
    const text = JSON.stringify(manifest, null, 2) + "\n";
    if (Buffer.byteLength(text) > DELIVERY_LIMITS.manifestBytes) throw Error("交付版本清单超过容量上限");
    const readme = `# ${manifest.title}\n\nAccepted WorkItem delivery · ${manifest.id}\n\nProject: ${manifest.project.name}\nObjective: ${manifest.work.title}\nRun: ${manifest.run.id}\nAccepted decision: ${manifest.acceptance.id}\n\nThis package contains exact copies of the accepted file evidence. Completion alone is not acceptance.\nSHA256SUMS.txt lists full-file digests for all artifacts and the manifest.\nStructured provenance excludes local directories, raw command arguments/logs, runtime homes and account data. Authored text and artifact content are preserved and can contain project-sensitive information.\n`;
    const files = [{path: "manifest.json", content: text}, {path: "README.md", content: readme}];
    const sums = [...files.map(file => `${sha256(file.content)}  ${file.path}`), ...manifest.artifacts.map(file => `${file.sha256}  ${file.path}`)].join("\n") + "\n";
    files.push({path: "SHA256SUMS.txt", content: sums}); return files;
  }
  capture(input: unknown) {
    const value = captureInput.parse(input), fingerprint = workbenchFingerprint(value);
    return this.queue(async () => {
      await this.load(); const receipt = this.state.receipts.find(item => item.requestId === value.requestId);
      if (receipt) { if (receipt.fingerprint !== fingerprint) throw Error("此封存请求身份已用于其他内容"); return structuredClone(this.entry(receipt.entryId)); }
      this.writable(value.expectedRevision);
      if (this.state.entries.length >= DELIVERY_LIMITS.versions || this.state.receipts.length >= DELIVERY_LIMITS.receipts) throw Error("交付版本保留数量已达到上限");
      const saved = this.previews.get(value.previewId);
      if (!saved || saved.view.expiresAt <= this.now() || saved.view.fingerprint !== value.fingerprint) throw Error("交付封存预览已过期或变化，请重新预览");
      const identity = saved.view.manifest.id, release = await this.options.acquireLease?.(saved.cwd, identity), operation: Operation = {id: identity, kind: "capture", controller: new AbortController()};
      this.active = operation; this.notify(); let admitted = false, stagingOwned = false, publishedHere = false;
      const staging = path.join(this.root, "staging", identity);
      try {
        const fresh = await this.inspect(saved.view.manifest.work.id, saved.view.manifest.run.id, saved.view.manifest.title, identity, saved.view.manifest.sealedAt);
        if (fresh.sourceFingerprint !== saved.sourceFingerprint || workbenchFingerprint(fresh.view.manifest) !== workbenchFingerprint(saved.view.manifest)) throw Error("目标来源、接受决定或产物已经变化，请重新预览");
        operation.controller.signal.throwIfAborted();
        const metadata = this.metadata(saved.view.manifest), entry: WindowsDeliveryEntry = {id: identity, requestId: value.requestId, projectId: saved.view.manifest.project.id, workId: saved.view.manifest.work.id, runId: saved.view.manifest.run.id,
          title: saved.view.manifest.title, createdAt: this.now(), status: "copying", totalBytes: saved.view.manifest.totalBytes, artifactCount: saved.sources.length,
          manifestSha256: sha256(metadata[0].content), metadata: metadata.map(file => ({path: file.path, bytes: Buffer.byteLength(file.content), sha256: sha256(file.content)}))};
        await this.change(next => { next.entries.push(entry); next.receipts.push({requestId: value.requestId, fingerprint, entryId: identity}); }); admitted = true;
        await this.assertStorePath(path.join(this.root, "staging"));
        await fs.mkdir(staging, {mode: 0o700}); stagingOwned = true;
        let completedBytes = 0, count = 0;
        for (const source of saved.sources) {
          await (this.options.testAdapter?.copy ?? copyVerifiedArtifact)({cwd: source.cwd, relative: source.artifact.relative, stagingRoot: staging, output: source.artifact.path,
            bytes: source.artifact.bytes, sha256: source.artifact.sha256, signal: operation.controller.signal,
            progress: value => { this.progress = {id: identity, path: source.artifact.relative, phase: value.phase, bytes: completedBytes + value.bytes, totalBytes: entry.totalBytes, files: count, totalFiles: entry.artifactCount}; this.notify(); }});
          completedBytes += source.artifact.bytes; count++;
        }
        const checked = await this.inspect(saved.view.manifest.work.id, saved.view.manifest.run.id, saved.view.manifest.title, identity, saved.view.manifest.sealedAt);
        if (checked.sourceFingerprint !== saved.sourceFingerprint) throw Error("封存期间目标来源或接受证据发生变化");
        for (const file of metadata) { operation.controller.signal.throwIfAborted(); await atomicWrite(path.join(staging, file.path), file.content); }
        for (const file of [...entry.metadata, ...saved.view.manifest.artifacts]) await verifyVaultFile(staging, file, operation.controller.signal);
        await this.assertStorePath(path.join(this.root, "versions"));
        try { await fs.lstat(this.directory(identity)); throw Error("交付版本目标目录已存在，未覆盖任何文件"); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        operation.controller.signal.throwIfAborted(); await fs.rename(staging, this.directory(identity)); stagingOwned = false; publishedHere = true;
        await this.change(next => { const current = next.entries.find(item => item.id === identity)!; current.status = "ready"; current.sealedAt = this.now(); current.verification = {at: this.now(), valid: true}; });
        this.previews.delete(value.previewId); return structuredClone(this.entry(identity));
      } catch (error) {
        if (admitted && !this.uncertain) {
          // A complete published directory is durable even if the index ack was lost.
          let published = false;
          try { if (publishedHere) { await this.stored(this.entry(identity), true); published = true; } } catch {}
          await this.change(next => { const entry = next.entries.find(item => item.id === identity)!; entry.status = published ? "ready" : operation.controller.signal.aborted ? "interrupted" : "failed";
            entry.issue = published ? undefined : message(error); if (published) entry.sealedAt = this.now(); }).catch(() => {});
          if (published && this.entry(identity).status === "ready") return structuredClone(this.entry(identity));
        }
        if (stagingOwned) await fs.rm(staging, {recursive: true}).catch(() => {});
        throw error;
      } finally { try { await release?.(); } finally { if (this.active === operation) this.active = undefined; this.progress = undefined; this.notify(); } }
    });
  }
  private async stored(entry: WindowsDeliveryEntry, all: boolean, signal?: AbortSignal) {
    const directory = this.directory(entry.id); await this.assertStorePath(path.join(this.root, "versions")); await this.assertStorePath(directory);
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error("封存目录已变化");
    for (const file of entry.metadata) await verifyVaultFile(directory, file, signal);
    const file = path.join(directory, "manifest.json"); if ((await fs.stat(file)).size > DELIVERY_LIMITS.manifestBytes) throw Error("交付清单超过容量上限");
    const raw = await fs.readFile(file, "utf8");
    if (sha256(raw) !== entry.manifestSha256) throw Error("交付清单完整性检查失败");
    const manifest = windowsDeliveryManifestSchema.parse(JSON.parse(raw));
    if (manifest.id !== entry.id || manifest.project.id !== entry.projectId || manifest.work.id !== entry.workId || manifest.run.id !== entry.runId || manifest.totalBytes !== entry.totalBytes || manifest.artifacts.length !== entry.artifactCount) throw Error("交付清单身份与持久索引不一致");
    if (all) for (const artifact of manifest.artifacts) await verifyVaultFile(directory, artifact, signal);
    return manifest;
  }
  async detail(input: unknown) {
    await this.load(); const value = z.object({id, manifestSha256: digest.optional()}).strict().parse(input), entry = this.entry(value.id);
    if (entry.status !== "ready" || value.manifestSha256 && value.manifestSha256 !== entry.manifestSha256) throw Error("交付版本尚未封存或清单已经变化");
    return {entry: structuredClone(entry), manifest: await this.stored(entry, false)};
  }
  /** Main-service adapter only; do not expose local storage paths over renderer IPC. */
  async packageSource(input: unknown) {
    const value = ref.parse(input), {entry, manifest} = await this.detail(value); await this.stored(entry, true);
    return {entry, manifest, directory: this.directory(entry.id), files: [...entry.metadata, ...manifest.artifacts.map(({path, bytes, sha256}) => ({path, bytes, sha256}))]};
  }
  verify(input: unknown) { const value = ref.parse(input); return this.queue(async () => {
    await this.load(); this.writable(); const entry = this.entry(value.id); if (entry.status !== "ready" || entry.manifestSha256 !== value.manifestSha256) throw Error("交付版本不可复核");
    const operation: Operation = {id: entry.id, kind: "verify", controller: new AbortController()}; this.active = operation; this.notify();
    let valid = true, issue: string | undefined;
    try { await this.stored(entry, true, operation.controller.signal); } catch (error) { valid = false; issue = message(error); }
    try { await this.change(next => { next.entries.find(item => item.id === entry.id)!.verification = {at: this.now(), valid, issue}; }); return {id: entry.id, valid, issue}; }
    finally { this.active = undefined; this.notify(); }
  }); }
  async exportPreview(input: unknown) {
    await this.load(); this.writable(); const value = ref.parse(input), {entry, manifest} = await this.detail(value); await this.stored(entry, true);
    const files: ArchiveFile[] = [...entry.metadata, ...manifest.artifacts.map(({path, bytes, sha256}) => ({path, bytes, sha256}))];
    const content = {deliveryId: entry.id, manifestSha256: entry.manifestSha256, files};
    const preview: WindowsDeliveryExportPreview = {id: randomUUID(), ...content, fingerprint: workbenchFingerprint(content), expiresAt: this.now() + 10 * 60000,
      fileName: `delivery-${entry.id}.zip`, totalBytes: files.reduce((sum, file) => sum + file.bytes, 0)};
    while (this.exportPreviews.size >= 8) this.exportPreviews.delete(this.exportPreviews.keys().next().value!);
    this.exportPreviews.set(preview.id, preview); return structuredClone(preview);
  }
  async exportStatus(input: unknown) { await this.load(); const value = exportIntent.parse(input), previous = this.state.exports.find(item => item.requestId === value.requestId);
    if (!previous) return null; if (previous.intentFingerprint !== workbenchFingerprint(value)) throw Error("此导出请求身份已用于其他交付包"); return structuredClone(previous); }
  private async checkExport(value: WindowsDeliveryExport) {
    if (value.bytes === undefined || !value.sha256) throw Error("导出完整回执缺失");
    await verifyVaultFile(path.dirname(value.destination), {path: path.basename(value.destination), bytes: value.bytes, sha256: value.sha256});
  }
  export(input: unknown) {
    const value = exportIntent.extend({destination: z.string().min(1).max(32700)}).strict().parse(input);
    return this.queue(async () => {
      await this.load(); const intent = exportIntent.parse({requestId: value.requestId, previewId: value.previewId, fingerprint: value.fingerprint}), previous = await this.exportStatus(intent);
      if (previous) { if (!samePath(previous.destination, value.destination)) throw Error("此导出请求已绑定另一保存位置"); return previous; }
      this.writable(); if (this.state.exports.length >= DELIVERY_LIMITS.receipts) throw Error("导出回执保留数量已达到上限");
      const preview = this.exportPreviews.get(value.previewId);
      if (!preview || preview.expiresAt <= this.now() || preview.fingerprint !== value.fingerprint) throw Error("交付导出预览已过期或变化，请重新预览");
      assertWindowsLocalFilePath(value.destination); if (!/\.zip$/i.test(value.destination)) throw Error("请选择 ZIP 文件保存位置");
      try { await fs.lstat(value.destination); throw Error("导出位置已存在文件，未覆盖；请选择新的文件名"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      const entry = this.entry(preview.deliveryId); if (entry.status !== "ready" || entry.manifestSha256 !== preview.manifestSha256) throw Error("交付版本已经变化");
      await this.stored(entry, true);
      const operation: Operation = {id: value.requestId, kind: "export", controller: new AbortController()}; this.active = operation; this.notify();
      const record: WindowsDeliveryExport = {requestId: value.requestId, previewId: preview.id, fingerprint: preview.fingerprint, intentFingerprint: workbenchFingerprint(intent), deliveryId: entry.id,
        destination: value.destination, createdAt: this.now(), state: "packing"};
      try {
        await this.change(next => { next.exports.push(record); });
        const result = await (this.options.testAdapter?.archive ?? exportVaultArchive)({directory: this.directory(entry.id), destination: value.destination, requestRoot: path.join(this.root, "requests"),
          script: path.join(this.options.scripts, "vault-archive.ps1"), files: preview.files, createOnly: true, signal: operation.controller.signal,
          progress: progress => { this.progress = {id: value.requestId, ...progress}; this.notify(); }, publishing: () => {},
          prepared: async temporary => { await this.change(next => { next.exports.find(item => item.requestId === value.requestId)!.temporary = temporary; }); },
          validated: async result => { await this.change(next => { Object.assign(next.exports.find(item => item.requestId === value.requestId)!, {state: "publishing", bytes: result.bytes, sha256: result.sha256, files: result.files}); }); },
        });
        if (result.path !== value.destination || result.files !== preview.files.length) throw Error("ZIP 回执与预览清单不一致");
        await this.checkExport({...record, ...result});
        await this.change(next => { Object.assign(next.exports.find(item => item.requestId === value.requestId)!, {state: "ready", bytes: result.bytes, sha256: result.sha256, files: result.files, finishedAt: this.now(), temporary: undefined}); });
        return structuredClone(this.state.exports.find(item => item.requestId === value.requestId)!);
      } catch (error) {
        const current = this.state.exports.find(item => item.requestId === value.requestId);
        let published = false;
        if (current?.state === "publishing") { try { await this.checkExport(current); published = true; } catch {} }
        if (current && !this.uncertain) await this.change(next => { const saved = next.exports.find(item => item.requestId === value.requestId)!;
          saved.state = published ? "ready" : operation.controller.signal.aborted ? "interrupted" : "failed"; saved.issue = published ? undefined : message(error); if (published) saved.finishedAt = this.now(); }).catch(() => {});
        if (published && this.state.exports.find(item => item.requestId === value.requestId)?.state === "ready") return structuredClone(this.state.exports.find(item => item.requestId === value.requestId)!);
        throw error;
      } finally { if (this.active === operation) this.active = undefined; this.progress = undefined; this.notify(); }
    });
  }
  async compare(input: unknown): Promise<WindowsDeliveryComparison> {
    const value = windowsDeliveryCompareInputSchema.parse(input);
    const left = await this.detail({id: value.leftId, manifestSha256: value.leftSha256}), right = await this.detail({id: value.rightId, manifestSha256: value.rightSha256});
    if (left.entry.projectId !== right.entry.projectId || left.entry.workId !== right.entry.workId) throw Error("请选择同一目标的两个交付版本比较");
    const before = new Map(left.manifest.artifacts.map(file => [file.key, file])), after = new Map(right.manifest.artifacts.map(file => [file.key, file]));
    const rows = [...new Set([...before.keys(), ...after.keys()])].sort().map(key => { const a = before.get(key), b = after.get(key); return {key, relative: (b || a)!.relative, scope: (b || a)!.scope, before: a, after: b,
      status: !a ? "added" as const : !b ? "removed" as const : a.sha256 !== b.sha256 || a.bytes !== b.bytes ? "changed" as const : "same" as const}; });
    const counts = {added: 0, removed: 0, changed: 0, same: 0}; rows.forEach(row => { counts[row.status]++; }); return {leftId: left.entry.id, rightId: right.entry.id, rows, counts};
  }
  async diff(input: unknown): Promise<WindowsDeliveryDiff> {
    const value = windowsDeliveryCompareInputSchema.extend({artifactKey: z.string().min(1).max(4200)}).strict().parse(input);
    const comparison = await this.compare({leftId: value.leftId, leftSha256: value.leftSha256, rightId: value.rightId, rightSha256: value.rightSha256}), row = comparison.rows.find(row => row.key === value.artifactKey);
    if (!row) throw Error("比较的产物不存在");
    if ([row.before, row.after].some(file => file && file.bytes > 128 * 1024)) return {key: row.key, kind: "tooLarge", truncated: true, lines: []};
    const read = async (identity: string, file: WindowsDeliveryArtifact | undefined) => { if (!file) return ""; await verifyVaultFile(this.directory(identity), file); const bytes = await fs.readFile(path.join(this.directory(identity), file.path)); if (bytes.length !== file.bytes || sha256(bytes) !== file.sha256) throw Error("比较期间封存产物发生变化"); return strictUtf8(bytes); };
    let left: string, right: string;
    try { left = await read(value.leftId, row.before); right = await read(value.rightId, row.after); }
    catch (error) { if (error instanceof TypeError || (error as Error).message === "binary") return {key: row.key, kind: "binary", truncated: false, lines: []}; throw error; }
    const a = left.split(/\r?\n/), b = right.split(/\r?\n/), truncated = a.length > 400 || b.length > 400; a.length = Math.min(a.length, 400); b.length = Math.min(b.length, 400);
    const matrix = Array.from({length: a.length + 1}, () => new Uint16Array(b.length + 1));
    for (let x = a.length - 1; x >= 0; x--) for (let y = b.length - 1; y >= 0; y--) matrix[x][y] = a[x] === b[y] ? matrix[x + 1][y + 1] + 1 : Math.max(matrix[x + 1][y], matrix[x][y + 1]);
    const lines: WindowsDeliveryDiff["lines"] = []; let x = 0, y = 0;
    while (x < a.length || y < b.length) {
      if (x < a.length && y < b.length && a[x] === b[y]) { lines.push({kind: "same", text: a[x++]}); y++; }
      else if (y < b.length && (x === a.length || matrix[x][y + 1] >= matrix[x + 1][y])) lines.push({kind: "add", text: b[y++]});
      else lines.push({kind: "remove", text: a[x++]});
    }
    return {key: row.key, kind: "text", truncated, lines};
  }
  async rework(input: unknown): Promise<WindowsDeliveryRework> {
    const value = ref.parse(input), {entry, manifest} = await this.packageSource(value);
    return {projectId: entry.projectId, workId: entry.workId, runId: entry.runId, deliveryId: entry.id, manifestSha256: entry.manifestSha256, title: `返工：${entry.title}`.slice(0, 160),
      prompt: deliveryReworkPrompt(entry, manifest)};
  }
  /** Main-only WorkActions authority. The exact historical acceptance remains
   * evidence even when today's working files or draft have changed. */
  async resolveRework(input: unknown, sourceBinding: {workId: string; runId: string}): Promise<string> {
    const value = z.object({deliveryId: id, manifestSha256: digest}).strict().parse(input), binding = z.object({workId: id, runId: id}).strict().parse(sourceBinding);
    await this.chain; await this.load(); this.writable();
    const {entry, manifest} = await this.packageSource({id: value.deliveryId, manifestSha256: value.manifestSha256});
    if (entry.workId !== binding.workId || entry.runId !== binding.runId) throw Error("交付返工来源与所选目标或运行不一致");
    const source = await this.options.source(binding), item = windowsWorkItemSchema.parse(source.item), project = windowsProjectProfileSchema.parse(source.project), run = item.runs.find(row => row.id === binding.runId);
    if (!run || item.id !== binding.workId || item.projectId !== entry.projectId || project.id !== entry.projectId || run.frozen.project.id !== entry.projectId || run.frozen.item.projectId !== entry.projectId ||
        source.runView.itemId !== binding.workId || source.runView.runId !== binding.runId || item.archivedAt !== undefined || project.archivedAt !== undefined)
      throw Error("交付返工所需的本机原目标或原运行已无法核对");
    const frozenWork = {id: item.id, title: run.frozen.item.title, brief: run.frozen.item.brief, scope: run.frozen.item.scope, exclusions: run.frozen.item.exclusions, criteria: run.frozen.item.criteria, steps: run.frozen.item.steps};
    const acceptance = item.reviews.find(row => row.id === manifest.acceptance.id);
    if (run.fingerprint !== manifest.run.fingerprint || workbenchFingerprint(run.frozen) !== run.fingerprint || run.workItemRevision !== manifest.run.workItemRevision || run.projectRevision !== manifest.run.projectRevision || run.createdAt !== manifest.run.createdAt ||
        run.frozen.project.name !== manifest.project.name || workbenchFingerprint(frozenWork) !== workbenchFingerprint(manifest.work) || run.frozen.context.fingerprint !== manifest.context.fingerprint ||
        workbenchFingerprint(run.frozen.context.ids) !== workbenchFingerprint(manifest.context.packs.map(row => row.id)) || !acceptance || workbenchFingerprint(acceptance) !== workbenchFingerprint(manifest.acceptance) ||
        manifest.stageAcceptance.some(row => workbenchFingerprint(item.reviews.find(saved => saved.id === row.id) ?? null) !== workbenchFingerprint(row)))
      throw Error("交付返工来源的冻结内容或接受记录与封存版本不一致");
    return deliveryReworkPrompt(entry, manifest);
  }
  async cancel(identity: string) { this.available(); if (!this.active || this.active.id !== id.parse(identity)) throw Error("此交付操作已经结束"); this.active.controller.abort(); return {requested: true}; }
  async drain() { await Promise.allSettled([this.chain, this.loading]); }
  async shutdown() { this.closing = true; this.active?.controller.abort(); await this.drain(); }
}
