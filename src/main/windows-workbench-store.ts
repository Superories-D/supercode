import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { TextDecoder } from "node:util";
import { atomicWrite } from "../core/store";
import { migrationReserveSchema, migrationPublishSchema } from "../shared/windows-migration-transaction";
import type { DeliveryReport } from "../shared/delivery";
import type { Project } from "../core/desktop";
import {
  WORKBENCH_LIMITS, windowsWorkbenchStateSchema, windowsWorkItemContentSchema,
  windowsProjectContentSchema, windowsProjectCreateSchema, windowsProjectPatchSchema,
  windowsProjectRelocateSchema, windowsWorkItemCreateSchema, windowsWorkItemPatchSchema,
  windowsWorkItemArchiveSchema, windowsPrepareRunSchema, windowsRunCommandSchema,
  windowsGateApproveSchema, windowsReviewSubmitSchema, windowsDecisionAddSchema,
  windowsPlanDependencies, windowsRunFrozenSchema,
  type WindowsWorkbenchState, type WindowsWorkItem, type WindowsWorkRun,
  type WindowsRunFrozen, type WindowsProjectProfile, type WindowsCommandReceipt,
  type WindowsWorkItemVersion,
  type WindowsObservedControl,
} from "../shared/windows-workbench";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, entry]) => [key, canonical(entry)]));
  return value;
}
export function workbenchFingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
function content(item: WindowsWorkItem) {
  const { projectId, title, brief, scope, exclusions, criteria, steps, contextPackIds, priority, dueAt } = item;
  return windowsWorkItemContentSchema.parse({ projectId, title, brief, scope, exclusions, criteria, steps, contextPackIds, priority, dueAt });
}
const blank = (): WindowsWorkbenchState => ({ schemaVersion: 1, revision: 0, projects: [], items: [], versions: [], receipts: [], migratedLegacy: false, updatedAt: 0 });
type DiskRead = { kind: "missing"; stamp?: undefined; text?: undefined } | { kind: "invalid"; stamp: string; text?: string } | { kind: "valid"; stamp: string; text: string; state: WindowsWorkbenchState };
const sameIds = (values: string[]) => new Set(values).size === values.length;

