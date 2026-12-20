import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { atomicWrite } from "../core/store";
import type { WindowsPlaybooks } from "./windows-playbooks";
import type { WindowsWorkbenchView, WindowsWorkItem, WindowsWorkItemView } from "../shared/windows-workbench";
import { windowsWorkExecutionContent } from "../shared/windows-workbench";
import { freshRoutineWork, nextRoutineAt, routineInputSchema, routineStateSchema,
  type RoutineState, type RoutinePreview, type RoutineRunPreview, type RoutineConfiguration, type RoutineOccurrence, type RoutineView } from "../shared/windows-routines";
import { WindowsUncertainWrite, writeWindowsJson, writeWindowsBackup } from "./windows-durable-json";

const id = z.string().uuid(), revision = z.number().int().nonnegative(), hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Workbench = {
  read: () => Promise<WindowsWorkbenchView>; item: (id: string) => Promise<WindowsWorkItemView>;
  create: (value: unknown) => Promise<WindowsWorkItem>; prepareRun: (value: unknown) => Promise<WindowsWorkItemView>;
  startRun: (value: unknown) => Promise<WindowsWorkItemView>; lookupCreation: (value: unknown) => Promise<WindowsWorkItem | undefined>;
};
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 1900);

/** Versioned local Windows routines use the same Workbench admission receipts.
 * Every occurrence owns one work item; no secondary job scheduler is created. */
