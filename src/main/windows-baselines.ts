import { promises as fs } from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { atomicWrite } from "../core/store";
import type { WindowsWorkItemView } from "../shared/windows-workbench";
import { windowsWorkExecutionContent } from "../shared/windows-workbench";
import { contextPath } from "../shared/windows-context";
import { baselineStateSchema, baselineLineDiff, baselineCaptureInputSchema, baselineDecisionInputSchema, baselineArchiveInputSchema, type BaselineState, type WorkspaceBaseline, type BaselinePreview, type BaselineComparison } from "../shared/windows-baselines";
import { readProjectFile, projectFilePath } from "./windows-project-files";
import { WindowsUncertainWrite, writeWindowsBackup, writeWindowsJson } from "./windows-durable-json";
import { workbenchFingerprint } from "./windows-workbench-store";

const id = z.string().uuid(), revision = z.number().int().nonnegative(), hash = workbenchFingerprint;
const runFile = promisify(execFile);
function itemFingerprint(view: WindowsWorkItemView) {
  return hash(windowsWorkExecutionContent(view.item));
}
function baselineBody(baseline: WorkspaceBaseline) { const { fingerprint: _, archivedAt: _archive, ...body } = baseline; return body; }

export class WindowsBaselines {
  private state: BaselineState = { version: 1, revision: 0, baselines: [], decisions: [], receipts: [] };
  private loaded?: Promise<void>; private chain: Promise<unknown> = Promise.resolve(); private uncertain?: Error;
  private previews = new Map<string, BaselinePreview>(); private comparisons = new Map<string, BaselineComparison>();
  constructor(private options: { root: string; item: (id: string) => Promise<WindowsWorkItemView>; acquireLease?: (cwd: string, ownerId: string) => Promise<() => void | Promise<void>>; write?: typeof atomicWrite; now?: () => number }) {}
  private get file() { return path.join(this.options.root, "windows-baselines.json"); }
  private now() { return (this.options.now ?? Date.now)(); }
  private queue<T>(action: () => Promise<T>) { const pending = this.chain.catch(() => {}).then(async () => { await this.load(); if (this.uncertain) throw this.uncertain; return action(); }); this.chain = pending; return pending; }
  async load() {
    this.loaded ??= (async () => {
      try {
        const stat = await fs.lstat(this.file); if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024 * 1024) throw Error("size");
        const state = baselineStateSchema.parse(JSON.parse(await fs.readFile(this.file, "utf8")));
        if (new Set(state.baselines.map(value => value.id)).size !== state.baselines.length || new Set(state.decisions.map(value => value.id)).size !== state.decisions.length || new Set(state.receipts.map(value => value.requestId)).size !== state.receipts.length || state.decisions.some(decision => !state.baselines.some(value => value.id === decision.baselineId)) || state.receipts.some(receipt => receipt.kind === "archive" ? !state.baselines.some(value => value.id === receipt.id) : !state.decisions.some(value => value.id === receipt.id && value.requestId === receipt.requestId))) throw Error("identity");
        for (const baseline of state.baselines) {
          if (baseline.fingerprint !== hash(baselineBody(baseline))) throw Error("fingerprint");
          for (const file of baseline.files) if (file.content !== undefined && (createHash("sha256").update(file.content).digest("hex") !== file.sha256 || Buffer.byteLength(file.content) !== file.bytes)) throw Error("file-integrity");
        }
        this.state = state;
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw Error("工作区基线无法校验，原文件已保留。请检查备份。"); }
    })(); return this.loaded;
  }
  private async commit(next: BaselineState) {
    const parsed = baselineStateSchema.parse(next), raw = JSON.stringify(parsed);
    if (Buffer.byteLength(raw) > 64 * 1024 * 1024) throw Error("工作区基线存储已达到容量上限，请先导出历史。");
    if (this.state.revision) await writeWindowsBackup(this.file + ".previous", JSON.stringify(this.state), this.options.write);
    try { await writeWindowsJson(this.file, raw, this.state.revision ? JSON.stringify(this.state) : undefined, this.options.write); }
    catch (error) { if (error instanceof WindowsUncertainWrite) this.uncertain = error; throw error; }
    this.state = parsed;
  }
  async list(value: unknown = {}) {
    const input = z.object({ itemId: id.optional(), projectId: id.optional() }).strict().parse(value);
    await this.chain.catch(() => {}); await this.load(); const baselines = this.state.baselines.filter(value => (!input.itemId || value.itemId === input.itemId) && (!input.projectId || value.projectId === input.projectId)); return structuredClone({ ...this.state, baselines: baselines.map(value => ({ ...value, files: value.files.map(({ content: _, ...file }) => file) })), decisions: this.state.decisions.filter(value => baselines.some(baseline => baseline.id === value.baselineId)), ...(this.uncertain ? { issue: this.uncertain.message } : {}) });
  }
  async detail(baselineId: string) { id.parse(baselineId); await this.load(); const baseline = this.state.baselines.find(value => value.id === baselineId); if (!baseline) throw Error("工作区基线不存在"); return structuredClone(baseline); }
  private async lease<T>(cwd: string, action: () => Promise<T>) { const release = await this.options.acquireLease?.(cwd, randomUUID()); try { return await action(); } finally { await release?.(); } }
  private async git(cwd: string) {
    try {
      const call = async (args: string[]) => (await runFile("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", cwd, ...args], { windowsHide: true, timeout: 8000, maxBuffer: 1024 * 1024 })).stdout;
      const root = (await call(["rev-parse", "--show-toplevel"])).trim();
      const [head, branch, status] = await Promise.all([call(["rev-parse", "--verify", "HEAD"]).then(value => value.trim()).catch(() => undefined), call(["symbolic-ref", "--quiet", "--short", "HEAD"]).then(value => value.trim()).catch(() => "HEAD"), call(["status", "--porcelain=v1", "-z", "--untracked-files=normal"])]);
      const fields = status.split("\0"), files: NonNullable<WorkspaceBaseline["git"]>["files"] = [];
      for (let index = 0; index < fields.length; index++) {
        const value = fields[index]; if (!value) continue;
        if (value.length < 4 || files.length >= 5000) throw Error("Git status limit");
        const file = { path: value.slice(3), index: value[0], worktree: value[1], ...(/[RC]/.test(value.slice(0, 2)) ? { previousPath: fields[++index] } : {}) };
        files.push(file);
      }
      return { git: { root, ...(head ? { head } : {}), branch, files } };
    } catch { return { gitIssue: "未能完整读取 Git 基线；已选择文件的指纹仍会单独核对。" }; }
  }
  preview(value: unknown): Promise<BaselinePreview> {
    const input = z.object({ itemId: id, runId: id.optional(), title: z.string().trim().min(1).max(160), paths: z.array(contextPath).min(1).max(30) }).strict().parse(value);
    return this.queue(async () => {
      const view = await this.options.item(input.itemId);
      if (view.item.archivedAt || view.project.archivedAt) throw Error("请先恢复工作目标后再保存基线");
      if (input.runId && !view.item.runs.some(run => run.id === input.runId)) throw Error("工作区基线关联的运行不存在");
      const paths = input.paths.map(projectFilePath); if (new Set(paths.map(value => value.toLowerCase())).size !== paths.length) throw Error("工作区基线路径在 Windows 上重复");
      return this.lease(view.project.cwd, async () => {
        const cwd = await fs.realpath(view.project.cwd), files = [];
        if (input.runId && (await fs.realpath(view.item.runs.find(run => run.id === input.runId)!.frozen.project.cwd)).toLocaleLowerCase() !== cwd.toLocaleLowerCase()) throw Error("所选运行属于旧项目目录；请用当前目标记录新基线。");
        for (const relative of paths) files.push(await readProjectFile(cwd, relative));
        const body = { id: randomUUID(), projectId: view.project.id, itemId: view.item.id, ...(input.runId ? { runId: input.runId } : {}), title: input.title,
          createdAt: this.now(), projectRevision: view.project.revision, itemFingerprint: itemFingerprint(view), cwd, files, ...await this.git(cwd) };
        const baseline: WorkspaceBaseline = { ...body, fingerprint: hash(body) }, preview = { id: baseline.id, expiresAt: this.now() + 10 * 60_000, baseline };
        this.previews.set(preview.id, preview); while (this.previews.size > 10) this.previews.delete(this.previews.keys().next().value!); return structuredClone(preview);
      });
    });
  }
  capture(value: unknown) {
    const input = baselineCaptureInputSchema.parse(value);
    return this.queue(async () => {
      const known = this.state.baselines.find(value => value.id === input.previewId); if (known) return structuredClone(known);
      if (input.expectedRevision !== this.state.revision) throw Error("工作区基线记录已变化，请刷新后重新确认。");
      const preview = this.previews.get(input.previewId); if (!preview || preview.expiresAt < this.now()) throw Error("工作区基线预览已过期，请重新读取。");
      const view = await this.options.item(preview.baseline.itemId);
      if (view.project.revision !== preview.baseline.projectRevision || itemFingerprint(view) !== preview.baseline.itemFingerprint) throw Error("目标或项目约定已变化，请重新预览工作区基线。");
      return this.lease(view.project.cwd, async () => {
        if ((await fs.realpath(view.project.cwd)).toLocaleLowerCase() !== preview.baseline.cwd.toLocaleLowerCase()) throw Error("项目目录已重新定位，请重新预览工作区基线。");
        for (const file of preview.baseline.files) {
          const current = await readProjectFile(view.project.cwd, file.path);
          if (current.status !== file.status || current.sha256 !== file.sha256) throw Error("所选工作区文件已经变化，请重新预览基线。");
        }
        const git = await this.git(view.project.cwd);
        if (hash(git.git ?? git.gitIssue) !== hash(preview.baseline.git ?? preview.baseline.gitIssue)) throw Error("Git 状态已变化，请重新预览工作区基线。");
        const fresh = await this.options.item(preview.baseline.itemId);
        if (fresh.project.revision !== preview.baseline.projectRevision || itemFingerprint(fresh) !== preview.baseline.itemFingerprint || fresh.item.archivedAt || fresh.project.archivedAt) throw Error("目标或项目约定已变化，请重新预览工作区基线。");
        const next = structuredClone(this.state); next.baselines.push(preview.baseline); next.revision++; await this.commit(next); this.previews.delete(input.previewId); return structuredClone(preview.baseline);
      });
    });
  }
  private async comparison(baseline: WorkspaceBaseline): Promise<BaselineComparison> {
    const view = await this.options.item(baseline.itemId), cwd = await fs.realpath(view.project.cwd);
    const source = (value: WindowsWorkItemView) => hash({ project: value.project, item: windowsWorkExecutionContent(value.item), archivedAt: value.item.archivedAt });
    const sourceFingerprint = source(view);
    if (view.project.id !== baseline.projectId || view.item.id !== baseline.itemId) throw Error("工作区比较来源与基线身份不一致");
    if (cwd.toLocaleLowerCase() !== baseline.cwd.toLocaleLowerCase()) throw Error("项目目录已重新定位，请为当前目录制作新的基线后再比较。");
    return this.lease(cwd, async () => {
      const files: BaselineComparison["files"] = [];
      for (const before of baseline.files) {
        try {
          const after = await readProjectFile(cwd, before.path);
          const status = before.status === "missing" ? after.status === "missing" ? "missing" : "added" : after.status === "missing" ? "removed" : before.sha256 === after.sha256 ? "unchanged" : "changed";
          const difference = before.content !== undefined && after.content !== undefined ? baselineLineDiff(before.content, after.content) : before.status === "missing" && after.content !== undefined ? baselineLineDiff("", after.content) : after.status === "missing" && before.content !== undefined ? baselineLineDiff(before.content, "") : { lines: [], truncated: false };
          files.push({ path: before.path, status, before, after, diff: difference.lines, truncated: difference.truncated });
        } catch (error) { files.push({ path: before.path, status: "unverified", before, issue: error instanceof Error ? error.message : "工作区文件无法读取", diff: [], truncated: false }); }
      }
      const git = await this.git(cwd), body = { baselineId: baseline.id, sourceFingerprint, files: files.map(file => ({ path: file.path, status: file.status, before: file.before.sha256, after: file.after?.sha256 })), git };
      if (source(await this.options.item(baseline.itemId)) !== sourceFingerprint) throw Error("比较期间目标或项目约定已变化，请重新核对。");
      return { id: randomUUID(), baselineId: baseline.id, checkedAt: this.now(), fingerprint: hash(body), sourceFingerprint, files, ...git, baselineHead: baseline.git?.head, headChanged: baseline.git?.head !== git.git?.head };
    });
  }
  async compare(value: unknown) {
    const input = z.object({ id }).strict().parse(value); await this.chain.catch(() => {}); const baseline = await this.detail(input.id), comparison = await this.comparison(baseline);
    this.comparisons.set(comparison.id, comparison); while (this.comparisons.size > 10) this.comparisons.delete(this.comparisons.keys().next().value!); return comparison;
  }
  decision(value: unknown) {
    const input = baselineDecisionInputSchema.parse(value);
    return this.queue(async () => {
      const receipt = this.state.receipts.find(value => value.requestId === input.requestId);
      if (receipt) { if (receipt.kind === "archive" || receipt.fingerprint !== hash(input)) throw Error("基线审阅请求编号已用于其他内容"); return structuredClone(this.state.decisions.find(value => value.id === receipt.id)!); }
      if (input.expectedRevision !== this.state.revision) throw Error("工作区基线记录已变化，请刷新后重新确认。");
      const comparison = this.comparisons.get(input.comparisonId); if (!comparison || this.now() - comparison.checkedAt > 10 * 60_000) throw Error("工作区比较已过期，请重新比较。");
      const fresh = await this.comparison(await this.detail(comparison.baselineId));
      if (fresh.fingerprint !== comparison.fingerprint) throw Error("工作区文件在审阅期间已变化，请重新比较。");
      if (input.outcome === "expected" && fresh.files.some(file => file.status === "unverified")) throw Error("部分工作区文件尚无法核对，不能记录为已确认变更。");
      const record = { id: randomUUID(), requestId: input.requestId, comparisonFingerprint: comparison.fingerprint, baselineId: comparison.baselineId, createdAt: this.now(), outcome: input.outcome, note: input.note,
        sourceFingerprint: comparison.sourceFingerprint,
        observed: comparison.files.map(file => ({ path: file.path, status: file.status, before: file.before.sha256, after: file.after?.sha256 })) };
      const next = structuredClone(this.state); next.decisions.push(record); next.receipts.push({ requestId: input.requestId, fingerprint: hash(input), id: record.id, kind: "decision" }); next.revision++; await this.commit(next); return structuredClone(record);
    });
  }
  archive(value: unknown) {
    const input = baselineArchiveInputSchema.parse(value);
    return this.queue(async () => { const receipt = this.state.receipts.find(value => value.requestId === input.requestId); if (receipt) { if (receipt.kind !== "archive" || receipt.fingerprint !== hash(input)) throw Error("基线审阅请求编号已用于其他内容"); return { revision: this.state.revision, id: input.id }; } if (input.expectedRevision !== this.state.revision) throw Error("工作区基线记录已变化，请刷新后重新确认。"); const next = structuredClone(this.state), baseline = next.baselines.find(value => value.id === input.id); if (!baseline) throw Error("工作区基线不存在"); if (input.archived) baseline.archivedAt = this.now(); else delete baseline.archivedAt; next.receipts.push({ requestId: input.requestId, fingerprint: hash(input), id: input.id, kind: "archive" }); next.revision++; await this.commit(next); return { revision: next.revision, id: input.id }; });
  }
  async export(value: unknown) { const input = z.object({ id }).strict().parse(value), baseline = await this.detail(input.id); const content = JSON.stringify({ format: "codex-relay-workspace-baseline", version: 1, baseline, decisions: this.state.decisions.filter(value => value.baselineId === baseline.id) }, null, 2) + "\n"; return { fileName: `workspace-baseline-${baseline.id}.json`, content, sha256: createHash("sha256").update(content).digest("hex") }; }
  async drain() { await this.chain.catch(() => {}); }
}
