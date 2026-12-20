import type { Approval, Job, Snapshot } from "../shared/types";
import type { WindowsWorkbenchView } from "../shared/windows-workbench";
import type { RecoveryPlan } from "../shared/recovery";
import type { operationCard, OperationGateCode } from "../core/operations";
import type { RecordingStatus } from "../shared/operations";
import type { WindowsAttentionFilter, WindowsWorkLocation } from "../shared/windows-workviews";
import { projectKey } from "../shared/dispatch";
export type AttentionKind = Exclude<WindowsAttentionFilter["kind"], "all">;
export interface AttentionOperations { at: number; cards: ReturnType<typeof operationCard>[]; recording: RecordingStatus; }
export interface WindowsAttentionItem {
  id: string; kind: AttentionKind; title: string; detail: string; priority: number; at: number;
  projectId?: string; projectName?: string; cwd?: string; jobId?: string; location?: WindowsWorkLocation;
  request?: Approval; gate?: OperationGateCode; recoveryId?: string;
  source: "approval" | "workbench" | "operations" | "recovery" | "snapshot";
}
export const attentionKindLabels: Record<WindowsAttentionFilter["kind"], string> = { all: "全部事项", approval: "审批与回答", gate: "阶段放行", review: "成果审阅", recovery: "恢复核查", failure: "失败与缺失", blocked: "调度等待" };
export const attentionGateLabels: Partial<Record<OperationGateCode, string>> = { cli: "等待 CLI 就绪", accounts: "当前没有可选账户", globalDispatch: "全局调度已暂停", projectDispatch: "项目调度已暂停", ownership: "等待进程归属恢复", recovery: "正在恢复原会话", maintenance: "调度正在维护", closing: "应用正在安全退出" };
const requestLabels: Record<Approval["kind"], string> = { command: "命令审批", file: "文件修改审批", input: "等待回答", permissions: "权限申请", elicitation: "工具请求输入", unsupported: "不支持的请求" };

/** Each entry is backed by a currently observed source identity. This function
 * neither manufactures a completion nor authorizes control or approval. */
