import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { atomicWrite } from "../core/store";
import { WindowsUncertainWrite, writeWindowsJson, writeWindowsBackup } from "./windows-durable-json";
import { windowsWorkItemContentSchema, type WindowsWorkbenchView, type WindowsWorkItemView, type WindowsWorkItem } from "../shared/windows-workbench";
import { playbookStateSchema, playbookVersionSchema, playbookDefinitionSchema, playbookParameterSchema, playbookCapsuleSchema, playbookSaveInputSchema,
  validatePlaybookParameters, materializePlaybook, type PlaybookState, type PlaybookPreview, type PlaybookVersion, type PlaybookIntent } from "../shared/windows-playbooks";

const id = z.string().uuid(), revision = z.number().int().nonnegative();
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const MAX_BYTES = 12 * 1024 * 1024;
type Workbench = { read: () => Promise<WindowsWorkbenchView>; item: (id: string) => Promise<WindowsWorkItemView>; create: (value: unknown) => Promise<WindowsWorkItem>;
  lookupCreation?: (value: unknown) => Promise<WindowsWorkItem | undefined> };
export class WindowsPlaybooks {
  private state: PlaybookState = { version: 1, revision: 0, items: [], receipts: [], intents: [] };
  private loaded?: Promise<void>; private chain: Promise<unknown> = Promise.resolve();
  private uncertain?: Error;
  private previews = new Map<string, PlaybookPreview>(); private imports = new Map<string, { value: z.infer<typeof playbookCapsuleSchema>; expiresAt: number }>();
  constructor(private options: { root: string; workbench: Workbench; write?: typeof atomicWrite; now?: () => number }) {}
  private get file() { return path.join(this.options.root, "windows-playbooks.json"); }
  private now() { return (this.options.now ?? Date.now)(); }
  async load() {
    this.loaded ??= (async () => {
      try {
        const info = await fs.stat(this.file); if (!info.isFile() || info.size > MAX_BYTES) throw Error("size");
        this.state = playbookStateSchema.parse(JSON.parse(await fs.readFile(this.file, "utf8")));
        for (const item of this.state.items) for (const version of item.versions) validatePlaybookParameters(version.definition, version.parameters);
      } catch (error: any) { if (error.code !== "ENOENT") throw Error("工作规程记录无法读取，原文件已保留。"); }
    })(); return this.loaded;
  }
  private queue<T>(fn: () => Promise<T>) { const result = this.chain.catch(() => {}).then(fn); this.chain = result; return result; }
  private async commit(next: PlaybookState) {
    if (this.uncertain) throw this.uncertain;
    const parsed = playbookStateSchema.parse(next), raw = JSON.stringify(parsed);
    if (Buffer.byteLength(raw) > MAX_BYTES) throw Error("工作规程存储已达到容量上限");
    if (this.state.revision) await writeWindowsBackup(this.file + ".previous", JSON.stringify(this.state), this.options.write);
    try { await writeWindowsJson(this.file, raw, this.state.revision ? JSON.stringify(this.state) : undefined, this.options.write); }
    catch (error) { if (error instanceof WindowsUncertainWrite) this.uncertain = error; throw error; }
    this.state = parsed;
  }
  private expect(value: number) { if (this.uncertain) throw this.uncertain; if (value !== this.state.revision) throw Error("工作规程已更新，请刷新后重试。"); }
  async list() { await this.chain.catch(() => {}); await this.load(); return structuredClone(this.state); }
  save(value: unknown) {
    const input = playbookSaveInputSchema.parse(value);
    return this.queue(async () => {
      await this.load(); const fingerprint = hash(input), receipt = this.state.receipts.find(r => r.requestId === input.requestId);
      if (receipt) { if (receipt.fingerprint !== fingerprint) throw Error("请求编号已用于不同的工作规程操作"); return { view: structuredClone(this.state), id: receipt.id, version: receipt.version }; }
      this.expect(input.revision);
      const source = await this.options.workbench.item(input.source.itemId), run = input.source.runId ? source.item.runs.find(r => r.id === input.source.runId) : undefined;
      if (input.source.runId && !run) throw Error("来源运行不存在");
      if (!run && source.item.revision !== input.source.expectedRevision) throw Error("来源目标已变化，请重新选择要保存的计划版本。");
      const definition = playbookDefinitionSchema.parse((({ projectId: _projectId, contextPackIds: _packs, ...definition }) => definition)(windowsWorkItemContentSchema.parse(run?.frozen.item ?? {
        projectId: source.item.projectId, title: source.item.title, brief: source.item.brief, scope: source.item.scope, exclusions: source.item.exclusions, criteria: source.item.criteria,
        steps: source.item.steps, priority: source.item.priority, dueAt: source.item.dueAt, contextPackIds: source.item.contextPackIds,
      })));
      // A relative due date must be chosen for each new work item, never inherited.
      delete definition.dueAt;
      validatePlaybookParameters(definition, input.parameters);
      const next = structuredClone(this.state), previous = input.id ? next.items.find(item => item.id === input.id) : undefined;
      if (input.id && !previous) throw Error("工作规程不存在");
      if (previous?.archivedAt) throw Error("请先恢复归档的工作规程");
      const now = this.now(), itemId = previous?.id ?? randomUUID();
      const version: PlaybookVersion = { version: (previous?.versions.at(-1)?.version ?? 0) + 1, name: input.name, description: input.description,
        definition, parameters: input.parameters, source: { itemId: source.item.id, itemRevision: run?.workItemRevision ?? source.item.revision, ...(run ? { runId: run.id } : {}) },
        createdAt: now, fingerprint: hash({ definition, parameters: input.parameters }) };
      if (previous) { previous.versions.push(version); previous.updatedAt = now; }
      else next.items.push({ id: itemId, createdAt: now, updatedAt: now, versions: [version] });
      next.receipts.push({ requestId: input.requestId, fingerprint, id: itemId, version: version.version }); next.revision++;
      await this.commit(next); return { view: structuredClone(this.state), id: itemId, version: version.version };
    });
  }
  archive(value: unknown) {
    const input = z.object({ revision, id, archived: z.boolean() }).strict().parse(value);
    return this.queue(async () => {
      await this.load(); this.expect(input.revision); const next = structuredClone(this.state), item = next.items.find(item => item.id === input.id);
      if (!item) throw Error("工作规程不存在");
      if (input.archived) item.archivedAt = this.now(); else delete item.archivedAt;
      next.revision++; await this.commit(next); return structuredClone(this.state);
    });
  }
  private version(playbookId: string, version: number) {
    const item = this.state.items.find(item => item.id === playbookId), selected = item?.versions.find(v => v.version === version);
    if (!item || !selected) throw Error("工作规程版本不存在"); return { item, selected };
  }
  async preview(value: unknown): Promise<PlaybookPreview> {
    const input = z.object({ id, version: z.number().int().positive(), projectId: id, values: z.record(z.string().max(40), z.string().max(4000)) }).strict().parse(value);
    await this.chain.catch(() => {}); await this.load();
    const { item, selected } = this.version(input.id, input.version);
    if (item.archivedAt) throw Error("请先恢复归档的工作规程");
    const workspace = await this.options.workbench.read(), project = workspace.projects.find(project => project.id === input.projectId && !project.archivedAt);
    if (!project) throw Error("关联项目不存在，请重新选择项目。");
    const definition = materializePlaybook(selected.definition, selected.parameters, input.values, randomUUID);
    const now = this.now(), preview: PlaybookPreview = { id: randomUUID(), playbookId: input.id, version: input.version, fingerprint: selected.fingerprint,
      projectId: project.id, projectRevision: project.revision, createdAt: now, expiresAt: now + 15 * 60_000,
      item: windowsWorkItemContentSchema.parse({ ...definition, projectId: project.id, contextPackIds: [] }) };
    this.previews.set(preview.id, preview); while (this.previews.size > 10) this.previews.delete(this.previews.keys().next().value!);
    return structuredClone(preview);
  }
  instantiate(value: unknown) {
    const input = z.object({ previewId: id }).strict().parse(value);
    return this.queue(async () => {
      await this.load(); let intent = this.state.intents.find(intent => intent.id === input.previewId);
      if (!intent) {
        const preview = this.previews.get(input.previewId);
        if (!preview || preview.expiresAt < this.now()) throw Error("工作规程预览已过期，请重新预览。");
        const workspace = await this.options.workbench.read(), project = workspace.projects.find(p => p.id === preview.projectId && !p.archivedAt);
        if (!project || project.revision !== preview.projectRevision) throw Error("项目配置已变化，请重新预览工作规程。");
        const { selected, item } = this.version(preview.playbookId, preview.version);
        if (item.archivedAt || selected.fingerprint !== preview.fingerprint) throw Error("工作规程已更新，请刷新后重试。");
        intent = { id: preview.id, requestId: randomUUID(), playbookId: preview.playbookId, version: preview.version, projectId: preview.projectId,
          expectedRevision: workspace.revision, item: preview.item, createdAt: this.now(), state: "pending" };
        const next = structuredClone(this.state); next.intents.push(intent); next.revision++; await this.commit(next);
      }
      return this.finish(intent.id);
    });
  }
  retry(value: unknown) { const intentId = id.parse(value); return this.queue(async () => { await this.load(); return this.finish(intentId); }); }
  private async finish(intentId: string, rebased = false): Promise<{ view: PlaybookState; item: WindowsWorkItem }> {
    const intent = this.state.intents.find(intent => intent.id === intentId);
    if (!intent) throw Error("工作规程创建记录不存在");
    if (intent.state === "created") return { view: structuredClone(this.state), item: (await this.options.workbench.item(intent.itemId!)).item };
    const command = { requestId: intent.requestId, expectedRevision: intent.expectedRevision, item: intent.item };
    try {
      let item: WindowsWorkItem;
      try { item = await this.options.workbench.create(command); }
      catch (error) {
        // Only the authoritative workbench receipt can prove an interrupted
        // create was accepted or not accepted. A missing UI response cannot.
        const known = await this.options.workbench.lookupCreation?.(command);
        if (known) item = known;
        else if (!rebased && this.options.workbench.lookupCreation) {
          const workspace = await this.options.workbench.read();
          if (workspace.revision === intent.expectedRevision) throw error;
          const next = structuredClone(this.state), target = next.intents.find(i => i.id === intentId)!;
          target.expectedRevision = workspace.revision; next.revision++; await this.commit(next);
          return this.finish(intentId, true);
        } else throw error;
      }
      const next = structuredClone(this.state), target = next.intents.find(i => i.id === intentId)!;
      target.state = "created"; target.itemId = item.id; delete target.issue; next.revision++; await this.commit(next);
      return { view: structuredClone(this.state), item };
    } catch (error) {
      const next = structuredClone(this.state), target = next.intents.find(i => i.id === intentId)!;
      target.issue = String(error instanceof Error ? error.message : error).slice(0, 2000); next.revision++;
      await this.commit(next); throw error;
    }
  }
  async export(value: unknown) {
    const input = z.object({ id, version: z.number().int().positive() }).strict().parse(value);
    await this.chain.catch(() => {}); await this.load(); const { selected } = this.version(input.id, input.version);
    const payload = { format: "codex-relay-playbook" as const, version: 1 as const, name: selected.name, description: selected.description, definition: selected.definition, parameters: selected.parameters };
    return { ...payload, sha256: hash(payload) };
  }
  async previewImport(raw: string) {
    if (Buffer.byteLength(raw) > 2 * 1024 * 1024) throw Error("工作规程文件过大");
    const value = playbookCapsuleSchema.parse(JSON.parse(raw)), { sha256, ...payload } = value;
    if (hash(payload) !== sha256) throw Error("工作规程校验失败，未导入。");
    validatePlaybookParameters(value.definition, value.parameters);
    const previewId = randomUUID(), expiresAt = this.now() + 15 * 60_000; this.imports.set(previewId, { value, expiresAt });
    while (this.imports.size > 10) this.imports.delete(this.imports.keys().next().value!);
    return { previewId, expiresAt, value: structuredClone(value) };
  }
  import(value: unknown) {
    const input = z.object({ revision, previewId: id }).strict().parse(value);
    return this.queue(async () => {
      await this.load(); this.expect(input.revision); const preview = this.imports.get(input.previewId);
      if (!preview || preview.expiresAt < this.now()) throw Error("工作规程预览已过期，请重新预览。");
      const now = this.now(), next = structuredClone(this.state), { name, description, definition, parameters } = preview.value;
      const version = playbookVersionSchema.parse({ version: 1, createdAt: now, name, description, definition, parameters, fingerprint: hash({ definition, parameters }) });
      const item = { id: randomUUID(), createdAt: now, updatedAt: now, versions: [version] }; next.items.push(item); next.revision++;
      await this.commit(next); this.imports.delete(input.previewId); return { view: structuredClone(this.state), id: item.id, version: 1 };
    });
  }
  async drain() { await this.chain.catch(() => {}); }
}
