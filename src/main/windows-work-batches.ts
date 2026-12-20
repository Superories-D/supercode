import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicWrite } from "../core/store";
import { windowsWorkExecutionContent, type WindowsRunFrozen, type WindowsWorkbenchView } from "../shared/windows-workbench";
import { WORK_BATCH_LIMITS, workBatchSelectionSchema, workBatchApplySchema, workBatchRetrySchema, workBatchHandoffSchema, workBatchesStateSchema,
  type WorkBatchesState, type WorkBatchesView, type WorkBatchPreview, type WorkBatchEntry, type WorkBatchMember } from "../shared/windows-work-batches";
import { WindowsUncertainWrite, writeWindowsJson, writeWindowsBackup } from "./windows-durable-json";
import { workbenchFingerprint } from "./windows-workbench-store";
import type { WindowsWorkbench } from "./windows-workbench";

const digest = workbenchFingerprint;
const reusable = (frozen: WindowsRunFrozen) => digest({
  project: { id: frozen.project.id, cwd: frozen.project.cwd, instructions: frozen.project.instructions, defaults: frozen.project.defaults },
  item: windowsWorkExecutionContent(frozen.item), inputs: frozen.inputs, dependencies: frozen.dependencies, context: frozen.context,
});

/** A batch is a durable list of ordinary Workbench commands. It never owns an
 * independent scheduler and cannot expand its membership during recovery. */