export function windowsAttentionItems(snapshot: Snapshot, workbench?: WindowsWorkbenchView, operations?: AttentionOperations, recovery?: RecoveryPlan): WindowsAttentionItem[] {
  const result: WindowsAttentionItem[] = [], jobs = new Map(snapshot.jobs.map(job => [job.id, job]));
  const projects = new Map(workbench?.projects.map(project => [project.id, project]));
  const projectsByFolder = new Map(workbench?.projects.map(project => [projectKey(project.cwd, "win32"), project]));
  const goals = new Map(workbench?.items.map(item => [item.id, item]));
  const links = new Map<string, WindowsWorkLocation>();
  for (const item of [...(workbench?.items ?? [])].sort((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id))) for (const run of item.runs) for (const link of run.jobs) links.set(link.jobId, { projectId: item.projectId, itemId: item.id, runId: run.id, tab: "runs" });
  const association = (job?: Job, location?: WindowsWorkLocation) => {
    const target = location ?? (job ? links.get(job.id) : undefined), project = target ? projects.get(target.projectId) : (job ? projectsByFolder.get(projectKey(job.projectCwd || job.cwd, "win32")) : undefined);
    return { projectId: project?.id ?? target?.projectId, projectName: project?.name, cwd: job?.cwd ?? project?.cwd, location: target };
  };
  const approvalJobs = new Set(snapshot.approvals.map(request => request.jobId));
  for (const request of snapshot.approvals) {
    const job = jobs.get(request.jobId);
    result.push({ id: `approval:${request.jobId}:${request.id}:${request.reviewId ?? request.historyId ?? "unreviewed"}`, kind: "approval", title: job?.title || "原任务记录不可用", detail: requestLabels[request.kind], priority: request.kind === "input" || request.kind === "elicitation" ? 0 : 1, at: request.createdAt ?? job?.updatedAt ?? 0, jobId: request.jobId, request, source: "approval", ...association(job) });
  }
  const recoveryJobs = new Set<string>();
  for (const entry of recovery?.entries ?? []) {
    recoveryJobs.add(entry.id); const job = jobs.get(entry.id);
    result.push({ id: `recovery:${entry.id}`, kind: "recovery", title: entry.title, detail: entry.status === "scoped" ? "恢复影响范围已隔离，原任务仍需核查。" : "运行归属仍需全局核查，保留原暂停或恢复意图。", priority: 1, at: entry.checkedAt ?? recovery?.at ?? 0, jobId: entry.id, recoveryId: entry.id, source: "recovery", ...association(job) });
  }
  for (const job of snapshot.jobs) if (job.recoveryRequired && !recoveryJobs.has(job.id)) {
    recoveryJobs.add(job.id); result.push({ id: `recovery:${job.id}`, kind: "recovery", title: job.title, detail: "任务记录要求核查运行归属。", priority: 1, at: job.updatedAt, jobId: job.id, recoveryId: job.id, source: "snapshot", ...association(job) });
  }
  const representedRuns = new Set<string>();
  for (const runView of workbench?.runViews ?? []) {
    const item = goals.get(runView.itemId), run = item?.runs.find(run => run.id === runView.runId); if (!item || !run) continue;
    const location: WindowsWorkLocation = { projectId: item.projectId, itemId: item.id, runId: run.id, tab: "runs" };
    for (const stepId of runView.allowed.approve) {
      const step = run.frozen.item.steps.find(step => step.id === stepId); if (!step) continue;
      result.push({ id: `gate:${item.id}:${run.id}:${stepId}`, kind: "gate", title: step.title, detail: "阶段已满足当前放行条件，等待你核对并确认。", priority: 2, at: item.updatedAt, jobId: run.jobs.find(link => link.stepId === stepId)?.jobId, source: "workbench", ...association(undefined, location), cwd: run.frozen.project.cwd });
    }
    if (runView.state === "awaiting-review") {
      representedRuns.add(run.id); result.push({ id: `review:${item.id}:${run.id}`, kind: "review", title: run.frozen.item.title, detail: "关联阶段已结束，成果需要按冻结标准审阅。", priority: item.priority === "high" ? 2 : 3, at: item.updatedAt, source: "workbench", ...association(undefined, { ...location, tab: "review" }), cwd: run.frozen.project.cwd });
    } else if (runView.blockers.some(blocker => ["admission", "missing-job", "delivery", "stale-evidence"].includes(blocker.code))) {
      representedRuns.add(run.id); result.push({ id: `failure:${item.id}:${run.id}`, kind: "failure", title: run.frozen.item.title, detail: runView.blockers.filter(blocker => ["admission", "missing-job", "delivery", "stale-evidence"].includes(blocker.code)).map(blocker => blocker.message).join("\n"), priority: 2, at: item.updatedAt, source: "workbench", ...association(undefined, location), cwd: run.frozen.project.cwd });
    }
  }
  for (const job of snapshot.jobs) {
    if (job.archived || approvalJobs.has(job.id) || recoveryJobs.has(job.id)) continue;
    const location = links.get(job.id); if (location?.runId && representedRuns.has(location.runId)) continue;
    if (job.state === "needs_attention") result.push({ id: `failure:job:${job.id}`, kind: "failure", title: job.title, detail: job.lastError || "任务需要在原会话中继续处理。", priority: 2, at: job.updatedAt, jobId: job.id, source: "snapshot", ...association(job) });
  }
  for (const card of operations?.cards ?? []) {
    const job = jobs.get(card.id); if (!job || job.archived || approvalJobs.has(card.id) || recoveryJobs.has(card.id)) continue;
    const location = links.get(card.id); if (location?.runId && representedRuns.has(location.runId)) continue;
    if (card.acceptance === "held" && card.state === "completed") { result.push({ id: `review:job:${card.id}`, kind: "review", title: card.title, detail: "本轮已结束，但文件交付证据仍需核对。", priority: 3, at: job.updatedAt, jobId: job.id, source: "operations", ...association(job) }); continue; }
    const gate = card.gates.find(gate => gate.scope === "admission" && attentionGateLabels[gate.code]);
    if (card.dispatchable && gate) result.push({ id: `blocked:${card.id}:${gate.code}`, kind: "blocked", title: card.title, detail: attentionGateLabels[gate.code]!, priority: 4, at: job.updatedAt, jobId: job.id, gate: gate.code, source: "operations", ...association(job) });
  }
  const unique = new Map(result.map(item => [item.id, item]));
  return [...unique.values()].sort((a, b) => a.priority - b.priority || b.at - a.at || a.id.localeCompare(b.id));
}
export function filterAttentionItems(items: WindowsAttentionItem[], filter: WindowsAttentionFilter) {
  const query = filter.query.normalize("NFKC").toLocaleLowerCase().trim();
  return items.filter(item => (filter.kind === "all" || item.kind === filter.kind) && (!filter.projectId || item.projectId === filter.projectId) && (!query || `${item.title}\n${item.detail}\n${item.projectName ?? ""}\n${item.cwd ?? ""}`.normalize("NFKC").toLocaleLowerCase().includes(query)));
}
