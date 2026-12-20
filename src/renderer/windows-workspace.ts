import type { Job, Snapshot } from "../shared/types";
import type { Project } from "../core/desktop";
import { projectKey } from "../shared/dispatch";
import type { CliSetupState } from "../shared/cli-setup";

export const workspaceStates: Record<Job["state"], string> = {
  queued: "排队中", preparing: "连接中", running: "正在工作", pausing: "正在停止",
  rotating: "自动切换账户", waiting: "等待可用额度", watching: "监控中",
  paused: "已暂停", needs_attention: "需要处理", completed: "本轮完成", cancelled: "已取消",
};

export const workspaceActive = (job: Job) =>
  !["completed", "cancelled", "paused"].includes(job.state);

export function workspaceAttention(snapshot: Pick<Snapshot, "jobs" | "approvals">): Set<string> {
  const visible = new Set(snapshot.jobs.filter(job => !job.archived).map(job => job.id));
  return new Set([
    ...snapshot.approvals.filter(item => visible.has(item.jobId)).map(item => item.jobId),
    ...snapshot.jobs.filter(job => !job.archived && job.state === "needs_attention" && !job.autoRecovery).map(job => job.id),
  ]);
}

export function workspaceSummary(snapshot: Pick<Snapshot, "jobs" | "approvals">) {
  const jobs = snapshot.jobs.filter(job => !job.archived);
  return {
    active: jobs.filter(workspaceActive).length,
    attention: workspaceAttention(snapshot).size,
    recovering: jobs.filter(job => !!job.autoRecovery).length,
    completed: jobs.filter(job => job.state === "completed").length,
    total: jobs.length,
  };
}

export interface WorkspaceProject {
  key: string;
  cwd: string;
  title: string;
  pinned: boolean;
  registered: boolean;
  jobs: Job[];
  attention: number;
  active: number;
  updatedAt: number;
}

export function workspaceProjects(snapshot: Pick<Snapshot, "jobs" | "approvals" | "platform">, projects: Project[]): WorkspaceProject[] {
  const groups = new Map<string, WorkspaceProject>();
  const attention = workspaceAttention(snapshot);
  const add = (cwd: string, name?: string, pinned = false, registered = false) => {
    const key = projectKey(cwd, snapshot.platform);
    let group = groups.get(key);
    if (!group) {
      group = { key, cwd, title: name || cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd,
        pinned, registered, jobs: [], attention: 0, active: 0, updatedAt: 0 };
      groups.set(key, group);
    }
    return group;
  };
  for (const project of projects) add(project.cwd, project.name, project.pinned, true);
  for (const job of snapshot.jobs) {
    if (job.archived) continue;
    const group = add(job.projectCwd || job.cwd);
    group.jobs.push(job);
    group.updatedAt = Math.max(group.updatedAt, Number.isFinite(job.updatedAt) ? job.updatedAt : 0);
    if (attention.has(job.id)) group.attention++;
    if (workspaceActive(job)) group.active++;
  }
  for (const group of groups.values()) group.jobs.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  return [...groups.values()].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.attention - a.attention || b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
}

export function recentWorkspaceJobs(jobs: Job[], limit = 8): Job[] {
  return jobs.filter(job => !job.archived)
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
    .slice(0, Math.max(0, Math.min(50, limit)));
}

export interface WorkspaceReadinessStep {
  id: "cli" | "accounts" | "project" | "chat";
  label: string;
  detail: string;
  complete: boolean;
  attention: boolean;
}

export function workspaceReadiness(snapshot: Pick<Snapshot, "accounts" | "jobs">, projects: Project[], cli?: CliSetupState): WorkspaceReadinessStep[] {
  const readyAccounts = snapshot.accounts.filter(account => account.enabled && account.status === "ready").length;
  const enabledAccounts = snapshot.accounts.filter(account => account.enabled).length;
  return [
    { id: "cli", label: "准备运行环境", detail: cli?.phase === "ready" ? "CLI 已完成验证" : cli?.phase === "error" ? "检查 CLI 安装或路径" : "正在核实 CLI 状态", complete: cli?.phase === "ready", attention: cli?.phase === "error" },
    { id: "accounts", label: "连接可用账户", detail: readyAccounts ? "已有账户可用于任务" : enabledAccounts ? "账户仍需核实额度或重新登录" : "添加你有权使用的账户", complete: readyAccounts > 0, attention: enabledAccounts > 0 && readyAccounts === 0 },
    { id: "project", label: "选择工作目录", detail: projects.length ? "项目已添加到工作台" : "指定成果和代码的存放位置", complete: projects.length > 0, attention: false },
    { id: "chat", label: "开始第一段会话", detail: "先填写目标，确认模型与权限后再发送", complete: snapshot.jobs.some(job => !job.historySource && !job.agentOrigin), attention: false },
  ];
}

export function resolveWorkspaceSet(ids: string[], jobs: Job[]) {
  const available = new Map(jobs.map(job => [job.id, job]));
  const resolved: Job[] = [], missing: string[] = [];
  for (const id of [...new Set(ids)].slice(0, 50)) {
    const job = available.get(id);
    if (job) resolved.push(job);
    else missing.push(id);
  }
  return { jobs: resolved, missing };
}