export class WindowsWorkBatches {
  private state: WorkBatchesState = { version: 1, revision: 0, batches: [] };
  private loaded?: Promise<void>; private chain: Promise<unknown> = Promise.resolve(); private uncertain?: Error; private closing = false;
  private stamp?: string; private lastGood?: string; private previews = new Map<string, WorkBatchPreview>();
  constructor(private options: { root: string; workbench: WindowsWorkbench; platform?: NodeJS.Platform; now?: () => number; write?: typeof atomicWrite; changed?: () => void }) {}
  private get file() { return path.join(this.options.root, "windows-work-batches.json"); }
  private now() { return (this.options.now ?? Date.now)(); }
  private async fileStamp() { try { const stat = await fs.lstat(this.file); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > WORK_BATCH_LIMITS.bytes) throw Error("批次记录必须是容量范围内的普通文件"); return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`; } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; } }
  async load() {
    if ((this.options.platform ?? process.platform) !== "win32") throw Error("工作目标批次仅在 Windows 可用");
    this.loaded ??= (async () => {
      const stamp = await this.fileStamp(); if (!stamp) return;
      try {
        const bytes = await fs.readFile(this.file); if (await this.fileStamp() !== stamp || bytes.length > WORK_BATCH_LIMITS.bytes) throw Error("changed");
        const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes), state = workBatchesStateSchema.parse(JSON.parse(raw));
        if (new Set(state.batches.map(batch => batch.id)).size !== state.batches.length || new Set(state.batches.map(batch => batch.requestId)).size !== state.batches.length) throw Error("duplicate");
        const commands = new Set<string>();
        const requests = new Set(state.batches.map(batch => batch.requestId));
        for (const batch of state.batches) {
          if (new Set(batch.members.map(member => member.workId)).size !== batch.members.length) throw Error("duplicate member");
          const entries = batch.members.map(({ command: _command, state: _state, resultRunId: _run, jobIds: _jobs, finishedAt: _finished, issue: _issue, handoff: _handoff, ...entry }) => entry);
          if (digest({ projectId: batch.projectId, projectRevision: batch.projectRevision, projectName: batch.projectName, mode: batch.mode, entries }) !== batch.sourceFingerprint) throw Error("preview fingerprint");
          for (const member of batch.members) {
            if (batch.mode === "prepare" && member.action === "start" || batch.mode === "start" && member.action !== "start") throw Error("batch mode");
            if ((member.state === "handed-off") !== !!member.handoff) throw Error("handoff relationship");
            if (member.handoff) { if (requests.has(member.handoff.requestId)) throw Error("duplicate request"); requests.add(member.handoff.requestId); }
            if (member.frozen.item.projectId !== batch.projectId || member.frozen.project.id !== batch.projectId || digest(member.frozen) !== member.freezeFingerprint) throw Error("frozen source");
            if (["prepare", "start"].includes(member.action) !== !!member.command || member.command?.kind !== undefined && member.command.kind !== member.action) throw Error("command kind");
            if (member.command) {
              if (commands.has(member.command.input.requestId) || member.command.input.id !== member.workId || member.command.input.expectedRevision !== member.itemRevision) throw Error("command identity"); commands.add(member.command.input.requestId);
              if (member.command.kind === "prepare" && (member.command.input.expectedProjectRevision !== batch.projectRevision || member.command.input.expectedFreezeFingerprint !== member.freezeFingerprint)) throw Error("preparation source");
              if (member.command.kind === "start" && (member.command.input.runId !== member.originalRunId || member.command.input.expectedEvidenceFingerprint !== member.evidenceFingerprint || digest(member.command.input.expectedControl) !== digest(member.observed))) throw Error("start source");
            }
          }
        }
        this.state = state; this.stamp = stamp; this.lastGood = raw;
      } catch { throw Error("批次记录无法校验，原文件已保留；未重新创建或开始任何工作"); }
    })(); return this.loaded;
  }
  private queue<T>(action: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(Error("批次服务正在关闭"));
    const pending = this.chain.catch(() => {}).then(async () => { await this.load(); if (this.uncertain) throw this.uncertain; return action(); }); this.chain = pending; return pending;
  }
  private async commit(next: WorkBatchesState) {
    if (this.uncertain) throw this.uncertain;
    if (await this.fileStamp() !== this.stamp) throw Error("批次文件已被其他进程修改，请重新打开客户端后核对");
    const parsed = workBatchesStateSchema.parse(next), raw = JSON.stringify(parsed);
    if (Buffer.byteLength(raw) > WORK_BATCH_LIMITS.bytes) throw Error("批次历史达到容量上限，请先导出项目记录");
    if (this.lastGood !== undefined) await writeWindowsBackup(this.file + ".previous", this.lastGood, this.options.write);
    try { await writeWindowsJson(this.file, raw, this.lastGood, this.options.write); this.stamp = await this.fileStamp(); }
    catch (error) { if (error instanceof WindowsUncertainWrite) this.uncertain = error; throw error; }
    this.state = parsed; this.lastGood = raw; try { this.options.changed?.(); } catch {}
  }
  private expect(expected: number) { if (this.state.revision !== expected) throw Error("批次记录已变化，请刷新后继续"); }
  private async view(): Promise<WorkBatchesView> {
    const workspace = await this.options.workbench.read();
    return { ...structuredClone(this.state), issue: this.uncertain?.message, runtime: this.state.batches.flatMap(batch => batch.members.map(member => {
      const item = workspace.items.find(item => item.id === member.workId), runId = member.resultRunId ?? member.originalRunId;
      return { batchId: batch.id, workId: member.workId, runId, state: !item ? "missing" as const : runId ? workspace.runViews.find(run => run.itemId === member.workId && run.runId === runId)?.state ?? "missing" as const : "unprepared" as const };
    })) };
  }
  async read() { await this.chain.catch(() => {}); await this.load(); return this.view(); }
  async preview(value: unknown): Promise<WorkBatchPreview> {
    const input = workBatchSelectionSchema.parse(value); await this.chain.catch(() => {}); await this.load(); if (this.uncertain) throw this.uncertain;
    const workspace = await this.options.workbench.read(), project = workspace.projects.find(project => project.id === input.projectId && !project.archivedAt);
    if (!project) throw Error("批次项目不存在或已经归档");
    const entries: WorkBatchEntry[] = [];
    for (const workId of input.workIds) {
      const item = workspace.items.find(item => item.id === workId && item.projectId === project.id && !item.archivedAt); if (!item) throw Error("所选目标不属于当前项目或已归档");
      const fresh = await this.options.workbench.previewRun({ id: item.id, expectedRevision: item.revision, expectedProjectRevision: project.revision });
      const original = item.runs.at(-1), runtime = original ? workspace.runViews.find(run => run.itemId === item.id && run.runId === original.id) : undefined;
      const matches = !!original && reusable(original.frozen) === reusable(fresh.frozen), blockers: string[] = [];
      let action: WorkBatchEntry["action"];
      if (input.mode === "start") {
        action = "start";
        if (!original) blockers.push("这个目标尚未准备，请先使用只准备批次");
        else if (!matches) blockers.push("当前目标、项目权限或资料与原运行不同，请先在目标中核对");
        else if (!runtime?.allowed.start || !["ready", "paused"].includes(runtime.state)) blockers.push("原运行当前不能从批次开始，请先处理运行或恢复状态");
      } else {
        action = !original ? "prepare" : matches && runtime && ["ready", "paused"].includes(runtime.state) ? "reuse" : matches && runtime && ["accepted", "awaiting-review"].includes(runtime.state) ? "skip" : "prepare";
        if (original && (!runtime || ["active", "admitting", "attention"].includes(runtime.state) || ["ready", "paused"].includes(runtime.state) && !matches)) blockers.push("已有运行尚未结束或与当前计划不同，请先在目标中处理");
      }
      if (item.runs.some(run => run.id !== original?.id && workspace.runViews.some(view => view.runId === run.id && ["active", "admitting", "attention"].includes(view.state)))) blockers.push("该目标的历史运行仍有未解决的执行状态");
      const frozen = action === "prepare" || !original ? fresh.frozen : original.frozen;
      entries.push({ workId, itemRevision: item.revision, title: item.title, originalRunId: original?.id, originalRunFingerprint: original?.fingerprint, evidenceFingerprint: runtime?.evidenceFingerprint, observed: runtime?.jobs.map(job => ({ jobId: job.jobId, revision: job.controlRevision || 0 })), action, frozen, freezeFingerprint: digest(frozen), blockers });
    }
    const body = { projectId: project.id, projectRevision: project.revision, projectName: project.name, mode: input.mode, entries }, preview: WorkBatchPreview = { id: randomUUID(), createdAt: this.now(), expiresAt: this.now() + WORK_BATCH_LIMITS.previewMs, revision: this.state.revision, ...body, fingerprint: digest(body) };
    this.previews.set(preview.id, preview); while (this.previews.size > 3) this.previews.delete(this.previews.keys().next().value!); return structuredClone(preview);
  }
  private checkSource(workspace: WindowsWorkbenchView, member: WorkBatchEntry, projectId: string, projectRevision: number) {
    const item = workspace.items.find(item => item.id === member.workId && item.projectId === projectId && !item.archivedAt), project = workspace.projects.find(project => project.id === projectId && !project.archivedAt);
    if (!item || item.revision !== member.itemRevision || !project || project.revision !== projectRevision) throw Error("批次成员或项目版本已变化，请重新预览；未替换原成员");
    if (member.originalRunId) {
      const original = item.runs.at(-1), view = workspace.runViews.find(run => run.itemId === item.id && run.runId === member.originalRunId);
      if (original?.id !== member.originalRunId || original.fingerprint !== member.originalRunFingerprint || view?.evidenceFingerprint !== member.evidenceFingerprint || digest(view?.jobs.map(job => ({ jobId: job.jobId, revision: job.controlRevision || 0 }))) !== digest(member.observed)) throw Error("原运行在预览后已有变化，请核对目标中的实际状态");
    } else if (item.runs.length) throw Error("这个目标已在其他入口准备，请重新预览");
  }
  apply(value: unknown) {
    const input = workBatchApplySchema.parse(value);
    return this.queue(async () => {
      const recorded = this.state.batches.find(batch => batch.requestId === input.requestId);
      if (recorded) { if (recorded.commandFingerprint !== digest(input)) throw Error("批次请求编号已经用于另一份预览"); return { batchId: recorded.id, view: await this.view() }; }
      if (this.state.batches.some(batch => batch.members.some(member => member.handoff?.requestId === input.requestId))) throw Error("批次请求编号已用于成员交接");
      this.expect(input.expectedRevision); const preview = this.previews.get(input.previewId);
      if (!preview || preview.expiresAt < this.now() || preview.revision !== input.expectedRevision) throw Error("批次预览已过期，请重新检查");
      if (preview.entries.some(entry => entry.blockers.length)) throw Error("请先解决全部批次预览中的阻塞");
      const workspace = await this.options.workbench.read(); for (const member of preview.entries) this.checkSource(workspace, member, preview.projectId, preview.projectRevision);
      const members: WorkBatchMember[] = preview.entries.map(entry => ({ ...entry, state: "pending", jobIds: [],
        ...(entry.action === "prepare" ? { command: { kind: "prepare" as const, input: { requestId: randomUUID(), id: entry.workId, expectedRevision: entry.itemRevision, expectedProjectRevision: preview.projectRevision, expectedFreezeFingerprint: entry.freezeFingerprint } } } : entry.action === "start" ? { command: { kind: "start" as const, input: { requestId: randomUUID(), id: entry.workId, runId: entry.originalRunId!, expectedRevision: entry.itemRevision, expectedEvidenceFingerprint: entry.evidenceFingerprint!, expectedControl: entry.observed! } } } : {}),
      }));
      const batchId = randomUUID(), next = structuredClone(this.state);
      next.batches.push({ id: batchId, requestId: input.requestId, commandFingerprint: digest(input), sourceFingerprint: preview.fingerprint, previewId: preview.id, projectId: preview.projectId, projectRevision: preview.projectRevision, projectName: preview.projectName, mode: preview.mode, members, createdAt: this.now(), updatedAt: this.now() });
      next.revision++; await this.commit(next); this.previews.delete(preview.id); await this.finish(batchId); return { batchId, view: await this.view() };
    });
  }
  private async update(batchId: string, workId: string, patch: Partial<WorkBatchMember>) {
    const next = structuredClone(this.state), batch = next.batches.find(batch => batch.id === batchId)!;
    Object.assign(batch.members.find(member => member.workId === workId)!, patch); batch.updatedAt = this.now(); next.revision++; await this.commit(next);
  }
  private async finish(batchId: string, selected?: string[]) {
    const batch = this.state.batches.find(batch => batch.id === batchId)!;
    for (const member of batch.members) {
      if (this.closing || ["applied", "handed-off"].includes(member.state) || selected && !selected.includes(member.workId)) continue;
      try {
        let runId = member.originalRunId;
        if (member.command?.kind === "prepare") {
          const result = await this.options.workbench.prepareRun(member.command.input);
          runId = result.item.runs.find(run => run.requestId === member.command!.input.requestId)?.id;
          if (!runId) throw Error("准备结果未返回原请求身份，请核对目标");
        } else if (member.command?.kind === "start") await this.options.workbench.startRun(member.command.input);
        else this.checkSource(await this.options.workbench.read(), member, batch.projectId, batch.projectRevision);
        const result = await this.options.workbench.item(member.workId), run = result.item.runs.find(run => run.id === runId);
        await this.update(batchId, member.workId, { state: "applied", resultRunId: runId, jobIds: run?.jobs.map(job => job.jobId) ?? [], finishedAt: this.now(), issue: undefined });
      } catch (error) {
        if (this.uncertain) throw error;
        await this.update(batchId, member.workId, { state: "attention", issue: (error instanceof Error ? error.message : String(error)).slice(0, 1900) });
      }
    }
  }
  retry(value: unknown) {
    const input = workBatchRetrySchema.parse(value);
    return this.queue(async () => {
      this.expect(input.expectedRevision); const batch = this.state.batches.find(batch => batch.id === input.batchId); if (!batch) throw Error("批次不存在");
      if (input.memberIds?.some(id => !batch.members.some(member => member.workId === id))) throw Error("恢复列表包含原批次以外的目标");
      await this.finish(batch.id, input.memberIds); return { batchId: batch.id, view: await this.view() };
    });
  }
  handoff(value: unknown) {
    const input = workBatchHandoffSchema.parse(value);
    return this.queue(async () => {
      const known = this.state.batches.flatMap(batch => batch.members).find(member => member.handoff?.requestId === input.requestId);
      if (known) { if (known.handoff!.fingerprint !== digest(input)) throw Error("批次交接请求编号已用于其他内容"); return { batchId: input.batchId, view: await this.view() }; }
      if (this.state.batches.some(batch => batch.requestId === input.requestId)) throw Error("该请求编号已用于批次提交");
      this.expect(input.expectedRevision); const batch = this.state.batches.find(batch => batch.id === input.batchId), member = batch?.members.find(member => member.workId === input.workId);
      if (!member || !["pending", "attention"].includes(member.state)) throw Error("该成员当前没有需要交接的批次操作");
      await this.options.workbench.read();
      const receipt = member.command ? this.options.workbench.store.receipt(member.command.kind === "prepare" ? "run.prepare" : "run.start", member.command.input) : undefined;
      const view = await this.options.workbench.item(member.workId), runId = receipt?.resultId ?? member.originalRunId, run = view.item.runs.find(run => run.id === runId);
      if (receipt && !run) throw Error("无法确认原请求关联的运行，请先检查目标记录");
      await this.update(batch!.id, member.workId, { state: "handed-off", resultRunId: runId, jobIds: run?.jobs.map(job => job.jobId) ?? [], finishedAt: this.now(), issue: undefined, handoff: { requestId: input.requestId, fingerprint: digest(input), note: input.note, at: this.now() } });
      return { batchId: batch!.id, view: await this.view() };
    });
  }
  async shutdown() { this.closing = true; await Promise.allSettled([this.chain, this.loaded]); }
}