/** Validate relations as well as field shapes. Invalid generations are never repaired by dropping records. */
export function validateWorkbenchState(input: unknown): WindowsWorkbenchState {
  const state = windowsWorkbenchStateSchema.parse(input);
  if (!sameIds(state.projects.map(project => project.id)) || !sameIds(state.items.map(item => item.id)) || !sameIds(state.receipts.map(receipt => receipt.requestId)) || !sameIds(state.versions.map(version => version.id))) throw Error("工作域中存在重复身份");
  const projects = new Map(state.projects.map(project => [project.id, project]));
  const pending = state.projects.filter(project => project.migration?.phase === "reserved");
  if (state.items.length + pending.reduce((sum, project) => sum + project.migration!.itemCount, 0) > WORKBENCH_LIMITS.items || state.versions.length + pending.reduce((sum, project) => sum + project.migration!.versionCount, 0) > WORKBENCH_LIMITS.versions || pending.some(project => project.archivedAt === undefined || state.items.some(item => item.projectId === project.id))) throw Error("项目迁移占位或预留容量无效");
  const allRuns: string[] = [], allJobs: string[] = [];
  for (const item of state.items) {
    if (!projects.has(item.projectId)) throw Error("目标引用的项目不存在");
    for (const run of item.runs) {
      allRuns.push(run.id);
      if (run.frozen.project.id !== item.projectId || run.frozen.item.projectId !== item.projectId || run.projectRevision !== run.frozen.project.revision || run.workItemRevision > item.revision) throw Error("运行与冻结版本不一致");
      if (workbenchFingerprint(run.frozen) !== run.fingerprint || workbenchFingerprint(run.frozen.context.prompt) !== run.frozen.context.fingerprint) throw Error("冻结运行校验失败");
      if (workbenchFingerprint(windowsPlanDependencies(run.frozen.item.steps)) !== workbenchFingerprint(run.frozen.dependencies) || run.frozen.inputs.length !== run.frozen.item.steps.length) throw Error("冻结依赖图不完整");
      if (run.frozen.inputs.some((input, index) => input.cwd !== run.frozen.project.cwd || input.sandbox !== run.frozen.item.steps[index].access || (run.frozen.project.defaults.sandbox === "readOnly" && input.sandbox !== "readOnly"))) throw Error("冻结运行越过项目权限");
      if (!sameIds(run.jobs.map(job => job.stepId)) || !sameIds(run.jobs.map(job => job.jobId)) || run.jobs.some(job => !run.frozen.item.steps.some(step => step.id === job.stepId)) || (run.jobs.length !== 0 && run.jobs.length !== run.frozen.inputs.length) || (run.state !== "admitting" && run.jobs.length !== run.frozen.inputs.length)) throw Error("运行任务关联不完整");
      if (!sameIds(run.gateApprovals.map(approval => approval.requestId)) || run.gateApprovals.some(approval => !run.frozen.item.steps.some(step => step.id === approval.stepId && step.gate === "approval-before-start"))) throw Error("运行门禁记录无效");
      if (run.control && (!sameIds(run.control.observed.map(entry => entry.jobId)) || run.control.observed.length !== run.jobs.length || run.control.observed.some(entry => !run.jobs.some(job => job.jobId === entry.jobId)))) throw Error("运行控制观察不完整");
      allJobs.push(...run.jobs.map(job => job.jobId));
    }
    if (item.reviews.some(review => !item.runs.some(run => run.id === review.runId && (!review.stepId || run.frozen.item.steps.some(step => step.id === review.stepId)))) || item.decisions.some(decision => decision.runId && !item.runs.some(run => run.id === decision.runId))) throw Error("目标记录引用了未知运行");
  }
  if (!sameIds(allRuns) || !sameIds(allJobs)) throw Error("运行或任务被重复关联");
  for (const version of state.versions) {
    const item = state.items.find(item => item.id === version.itemId);
    if (!item || item.projectId !== version.content.projectId || version.revision > item.revision) throw Error("目标版本关联无效");
  }
  for (const receipt of state.receipts) {
    const item = state.items.find(item => item.id === receipt.targetId);
    if (!item && !projects.has(receipt.targetId)) throw Error("命令回执关联无效");
    if (receipt.resultId && !item?.runs.some(run => run.id === receipt.resultId)) throw Error("运行回执关联无效");
  }
  return state;
}

/** One durable authority for Windows project goals; it never restores scheduler/account state. */
export class WindowsWorkbenchStore {
  readonly file: string;
  readonly previous: string;
  private state = blank();
  private ready = false;
  private loading?: Promise<void>;
  private writes: Promise<unknown> = Promise.resolve();
  private lastGood?: string;
  private observedStamp?: string;
  private warning?: string;
  private closing = false;

