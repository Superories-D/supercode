import { z } from "zod";
import type { Snapshot } from "../shared/types";
import type { WindowsWorkbenchView } from "../shared/windows-workbench";
import type { ContinuityView } from "../shared/windows-continuity";
import type { ContextView } from "../shared/windows-context";
import { windowsNavigationResolveSchema, windowsNavigationKey, windowsImplementedProjectTools, windowsProjectToolLabels, windowsEvidenceLabels, type WindowsNavigationCandidate, type WindowsNavigationCatalog, type WindowsNavigationResolution, type WindowsNavigationTarget } from "../shared/windows-navigation";
const screenLabels = { work: "项目工作区", portfolio: "项目组合", attention: "需要我处理", search: "项目证据检索" };
export interface WindowsWorkNavigationOptions { platform?: NodeJS.Platform; readWorkbench: () => Promise<WindowsWorkbenchView>; snapshot: () => Snapshot; readContinuity: () => Promise<ContinuityView>; readContext: () => Promise<ContextView>; now?: () => number; }

/** Resolves exact identities using the owning services. It has no task-control
 * or secondary history store: successful visits use WindowsWorkviews.history. */
export class WindowsWorkNavigation {
  private reads = new Set<Promise<unknown>>();
  constructor(private readonly options: WindowsWorkNavigationOptions) {}
  private windows() { if ((this.options.platform ?? process.platform) !== "win32") throw Error("统一工作导航仅在 Windows 可用"); }
  private now() { return this.options.now?.() ?? Date.now(); }
  private track<T>(work: Promise<T>) { this.reads.add(work); void work.finally(() => this.reads.delete(work)).catch(() => {}); return work; }
  async drain() { await Promise.allSettled([...this.reads]); }
  catalog(): Promise<WindowsNavigationCatalog> {
    this.windows(); return this.track(this.buildCatalog());
  }
  private async buildCatalog(): Promise<WindowsNavigationCatalog> {
    const replies = await Promise.allSettled([Promise.resolve().then(() => this.options.readWorkbench()), Promise.resolve().then(() => this.options.readContinuity()), Promise.resolve().then(() => this.options.readContext())]);
    const issues: WindowsNavigationCatalog["issues"] = [], records: WindowsNavigationCandidate[] = [];
    replies.forEach((reply, index) => { if (reply.status === "rejected") issues.push({ source: ["项目与工作目标", "交接与决策", "项目资料"][index], message: reply.reason instanceof Error ? reply.reason.message : String(reply.reason) }); });
    const workbench = replies[0].status === "fulfilled" ? replies[0].value : undefined, continuity = replies[1].status === "fulfilled" ? replies[1].value : undefined, context = replies[2].status === "fulfilled" ? replies[2].value : undefined;
    if (workbench?.issue) issues.push({ source: "项目与工作目标", message: workbench.issue }); if (continuity?.issue) issues.push({ source: "交接与决策", message: continuity.issue }); if (context?.issue) issues.push({ source: "项目资料", message: context.issue });
    const projects = new Map(workbench?.projects.map(project => [project.id, project]) || []), items = new Map(workbench?.items.map(item => [item.id, item]) || []);
    const add = (target: WindowsNavigationTarget, group: WindowsNavigationCandidate["group"], title: string, subtitle: string, keywords = "", at?: number, archived?: boolean) => {
      const project = "projectId" in target ? projects.get(target.projectId) : undefined;
      records.push({ key: windowsNavigationKey(target), target, group, title, subtitle: subtitle.slice(0, 500), keywords: keywords.slice(0, 2000), ...(at !== undefined ? { at } : {}), ...(archived ? { archived: true } : {}), ...("projectId" in target && (!project || project.archivedAt !== undefined) ? { unavailable: "原项目不存在或已归档，请先恢复项目。" } : {}) });
    };
    for (const [screen, label] of Object.entries(screenLabels)) add({ kind: "screen", screen: screen as keyof typeof screenLabels }, "tools", label, "工作区入口", screen);
    for (const project of workbench?.projects || []) {
      add({ kind: "work", projectId: project.id, tab: "brief" }, "projects", project.name, project.cwd, project.description, project.updatedAt, project.archivedAt !== undefined);
      for (const tab of windowsImplementedProjectTools) add({ kind: "projectTool", projectId: project.id, tab }, "tools", windowsProjectToolLabels[tab], project.name, `${tab} ${project.cwd}`);
    }
    for (const item of workbench?.items || []) {
      const project = projects.get(item.projectId);
      add({ kind: "work", projectId: item.projectId, itemId: item.id, tab: "brief" }, "goals", item.title, project?.name || item.projectId, `${item.brief.slice(0, 1000)} ${item.id}`, item.updatedAt, item.archivedAt !== undefined);
      item.runs.forEach((run, index) => add({ kind: "work", projectId: item.projectId, itemId: item.id, runId: run.id, tab: "runs" }, "runs", item.title, `${project?.name || item.projectId} · #${index + 1}`, `${run.id} ${run.state} ${index + 1}`, run.createdAt, item.archivedAt !== undefined));
      for (const [tab, label] of Object.entries(windowsEvidenceLabels)) add({ kind: "evidence", projectId: item.projectId, itemId: item.id, tab: tab as keyof typeof windowsEvidenceLabels }, "tools", label, item.title, `${tab} ${project?.name || ""}`, item.updatedAt, item.archivedAt !== undefined);
    }
    try { for (const job of this.options.snapshot().jobs) add({ kind: "job", jobId: job.id }, "sessions", job.title, job.cwd, `${job.id} ${job.state}`, job.updatedAt); } catch (error) { issues.push({ source: "实时会话", message: error instanceof Error ? error.message : String(error) }); }
    for (const handoff of continuity?.handoffs || []) add({ kind: "projectTool", projectId: handoff.projectId, tab: "handoffs", recordId: handoff.id }, "handoffs", handoff.title, projects.get(handoff.projectId)?.name || handoff.projectId, `${handoff.summary.slice(0, 1000)} ${handoff.frame.work.title}`, handoff.createdAt, handoff.archivedAt !== undefined);
    for (const decision of continuity?.decisions || []) add({ kind: "projectTool", projectId: decision.content.projectId, tab: "decisions", recordId: decision.id }, "decisions", decision.content.title, projects.get(decision.content.projectId)?.name || decision.content.projectId, `${decision.content.question.slice(0, 1000)} ${decision.content.status}`, decision.updatedAt, decision.archivedAt !== undefined);
    for (const note of context?.notes || []) {
      const item = note.workId ? items.get(note.workId) : undefined;
      add(item && item.projectId === note.projectId ? { kind: "work", projectId: note.projectId, itemId: item.id, tab: "context", reference: { kind: "note", id: note.id } } : { kind: "projectTool", projectId: note.projectId, tab: "knowledge", recordId: note.id, recordKind: "note" }, "references", note.title, projects.get(note.projectId)?.name || note.projectId, `${note.kind} ${note.tags.join(" ")} ${note.body.slice(0, 500)}`, note.updatedAt, note.archivedAt !== undefined);
    }
    for (const pack of context?.packs || []) add({ kind: "projectTool", projectId: pack.projectId, tab: "knowledge", recordId: pack.id, recordKind: "pack" }, "references", pack.title, projects.get(pack.projectId)?.name || pack.projectId, `pack ${pack.fingerprint} ${pack.files.map(file => file.path).join(" ")}`, pack.createdAt, pack.archivedAt !== undefined);
    return { at: this.now(), records, issues };
  }
  resolve(raw: unknown): Promise<WindowsNavigationResolution> { this.windows(); return this.track(this.resolveTarget(windowsNavigationResolveSchema.parse(raw).target)); }
  private async resolveTarget(target: WindowsNavigationTarget): Promise<WindowsNavigationResolution> {
    if (target.kind === "projectTool" && !windowsImplementedProjectTools.includes(target.tab)) throw Error("当前版本尚未连接这个项目工具，请选择可用入口。");
    const done = (title: string, subtitle: string): WindowsNavigationResolution => ({ target, title, subtitle, checkedAt: this.now() });
    if (target.kind === "screen") return done(screenLabels[target.screen], "工作区入口");
    if (target.kind === "job") { const job = this.options.snapshot().jobs.find(job => job.id === target.jobId); if (!job) throw Error("原执行会话已不存在，请重新选择会话。"); return done(job.title, job.cwd); }
    const workbench = await this.options.readWorkbench(); if (workbench.issue) throw Error(workbench.issue);
    const project = workbench.projects.find(project => project.id === target.projectId); if (!project || project.archivedAt !== undefined) throw Error("原项目不存在或已归档，请先恢复项目。");
    const item = "itemId" in target && target.itemId ? workbench.items.find(item => item.id === target.itemId && item.projectId === project.id) : undefined;
    if ("itemId" in target && target.itemId && !item) throw Error("原工作目标已不存在或不属于这个项目，请重新选择。");
    if ("runId" in target && target.runId && !item?.runs.some(run => run.id === target.runId)) throw Error("原运行已不存在或不属于这个目标，请重新选择。");
    const reference = target.kind === "work" ? target.reference : target.kind === "projectTool" && target.tab === "knowledge" && target.recordId && target.recordKind ? { kind: target.recordKind, id: target.recordId } : undefined;
    if (reference) { const context = await this.options.readContext(); if (context.issue) throw Error(context.issue); const record = (reference.kind === "note" ? context.notes : context.packs).find(record => record.id === reference.id && record.projectId === project.id); if (!record) throw Error("原知识或资料包已不存在，请重新选择来源。"); return done(record.title, project.name); }
    if (target.kind === "work") return done(item?.title || project.name, item ? project.name : project.cwd);
    if (target.kind === "evidence") return done(windowsEvidenceLabels[target.tab], item!.title);
    if (target.recordId && (target.tab === "handoffs" || target.tab === "decisions")) {
      const continuity = await this.options.readContinuity(); if (continuity.issue) throw Error(continuity.issue);
      const record = target.tab === "handoffs" ? continuity.handoffs.find(value => value.id === target.recordId && value.projectId === project.id) : continuity.decisions.find(value => value.id === target.recordId && value.content.projectId === project.id);
      if (!record) throw Error("原交接或决策已不存在，请重新选择记录。"); return done("title" in record ? record.title : record.content.title, project.name);
    }
    return done(windowsProjectToolLabels[target.tab], project.name);
  }
  async handle(command: string, args?: unknown): Promise<WindowsNavigationCatalog | WindowsNavigationResolution> {
    if (command === "windows.navigation.catalog") { z.object({}).strict().parse(args ?? {}); return this.catalog(); }
    if (command === "windows.navigation.resolve") return this.resolve(args);
    return Promise.reject(Error("不支持的工作导航命令"));
  }
}