export class WindowsRoutines {
  private state: RoutineState = { version: 1, revision: 0, routines: [], occurrences: [], receipts: [] };
  private loaded?: Promise<void>; private ready = false; private chain: Promise<unknown> = Promise.resolve(); private uncertain?: Error;
  private previews = new Map<string, RoutinePreview>(); private runPreviews = new Map<string, RoutineRunPreview>();
  private pauses = new Map<string, Set<string>>(); private timer?: NodeJS.Timeout; private closing = false; private polling = false;
  constructor(private options: { root: string; workbench: Workbench; playbooks: Pick<WindowsPlaybooks, "preview" | "list">;
    changed?: () => void; ready?: () => boolean; now?: () => number; write?: typeof atomicWrite }) {}
  private get file() { return path.join(this.options.root, "windows-routines.json"); }
  private now() { return (this.options.now ?? Date.now)(); }
  private notify() { try { this.options.changed?.(); } catch {} }
  private queue<T>(action: () => Promise<T>) { const pending = this.chain.catch(() => {}).then(async () => { if (this.closing) throw Error("周期工作正在关闭"); await this.load(); if (this.uncertain) throw this.uncertain; return action(); }); this.chain = pending; return pending; }
  async load() {
    this.loaded ??= (async () => {
      try {
        const stat = await fs.lstat(this.file); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32 * 1024 * 1024) throw Error("size");
        const state = routineStateSchema.parse(JSON.parse(await fs.readFile(this.file, "utf8")));
        const ids = new Set(state.routines.map(routine => routine.id));
        if (ids.size !== state.routines.length || new Set(state.occurrences.map(occurrence => occurrence.id)).size !== state.occurrences.length || new Set(state.receipts.map(receipt => receipt.requestId)).size !== state.receipts.length) throw Error("duplicate");
        for (const routine of state.routines) for (const configuration of routine.versions) {
          const { fingerprint, ...body } = configuration;
          if (hash(body) !== fingerprint || configuration.item.projectId !== configuration.project.id || configuration.input.projectId !== configuration.project.id) throw Error("fingerprint");
        }
        for (const occurrence of state.occurrences) if (!state.routines.find(routine => routine.id === occurrence.routineId)?.versions.some(version => version.version === occurrence.configurationVersion)) throw Error("reference");
        this.state = state;
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw Error("周期工作记录无法校验，原文件已保留。请检查备份后重新打开客户端。"); }
      this.ready = true;
    })(); return this.loaded;
  }
  private async commit(next: RoutineState) {
    if (this.uncertain) throw this.uncertain;
    const parsed = routineStateSchema.parse(next), raw = JSON.stringify(parsed);
    if (Buffer.byteLength(raw) > 32 * 1024 * 1024) throw Error("周期工作记录已达到保留上限。现有配置与历史仍可读取和导出，暂不能新增记录。");
    if (this.state.revision) await writeWindowsBackup(this.file + ".previous", JSON.stringify(this.state), this.options.write);
    try { await writeWindowsJson(this.file, raw, this.state.revision ? JSON.stringify(this.state) : undefined, this.options.write); }
    catch (error) { if (error instanceof WindowsUncertainWrite) this.uncertain = error; throw error; }
    this.state = parsed; this.notify();
  }
  private expect(expected: number) { if (expected !== this.state.revision) throw Error("周期工作已有更新，请刷新后重新确认。"); }
  private routine(routineId: string) { const routine = this.state.routines.find(value => value.id === routineId); if (!routine) throw Error("周期工作不存在"); return routine; }
  async read(): Promise<RoutineView> { await this.chain.catch(() => {}); await this.load(); return { ...structuredClone(this.state), now: this.now(), running: !!this.timer, ...(this.uncertain ? { issue: this.uncertain.message } : {}) }; }
  async exportHistory(value: unknown) {
    const input = z.object({ projectId: id }).strict().parse(value);
    const state = await this.read(), routines = state.routines.filter(routine => routine.versions.some(version => version.project.id === input.projectId));
    const ids = new Set(routines.map(routine => routine.id));
    const document = { format: "codex-relay-routine-history", version: 1, exportedAt: this.now(), sourceRevision: state.revision, projectId: input.projectId,
      routines, occurrences: state.occurrences.filter(occurrence => ids.has(occurrence.routineId)), issue: state.issue };
    const content = JSON.stringify(document, null, 2);
    return { fileName: `relay-routines-${input.projectId}.json`, content, sha256: createHash("sha256").update(content).digest("hex") };
  }
  private remember<T>(map: Map<string, T>, key: string, value: T) { map.set(key, value); while (map.size > 12) map.delete(map.keys().next().value!); }
  async preview(value: unknown): Promise<RoutinePreview> {
    const input = z.object({ id: id.optional(), input: routineInputSchema }).strict().parse(value);
    await this.chain.catch(() => {}); await this.load(); const previous = input.id ? this.routine(input.id) : undefined;
    const source = await this.options.playbooks.preview({ id: input.input.playbookId, version: input.input.playbookVersion, projectId: input.input.projectId, values: input.input.values });
    const catalog = await this.options.playbooks.list(), selected = catalog.items.find(item => item.id === input.input.playbookId && !item.archivedAt)?.versions.find(version => version.version === input.input.playbookVersion);
    const workspace = await this.options.workbench.read(), project = workspace.projects.find(project => project.id === input.input.projectId && !project.archivedAt);
    if (!selected || selected.fingerprint !== source.fingerprint || !project || project.revision !== source.projectRevision) throw Error("周期工作的来源或项目配置已变化，请重新预览。");
    const body = { version: (previous?.versions.at(-1)?.version ?? 0) + 1, createdAt: this.now(), input: input.input, project, item: source.item, sourceName: selected.name, sourceFingerprint: selected.fingerprint };
    const nextOccurrences: number[] = []; let after = this.now(); for (let index = 0; index < 5; index++) { after = nextRoutineAt(input.input.cadence, after); nextOccurrences.push(after); }
    const preview: RoutinePreview = { id: randomUUID(), expiresAt: this.now() + 10 * 60_000, ...(previous ? { routineId: previous.id, routineRevision: previous.revision } : {}), configuration: { ...body, fingerprint: hash(body) }, nextOccurrences };
    this.remember(this.previews, preview.id, preview); return structuredClone(preview);
  }
  save(value: unknown) {
    const input = z.object({ previewId: id, requestId: id, expectedRevision: revision }).strict().parse(value);
    return this.queue(async () => {
      const known = this.state.receipts.find(receipt => receipt.requestId === input.requestId);
      if (known) { if (known.fingerprint !== hash(input)) throw Error("周期请求编号已用于其他内容"); return structuredClone(this.routine(known.targetId)); }
      this.expect(input.expectedRevision); const preview = this.previews.get(input.previewId);
      if (!preview || preview.expiresAt < this.now()) throw Error("周期工作预览已过期，请重新核对。");
      const workspace = await this.options.workbench.read(), project = workspace.projects.find(project => project.id === preview.configuration.project.id && !project.archivedAt);
      if (!project || project.revision !== preview.configuration.project.revision) throw Error("项目配置已变化，请重新预览周期工作。");
      const next = structuredClone(this.state), previous = preview.routineId ? next.routines.find(routine => routine.id === preview.routineId) : undefined;
      if (preview.routineId && (!previous || previous.revision !== preview.routineRevision)) throw Error("周期工作已有更新，请刷新后重新确认。");
      const now = this.now(), routineId = previous?.id ?? randomUUID(), nextAt = nextRoutineAt(preview.configuration.input.cadence, now);
      if (previous) { previous.versions.push(preview.configuration); previous.revision++; previous.updatedAt = now; previous.enabled = preview.configuration.input.enabled; previous.nextAt = nextAt; delete previous.lastIssue; delete previous.archivedAt; }
      else next.routines.push({ id: routineId, revision: 1, createdAt: now, updatedAt: now, enabled: preview.configuration.input.enabled, nextAt, versions: [preview.configuration] });
      next.receipts.push({ requestId: input.requestId, fingerprint: hash(input), targetId: routineId }); next.revision++;
      await this.commit(next); this.previews.delete(input.previewId); return structuredClone(this.routine(routineId));
    });
  }
  control(value: unknown): Promise<RoutineState["routines"][number]> {
    const input = z.object({ id, requestId: id, expectedRevision: revision, enabled: z.boolean(), archived: z.boolean().default(false) }).strict().parse(value);
    if (!this.ready) return this.load().then(() => this.control(input));
    if (!this.state.receipts.some(receipt => receipt.requestId === input.requestId) && (!input.enabled || input.archived)) { const pauses = this.pauses.get(input.id) ?? new Set<string>(); pauses.add(input.requestId); this.pauses.set(input.id, pauses); }
    return this.queue(async () => {
      const known = this.state.receipts.find(receipt => receipt.requestId === input.requestId);
      if (known) { if (known.fingerprint !== hash(input)) throw Error("周期请求编号已用于其他内容"); return structuredClone(this.routine(input.id)); }
      this.expect(input.expectedRevision); const next = structuredClone(this.state), routine = next.routines.find(routine => routine.id === input.id);
      if (!routine) throw Error("周期工作不存在");
      const wasEnabled = routine.enabled; routine.enabled = input.enabled && !input.archived; routine.revision++; routine.updatedAt = this.now();
      if (input.archived) routine.archivedAt = this.now(); else delete routine.archivedAt;
      if (!wasEnabled && routine.enabled) routine.nextAt = nextRoutineAt(routine.versions.at(-1)!.input.cadence, this.now());
      next.receipts.push({ requestId: input.requestId, fingerprint: hash(input), targetId: routine.id }); next.revision++; await this.commit(next);
      return structuredClone(this.routine(routine.id));
    }).finally(() => { const pauses = this.pauses.get(input.id); pauses?.delete(input.requestId); if (!pauses?.size) this.pauses.delete(input.id); });
  }
  private async blockers(routineId: string, configuration: RoutineConfiguration) {
    const messages: string[] = [], workspace = await this.options.workbench.read(), project = workspace.projects.find(project => project.id === configuration.project.id && !project.archivedAt);
    if (this.state.occurrences.some(occurrence => occurrence.routineId === routineId && !occurrence.completedAt && !["skipped", "started"].includes(occurrence.phase)))
      messages.push("本周期还有待核对的发生记录，请先恢复或检查原目标。");
    if (!project || project.revision !== configuration.project.revision) messages.push("项目约定已变化，需要重新预览并保存周期配置。");
    const preceding = [...this.state.occurrences].reverse().find(occurrence => occurrence.routineId === routineId && occurrence.workId);
    if (preceding) {
      const item = workspace.items.find(item => item.id === preceding.workId), latest = item?.runs.at(-1), run = workspace.runViews.find(run => run.runId === latest?.id);
      if (!item) messages.push("上一次周期目标已缺失，请检查原记录。");
      else if (!run || configuration.input.overlap === "acceptance" && run.state !== "accepted" || configuration.input.overlap === "completion" && !["accepted", "awaiting-review", "cancelled"].includes(run.state)) messages.push("上一项目标尚未满足继续条件，请先处理原工作。");
      else if (latest && hash(windowsWorkExecutionContent(item)) !== hash(windowsWorkExecutionContent(latest.frozen.item))) messages.push("上一项目标已有尚未执行或接受的新修订，请先处理原工作。");
    }
    return messages;
  }
  async previewRun(value: unknown): Promise<RoutineRunPreview> {
    const input = z.object({ id }).strict().parse(value); await this.chain.catch(() => {}); await this.load();
    const routine = this.routine(input.id); if (routine.archivedAt) throw Error("请先恢复归档的周期工作");
    const configuration = routine.versions.at(-1)!, preview: RoutineRunPreview = { id: randomUUID(), expiresAt: this.now() + 10 * 60_000, routineId: routine.id, routineRevision: routine.revision, configuration, blockers: await this.blockers(routine.id, configuration) };
    this.remember(this.runPreviews, preview.id, preview); return structuredClone(preview);
  }
  run(value: unknown) {
    const input = z.object({ previewId: id, requestId: id, expectedRevision: revision, allowExecution: z.boolean() }).strict().parse(value);
    return this.queue(async () => {
      const known = this.state.receipts.find(receipt => receipt.requestId === input.requestId);
      if (known) {
        if (known.fingerprint !== hash(input)) throw Error("周期请求编号已用于其他内容");
        const occurrence = this.state.occurrences.find(occurrence => occurrence.id === known.targetId)!;
        return structuredClone(occurrence);
      }
      this.expect(input.expectedRevision); const preview = this.runPreviews.get(input.previewId);
      if (!preview || preview.expiresAt < this.now()) throw Error("本次周期运行预览已过期，请重新核对。");
      const routine = this.routine(preview.routineId);
      if (routine.revision !== preview.routineRevision || routine.archivedAt) throw Error("周期工作已有更新，请刷新后重新确认。");
      if (preview.configuration.input.mode === "execute" && !input.allowExecution) throw Error("请确认本次周期工作允许开始执行");
      const blockers = await this.blockers(routine.id, preview.configuration); if (blockers.length) throw Error(blockers.join("\n"));
      const occurrence = await this.reserve(routine.id, this.now(), "manual", false, { requestId: input.requestId, fingerprint: hash(input) });
      this.runPreviews.delete(input.previewId); await this.finish(occurrence.id, true); return structuredClone(this.state.occurrences.find(value => value.id === occurrence.id)!);
    });
  }
  private async reserve(routineId: string, scheduledAt: number, origin: "clock" | "manual", coalesced: boolean, receipt?: { requestId: string; fingerprint: string }) {
    const routine = this.routine(routineId), configuration = routine.versions.at(-1)!, workspace = await this.options.workbench.read();
    const occurrence: RoutineOccurrence = { id: randomUUID(), routineId, configurationVersion: configuration.version, scheduledAt, observedAt: this.now(), origin, coalesced, phase: "reserved",
      create: { requestId: randomUUID(), expectedRevision: workspace.revision, item: freshRoutineWork(configuration.item, randomUUID) } };
    const next = structuredClone(this.state); next.occurrences.push(occurrence); const target = next.routines.find(value => value.id === routineId)!;
    if (origin === "clock") target.nextAt = nextRoutineAt(configuration.input.cadence, this.now());
    delete target.lastIssue;
    if (receipt) next.receipts.push({ ...receipt, targetId: occurrence.id }); next.revision++; await this.commit(next); return occurrence;
  }
  private allowed(routineId: string, configurationVersion: number, manual: boolean) {
    const routine = this.routine(routineId);
    return !this.closing && !this.pauses.has(routineId) && !routine.archivedAt && routine.versions.at(-1)!.version === configurationVersion && (manual || routine.enabled);
  }
  private async updateOccurrence(occurrenceId: string, change: (occurrence: RoutineOccurrence) => void) {
    const next = structuredClone(this.state), occurrence = next.occurrences.find(value => value.id === occurrenceId); if (!occurrence) throw Error("周期发生记录不存在");
    change(occurrence); next.revision++; await this.commit(next); return occurrence;
  }
  private async finish(occurrenceId: string, manual: boolean) {
    let occurrence = this.state.occurrences.find(value => value.id === occurrenceId); if (!occurrence) throw Error("周期发生记录不存在");
    if (occurrence.completedAt || occurrence.phase === "skipped" || occurrence.phase === "started") return;
    const configuration = this.routine(occurrence.routineId).versions.find(version => version.version === occurrence!.configurationVersion)!;
    try {
      const check = async () => {
        if (!this.allowed(occurrence!.routineId, configuration.version, manual)) throw Error("周期配置已暂停或改变，本次创建保留等待核对。");
        const workspace = await this.options.workbench.read(), project = workspace.projects.find(project => project.id === configuration.project.id && !project.archivedAt);
        if (!project || project.revision !== configuration.project.revision) throw Error("项目约定已变化，需要重新预览并保存周期配置。");
      };
      await check();
      if (!occurrence.workId) {
        if (!occurrence.create) throw Error("周期创建记录缺少固定输入");
        let item: WindowsWorkItem;
        try { item = await this.options.workbench.create(occurrence.create); }
        catch (error) {
          const known = await this.options.workbench.lookupCreation(occurrence.create);
          if (known) item = known;
          else {
            const workspace = await this.options.workbench.read();
            if (workspace.revision === occurrence.create.expectedRevision) throw error;
            occurrence = await this.updateOccurrence(occurrence.id, value => { value.create!.expectedRevision = workspace.revision; });
            await check(); item = await this.options.workbench.create(occurrence.create!);
          }
        }
        occurrence = await this.updateOccurrence(occurrence.id, value => { value.workId = item.id; value.phase = "created"; delete value.issue; });
      }
      if (configuration.input.mode === "draft") { await this.updateOccurrence(occurrence.id, value => { value.phase = "created"; value.completedAt = this.now(); delete value.issue; }); return; }
      await check();
      if (!occurrence.runId) {
        if (!occurrence.prepare) {
          const work = await this.options.workbench.item(occurrence.workId!);
          if (hash(windowsWorkExecutionContent(work.item)) !== hash(windowsWorkExecutionContent(occurrence.create!.item))) throw Error("周期目标的已保存内容发生变化，请从原目标核对后继续，不会自动执行修改后的计划。");
          occurrence = await this.updateOccurrence(occurrence.id, value => { value.prepare = { requestId: randomUUID(), expectedRevision: work.item.revision, expectedProjectRevision: configuration.project.revision, id: work.item.id }; });
        }
        const prepared = await this.options.workbench.prepareRun(occurrence.prepare);
        const run = prepared.item.runs.find(run => run.requestId === occurrence!.prepare!.requestId);
        if (!run) throw Error("周期执行准备未返回关联身份，请核对原目标。");
        occurrence = await this.updateOccurrence(occurrence.id, value => { value.runId = run.id; value.phase = "prepared"; delete value.issue; });
      }
      const preparedSource = await this.options.workbench.item(occurrence.workId!);
      const frozen = preparedSource.item.runs.find(run => run.id === occurrence!.runId)?.frozen;
      if (!frozen || frozen.project.revision !== configuration.project.revision || hash(windowsWorkExecutionContent(frozen.item)) !== hash(windowsWorkExecutionContent(occurrence.create!.item))) throw Error("周期执行的固定输入与已确认配置不一致，请在原目标中检查。");
      if (configuration.input.mode === "prepare") { await this.updateOccurrence(occurrence.id, value => { value.phase = "prepared"; value.completedAt = this.now(); delete value.issue; }); return; }
      await check();
      if (!occurrence.start) {
        const work = await this.options.workbench.item(occurrence.workId!);
        occurrence = await this.updateOccurrence(occurrence.id, value => { value.start = { requestId: randomUUID(), expectedRevision: work.item.revision, id: work.item.id, runId: value.runId! }; });
      }
      await check(); await this.options.workbench.startRun(occurrence.start);
      await this.updateOccurrence(occurrence.id, value => { value.phase = "started"; value.completedAt = this.now(); delete value.issue; });
    } catch (error) {
      if (!this.uncertain) await this.updateOccurrence(occurrence.id, value => { value.phase = "attention"; value.issue = errorMessage(error); }).catch(() => {});
      throw error;
    }
  }
  retry(value: unknown) {
    const input = z.object({ id, expectedRevision: revision, allowExecution: z.boolean() }).strict().parse(value);
    return this.queue(async () => {
      this.expect(input.expectedRevision); const occurrence = this.state.occurrences.find(occurrence => occurrence.id === input.id); if (!occurrence) throw Error("周期发生记录不存在");
      const configuration = this.routine(occurrence.routineId).versions.find(version => version.version === occurrence.configurationVersion)!;
      if (configuration.input.mode === "execute" && !input.allowExecution) throw Error("请确认本次周期工作允许开始执行");
      await this.finish(occurrence.id, true); return structuredClone(this.state.occurrences.find(value => value.id === occurrence.id)!);
    });
  }
  resolve(value: unknown) {
    const input = z.object({ id, requestId: id, expectedRevision: revision, note: z.string().trim().min(1).max(2000) }).strict().parse(value);
    return this.queue(async () => {
      const known = this.state.receipts.find(receipt => receipt.requestId === input.requestId);
      if (known) { if (known.fingerprint !== hash(input)) throw Error("周期请求编号已用于其他内容"); return structuredClone(this.state.occurrences.find(value => value.id === known.targetId)!); }
      this.expect(input.expectedRevision); const occurrence = this.state.occurrences.find(value => value.id === input.id);
      if (!occurrence || occurrence.completedAt || occurrence.phase !== "attention") throw Error("这次发生当前没有待恢复的创建操作");
      // Receipt absence is checked at the authoritative goal store, never
      // inferred from a failed IPC reply. Existing work stays fully intact.
      const linked = occurrence.workId ? (await this.options.workbench.item(occurrence.workId)).item : occurrence.create ? await this.options.workbench.lookupCreation(occurrence.create) : undefined;
      if (!linked && (occurrence.prepare || occurrence.start)) throw Error("无法确认原周期目标的身份，请先核对工作记录。");
      const next = structuredClone(this.state), target = next.occurrences.find(value => value.id === input.id)!;
      if (linked) {
        target.workId = linked.id;
        target.runId = linked.runs.find(run => run.requestId === occurrence.prepare?.requestId)?.id ?? target.runId;
        target.phase = "handed-off";
      } else target.phase = "skipped";
      target.handoffNote = input.note; target.completedAt = this.now(); delete target.issue;
      next.receipts.push({ requestId: input.requestId, fingerprint: hash(input), targetId: target.id }); next.revision++; await this.commit(next);
      return structuredClone(target);
    });
  }
  async tick() {
    if (this.polling || this.closing || this.options.ready && !this.options.ready()) return;
    this.polling = true;
    try { await this.queue(async () => {
      for (const original of this.state.routines.filter(routine => routine.enabled && !routine.archivedAt)) {
        if (this.closing) break;
        const routine = this.routine(original.id), configuration = routine.versions.at(-1)!;
        const pending = this.state.occurrences.find(occurrence => occurrence.routineId === routine.id && !occurrence.completedAt && !["attention", "skipped", "started"].includes(occurrence.phase));
        if (pending) { await this.finish(pending.id, false).catch(() => {}); continue; }
        if (routine.nextAt > this.now() || this.pauses.has(routine.id)) continue;
        let issues = await this.blockers(routine.id, configuration);
        if (issues.length) {
          const message = issues.join("\n"); if (routine.lastIssue !== message) { const next = structuredClone(this.state); next.routines.find(value => value.id === routine.id)!.lastIssue = message; next.revision++; await this.commit(next); }
          continue;
        }
        const late = this.now() - routine.nextAt > configuration.input.maxLateMinutes * 60_000;
        if (late && configuration.input.latePolicy === "skip") {
          const next = structuredClone(this.state), target = next.routines.find(value => value.id === routine.id)!;
          next.occurrences.push({ id: randomUUID(), routineId: routine.id, configurationVersion: configuration.version, scheduledAt: routine.nextAt, observedAt: this.now(), origin: "clock", coalesced: true, phase: "skipped", completedAt: this.now(), issue: "客户端离线或暂停超过允许延迟，本次发生已跳过。" });
          target.nextAt = nextRoutineAt(configuration.input.cadence, this.now()); delete target.lastIssue; next.revision++; await this.commit(next); continue;
        }
        const occurrence = await this.reserve(routine.id, routine.nextAt, "clock", late); await this.finish(occurrence.id, false).catch(() => {});
      }
    }); } finally { this.polling = false; }
  }
  start() { if (this.timer || this.closing) return; this.timer = setInterval(() => { void this.tick().catch(() => {}); }, 15000); this.timer.unref(); void this.tick().catch(() => {}); }
  async shutdown() { this.closing = true; if (this.timer) clearInterval(this.timer); this.timer = undefined; await this.chain.catch(() => {}); }
}