  constructor(readonly root: string, private options: {
    platform?: NodeJS.Platform;
    write?: typeof atomicWrite;
    now?: () => number;
    legacyProjects?: () => Project[];
    changed?: () => void;
  } = {}) {
    this.file = path.join(root, "windows-workbench", "state.json");
    this.previous = path.join(root, "windows-workbench", "state.previous.json");
  }
  private now() { return this.options.now?.() ?? Date.now(); }
  private assertPlatform() { if ((this.options.platform ?? process.platform) !== "win32") throw Error("目标工作域仅在 Windows 可用"); }
  read(): WindowsWorkbenchState { this.assertPlatform(); if (!this.ready) throw Error("目标工作域尚未安全载入"); return structuredClone(this.state); }
  issue() { return this.warning; }
  private serial<T>(work: () => Promise<T>) {
    const pending = this.writes.catch(() => {}).then(async () => {
      if (this.closing) throw Error("目标工作域正在关闭");
      await this.load(); return work();
    });
    this.writes = pending; return pending;
  }
  private async stamp(file: string): Promise<string | undefined> {
    try {
      const value = await fs.lstat(file);
      if (!value.isFile() || value.isSymbolicLink()) throw Error("工作域文件必须是普通文件");
      return `${value.dev}:${value.ino}:${value.size}:${value.mtimeMs}:${value.ctimeMs}`;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
  }
  private async readFile(file: string): Promise<DiskRead> {
    const before = await this.stamp(file);
    if (before === undefined) return { kind: "missing" };
    const size = (await fs.stat(file)).size;
    if (size > WORKBENCH_LIMITS.bytes) return { kind: "invalid", stamp: before };
    const bytes = await fs.readFile(file);
    if (bytes.length > WORKBENCH_LIMITS.bytes || before !== await this.stamp(file)) throw Error("工作域文件读取期间发生变化");
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { return { kind: "invalid", stamp: before }; }
    try { return { kind: "valid", stamp: before, text, state: validateWorkbenchState(JSON.parse(text)) }; }
    catch { return { kind: "invalid", stamp: before, text }; }
  }
  async load(): Promise<void> {
    this.assertPlatform();
    if (this.ready) return;
    if (this.loading) return this.loading;
    const pending = this.loadOnce(); this.loading = pending;
    try { await pending; } finally { if (this.loading === pending) this.loading = undefined; }
  }
  private async loadOnce() {
    const primary = await this.readFile(this.file);
    const backup = primary.kind === "valid" ? undefined : await this.readFile(this.previous);
    if (primary.kind === "valid") { this.state = primary.state; this.lastGood = primary.text; this.observedStamp = primary.stamp; }
    else if (backup?.kind === "valid") {
      if (primary.kind === "invalid") await fs.copyFile(this.file, `${this.file}.invalid-${randomUUID()}.json`, constants.COPYFILE_EXCL);
      this.state = backup.state; this.lastGood = backup.text; this.observedStamp = primary.stamp;
      this.warning = "目标工作域已从上一完整版本恢复，损坏原文件已保留；请核对最近的目标修改";
    } else if (primary.kind === "missing" && backup?.kind === "missing") {
      this.state = blank(); this.lastGood = undefined; this.observedStamp = undefined;
    } else throw Error("目标工作域及备份无法校验，原文件已保留；未创建空数据覆盖现有目标");
    // A one-time migration copies project identities only. No tasks, schedules,
    // localStorage annotations, credentials or runtime state are imported.
    if (!this.state.migratedLegacy) {
      const next = structuredClone(this.state);
      for (const legacy of this.options.legacyProjects?.() || []) {
        if (next.projects.some(project => project.desktopProjectId === legacy.id || project.cwd.toLowerCase() === legacy.cwd.toLowerCase())) continue;
        const base = windowsProjectContentSchema.parse({ name: legacy.name, cwd: legacy.cwd });
        next.projects.push({ ...base, id: legacy.id, desktopProjectId: legacy.id, revision: 1, createdAt: this.now(), updatedAt: this.now() });
      }
      next.migratedLegacy = true; next.updatedAt = this.now();
      if (next.projects.length) next.revision++;
      await this.commit(next);
    }
    this.ready = true;
  }
  private async commit(candidate: WindowsWorkbenchState) {
    const next = validateWorkbenchState(candidate), text = JSON.stringify(next);
    if (Buffer.byteLength(text) > WORKBENCH_LIMITS.bytes) throw Error("目标工作域达到存储上限，请先导出项目档案");
    if (await this.stamp(this.file) !== this.observedStamp) throw Error("目标工作域已由其他进程修改，请重新启动后核对数据");
    const write = this.options.write ?? atomicWrite;
    if (this.lastGood !== undefined) await write(this.previous, this.lastGood);
    try { await write(this.file, text); }
    catch (error) {
      // An acknowledged failure can occur after rename. Read back the exact
      // intended generation before deciding whether a retry may create work.
      let disk: DiskRead;
      try { disk = await this.readFile(this.file); }
      catch { this.ready = false; throw error; }
      if (disk.kind !== "valid" || disk.text !== text) {
        if (disk.stamp !== this.observedStamp) this.ready = false;
        throw error;
      }
    }
    try { this.observedStamp = await this.stamp(this.file); }
    catch (error) { this.ready = false; throw error; }
    this.lastGood = text; this.state = next;
    try { this.options.changed?.(); } catch { /* renderer/tray failures cannot undo a durable transaction */ }
  }
  receipt(command: string, input: { requestId: string }): WindowsCommandReceipt | undefined {
    const found = this.state.receipts.find(receipt => receipt.requestId === input.requestId);
    if (!found) return undefined;
    if (found.command !== command || found.fingerprint !== workbenchFingerprint(input)) throw Error("该请求身份已用于其他修改，请保留原提交或创建新请求");
    return structuredClone(found);
  }
  private projectIn(state: WindowsWorkbenchState, id: string) { const project = state.projects.find(project => project.id === id); if (!project) throw Error("项目配置不存在"); return project; }
  private itemIn(state: WindowsWorkbenchState, id: string) { const item = state.items.find(item => item.id === id); if (!item) throw Error("目标不存在"); return item; }
  private runIn(item: WindowsWorkItem, id: string) { const run = item.runs.find(run => run.id === id); if (!run) throw Error("目标运行不存在"); return run; }
  private version(state: WindowsWorkbenchState, item: WindowsWorkItem, command: string) {
    state.versions.push({ id: randomUUID(), itemId: item.id, revision: item.revision, at: this.now(), command, content: content(item), ...(item.archivedAt === undefined ? {} : { archivedAt: item.archivedAt }) });
  }
  private async change(command: string, input: { requestId: string }, change: (next: WindowsWorkbenchState) => Promise<{ targetId: string; resultId?: string; revision: number }> | { targetId: string; resultId?: string; revision: number }) {
    return this.serial(async () => {
      const replay = this.receipt(command, input); if (replay) return replay;
      const next = structuredClone(this.state), result = await change(next);
      const receipt: WindowsCommandReceipt = { requestId: input.requestId, command, fingerprint: workbenchFingerprint(input), targetId: result.targetId, resultId: result.resultId, resultRevision: result.revision, createdAt: this.now() };
      next.receipts.push(receipt); next.revision++; next.updatedAt = this.now();
      await this.commit(next); return structuredClone(receipt);
    });
  }
  private expect(actual: number, expected: number) { if (actual !== expected) throw Error("目标或项目版本已变化，请载入最新版本后合并修改"); }
  private editable(state: WindowsWorkbenchState, item: WindowsWorkItem) { if (item.archivedAt !== undefined || this.projectIn(state, item.projectId).archivedAt !== undefined) throw Error("请先恢复已归档的项目或目标"); }

  async projectCreate(value: unknown, resolve: (cwd: string) => Promise<string>) {
    const input = windowsProjectCreateSchema.parse(value);
    const receipt = await this.change("project.create", input, async next => {
      this.expect(next.revision, input.expectedRevision);
      const cwd = await resolve(input.project.cwd);
      if (next.projects.some(project => project.cwd.toLowerCase() === cwd.toLowerCase())) throw Error("该目录已有项目配置，请使用现有项目");
      const project: WindowsProjectProfile = { ...input.project, cwd, id: randomUUID(), revision: 1, createdAt: this.now(), updatedAt: this.now() };
      next.projects.push(project); return { targetId: project.id, revision: project.revision };
    });
    return structuredClone(this.projectIn(this.state, receipt.targetId));
  }
  async projectPatch(value: unknown) {
    const input = windowsProjectPatchSchema.parse(value);
    const receipt = await this.change("project.patch", input, next => {
      const project = this.projectIn(next, input.id); if (project.migration?.phase === "reserved") throw Error("项目迁移尚未发布，请先完成原恢复"); this.expect(project.revision, input.expectedRevision);
      const { defaults, ...patch } = input.patch;
      Object.assign(project, patch);
      if (defaults) project.defaults = { ...project.defaults, ...defaults };
      if (input.archived === true) project.archivedAt = this.now();
      else if (input.archived === false) delete project.archivedAt;
      project.revision++; project.updatedAt = this.now(); return { targetId: project.id, revision: project.revision };
    });
    return structuredClone(this.projectIn(this.state, receipt.targetId));
  }
  async projectRelocate(value: unknown, resolve: (cwd: string) => Promise<string>) {
    const input = windowsProjectRelocateSchema.parse(value);
    const receipt = await this.change("project.relocate", input, async next => {
      const project = this.projectIn(next, input.id); if (project.migration?.phase === "reserved") throw Error("项目迁移尚未发布，请先完成原恢复"); this.expect(project.revision, input.expectedRevision);
      const cwd = await resolve(input.cwd);
      if (next.projects.some(other => other.id !== project.id && other.cwd.toLowerCase() === cwd.toLowerCase())) throw Error("新目录已属于其他项目");
      project.cwd = cwd; project.revision++; project.updatedAt = this.now(); return { targetId: project.id, revision: project.revision };
    });
    return structuredClone(this.projectIn(this.state, receipt.targetId));
  }
  async create(value: unknown) {
    const input = windowsWorkItemCreateSchema.parse(value);
    const receipt = await this.change("item.create", input, next => {
      this.expect(next.revision, input.expectedRevision);
      if (this.projectIn(next, input.item.projectId).archivedAt !== undefined) throw Error("项目已归档");
      const item: WindowsWorkItem = { ...input.item, id: randomUUID(), revision: 1, runs: [], reviews: [], decisions: [], createdAt: this.now(), updatedAt: this.now() };
      next.items.push(item); this.version(next, item, "create"); return { targetId: item.id, revision: item.revision };
    });
    return structuredClone(this.itemIn(this.state, receipt.targetId));
  }
  async patch(value: unknown) {
    const input = windowsWorkItemPatchSchema.parse(value);
    const receipt = await this.change("item.patch", input, next => {
      const item = this.itemIn(next, input.id); this.expect(item.revision, input.expectedRevision); this.editable(next, item);
      const { dueAt, ...patch } = input.patch; Object.assign(item, patch);
      if (dueAt === null) delete item.dueAt; else if (dueAt !== undefined) item.dueAt = dueAt;
      Object.assign(item, windowsWorkItemContentSchema.parse(content(item)));
      item.revision++; item.updatedAt = this.now(); this.version(next, item, "edit"); return { targetId: item.id, revision: item.revision };
    });
    return structuredClone(this.itemIn(this.state, receipt.targetId));
  }
  async archive(value: unknown) {
    const input = windowsWorkItemArchiveSchema.parse(value);
    const receipt = await this.change("item.archive", input, next => {
      const item = this.itemIn(next, input.id); this.expect(item.revision, input.expectedRevision);
      if (input.archived) item.archivedAt = this.now(); else delete item.archivedAt;
      item.revision++; item.updatedAt = this.now(); this.version(next, item, input.archived ? "archive" : "restore"); return { targetId: item.id, revision: item.revision };
    });
    return structuredClone(this.itemIn(this.state, receipt.targetId));
  }
  async prepareRun(value: unknown, freeze: (item: WindowsWorkItem, project: WindowsProjectProfile) => Promise<WindowsRunFrozen>) {
    const input = windowsPrepareRunSchema.parse(value);
    const receipt = await this.change("run.prepare", input, async next => {
      const item = this.itemIn(next, input.id); this.expect(item.revision, input.expectedRevision); this.editable(next, item);
      const project = this.projectIn(next, item.projectId);
      if (input.expectedProjectRevision !== undefined && project.revision !== input.expectedProjectRevision) throw Error("项目约定已变化，请重新预览并确认执行权限");
      const frozen = windowsRunFrozenSchema.parse(await freeze(structuredClone(item), structuredClone(project)));
      if (input.expectedFreezeFingerprint !== undefined && workbenchFingerprint(frozen) !== input.expectedFreezeFingerprint) throw Error("预览的执行输入已变化，请重新核对计划与资料");
      const run: WindowsWorkRun = { id: randomUUID(), requestId: input.requestId, fingerprint: workbenchFingerprint(frozen), workItemRevision: item.revision, projectRevision: project.revision, createdAt: this.now(), state: "admitting", frozen, jobs: [], gateApprovals: [] };
      item.runs.push(run); item.revision++; item.updatedAt = this.now();
      return { targetId: item.id, resultId: run.id, revision: item.revision };
    });
    return structuredClone(this.runIn(this.itemIn(this.state, receipt.targetId), receipt.resultId!));
  }
  async bindRunJobs(id: string, runId: string, jobs: WindowsWorkRun["jobs"]) {
    return this.serial(async () => {
      const next = structuredClone(this.state), item = this.itemIn(next, id), run = this.runIn(item, runId);
      if (run.jobs.length) {
        if (workbenchFingerprint(run.jobs) !== workbenchFingerprint(jobs)) throw Error("该运行已经关联其他任务");
        return structuredClone(run);
      }
      run.jobs = structuredClone(jobs); run.state = "ready"; delete run.admissionIssue;
      item.revision++; item.updatedAt = this.now(); next.revision++; next.updatedAt = this.now(); await this.commit(next); return structuredClone(run);
    });
  }
  async recordAdmissionIssue(id: string, runId: string) {
    return this.serial(async () => {
      const next = structuredClone(this.state), item = this.itemIn(next, id), run = this.runIn(item, runId);
      if (run.jobs.length || run.admissionIssue) return;
      run.admissionIssue = "计划任务尚未完成可靠关联；请重试恢复同一提交";
      item.revision++; item.updatedAt = this.now(); next.revision++; next.updatedAt = this.now(); await this.commit(next);
    });
  }
  async runCommand(value: unknown, action: "start" | "pause" | "retryAdmission", observed?: WindowsObservedControl) {
    const input = windowsRunCommandSchema.parse(value);
    const receipt = await this.change(`run.${action}`, input, next => {
      const item = this.itemIn(next, input.id); this.expect(item.revision, input.expectedRevision);
      if (action !== "pause") this.editable(next, item);
      const run = this.runIn(item, input.runId);
      if (action !== "retryAdmission") {
        if (!observed) throw Error("运行控制缺少任务观察版本");
        run.control = { requestId: input.requestId, action, at: this.now(), observed: structuredClone(observed) };
      }
      if (action === "start") { run.startRequestId = input.requestId; run.startedAt ??= this.now(); delete run.pausedAt; }
      if (action === "pause") run.pausedAt = this.now();
      item.revision++; item.updatedAt = this.now(); return { targetId: item.id, resultId: run.id, revision: item.revision };
    });
    return structuredClone(this.runIn(this.itemIn(this.state, receipt.targetId), receipt.resultId!));
  }
  async approveGate(value: unknown, controlRevision = 0) {
    const input = windowsGateApproveSchema.parse(value);
    const receipt = await this.change("gate.approve", input, next => {
      const item = this.itemIn(next, input.id); this.expect(item.revision, input.expectedRevision); this.editable(next, item);
      const run = this.runIn(item, input.runId), step = run.frozen.item.steps.find(step => step.id === input.stepId);
      if (!step || step.gate !== "approval-before-start") throw Error("该阶段不需要人工放行");
      run.gateApprovals.push({ stepId: step.id, requestId: input.requestId, note: input.note, at: this.now(), controlRevision });
      item.revision++; item.updatedAt = this.now(); return { targetId: item.id, resultId: run.id, revision: item.revision };
    });
    return structuredClone(this.runIn(this.itemIn(this.state, receipt.targetId), receipt.resultId!));
  }
  async review(value: unknown, deliveryEvidence?: DeliveryReport) {
    const input = windowsReviewSubmitSchema.parse(value);
    const receipt = await this.change("review.submit", input, next => {
      const item = this.itemIn(next, input.id); this.expect(item.revision, input.expectedRevision); this.editable(next, item);
      const run = this.runIn(item, input.runId);
      item.reviews.push({ id: randomUUID(), runId: run.id, stepId: input.stepId, outcome: input.outcome, note: input.note, criteria: input.criteria, evidenceFingerprint: input.evidenceFingerprint, verificationEvidence: input.verificationEvidence, deliveryEvidence, createdAt: this.now() });
      if (!input.stepId) { if (input.outcome === "accept") run.acceptedAt = this.now(); else delete run.acceptedAt; }
      item.revision++; item.updatedAt = this.now(); return { targetId: item.id, resultId: run.id, revision: item.revision };
    });
    return structuredClone(this.itemIn(this.state, receipt.targetId));
  }
  async decision(value: unknown) {
    const input = windowsDecisionAddSchema.parse(value);
    const receipt = await this.change("decision.add", input, next => {
      const item = this.itemIn(next, input.id); this.expect(item.revision, input.expectedRevision); this.editable(next, item);
      if (input.runId) this.runIn(item, input.runId);
      item.decisions.push({ id: randomUUID(), runId: input.runId, title: input.title, detail: input.detail, createdAt: this.now() });
      item.revision++; item.updatedAt = this.now(); return { targetId: item.id, revision: item.revision };
    });
    return structuredClone(this.itemIn(this.state, receipt.targetId));
  }
  /** Main-only fixed-identity migration admission. The placeholder reserves capacity,
   * remains archived and cannot be edited/unarchived through normal project commands. */
  async reserveMigration(value: unknown) {
    const input = migrationReserveSchema.parse(value);
    if (workbenchFingerprint(input.plan) !== input.fingerprint || input.plan.project.migration || input.plan.project.archivedAt !== undefined) throw Error("迁移计划指纹或项目占位无效");
    const receipt = await this.change("migration.reserve", input, next => {
      this.expect(next.revision, input.expectedRevision);
      if (next.projects.some(project => project.id === input.plan.project.id || project.cwd.toLowerCase() === input.plan.project.cwd.toLowerCase())) throw Error("迁移目标项目身份或目录已被占用");
      if (next.items.some(item => input.plan.items.some(incoming => incoming.id === item.id)) || next.versions.some(version => input.plan.versions.some(incoming => incoming.id === version.id))) throw Error("迁移目标记录身份已被占用");
      const project: WindowsProjectProfile = { ...structuredClone(input.plan.project), archivedAt: this.now(), migration: {requestId:input.plan.requestId,fingerprint:input.fingerprint,phase:"reserved",itemCount:input.plan.items.length,versionCount:input.plan.versions.length} };
      next.projects.push(project); return {targetId:project.id,revision:project.revision};
    });
    return structuredClone(this.projectIn(this.state,receipt.targetId));
  }
  /** Publish exactly the records held by the original reservation after Context commits. */
  async publishMigration(value: unknown, verifyContext: () => Promise<void>) {
    const input = migrationPublishSchema.parse(value);
    if (workbenchFingerprint(input.plan) !== input.fingerprint) throw Error("迁移计划指纹无效");
    const receipt = await this.change("migration.publish", input, async next => {
      if (!verifyContext) throw Error("迁移发布缺少上下文持久回执核对"); await verifyContext();
      const project = this.projectIn(next,input.plan.project.id), reservation=project.migration;
      if (!reservation || reservation.phase !== "reserved" || reservation.requestId !== input.plan.requestId || reservation.fingerprint !== input.fingerprint || reservation.itemCount !== input.plan.items.length || reservation.versionCount !== input.plan.versions.length || workbenchFingerprint({...project,archivedAt:undefined,migration:undefined}) !== workbenchFingerprint(input.plan.project)) throw Error("迁移项目占位与原计划不一致");
      if (next.items.some(item => input.plan.items.some(incoming => incoming.id === item.id)) || next.versions.some(version => input.plan.versions.some(incoming => incoming.id === version.id))) throw Error("迁移目标记录身份已被占用");
      Object.assign(project,structuredClone(input.plan.project),{revision:project.revision+1,updatedAt:this.now(),migration:{...reservation,phase:"published"}}); delete project.archivedAt;
      next.items.push(...structuredClone(input.plan.items)); next.versions.push(...structuredClone(input.plan.versions));
      return {targetId:project.id,revision:project.revision};
    });
    return structuredClone(this.projectIn(this.state,receipt.targetId));
  }
  history(id: string): WindowsWorkItemVersion[] { this.itemIn(this.state, id); return structuredClone(this.state.versions.filter(version => version.itemId === id)); }
  async drain() { await Promise.allSettled([this.writes, this.loading]); }
  async shutdown() { this.closing = true; await this.drain(); }
}
