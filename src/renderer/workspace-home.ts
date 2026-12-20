import { projectKey } from "../shared/dispatch";
import type { Approval, Job } from "../shared/types";
export const projectShortName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd;
export function homeJobs(jobs: Job[], approvals: Approval[]) {
  const visible = jobs.filter(j => !j.archived && !j.historySource?.issue);
  const pending = new Set(approvals.filter(a => !a.responsePending).map(a => a.jobId));
  const recent = [...visible].sort((a,b) => b.updatedAt - a.updatedAt);
  const active = recent.filter(j => !!j.autoRecovery || ["running", "preparing", "queued", "waiting", "rotating", "watching", "pausing"].includes(j.state));
  const attention = recent.filter(j => pending.has(j.id) || (j.state === "needs_attention" && !j.autoRecovery));
  return {recent, active, attention};
}

export function homeProjects(
  recent: Job[], projects: { cwd: string; name?: string }[], cwd: string, platform: string, query: string,
) {
  const byPath = new Map<string, { cwd: string; name?: string }>();
  const add = (project: { cwd: string; name?: string }) => {
    if (project.cwd) byPath.set(projectKey(project.cwd, platform), project);
  };
  // Reserve the first position for the chosen project, even outside the recent six.
  add({cwd});
  for (const job of recent) add({cwd: job.projectCwd || job.cwd});
  for (const project of projects) add(project);
  const filter = query.trim().toLocaleLowerCase();
  return [...byPath.values()].filter(project => !filter ||
    `${project.name || ""} ${project.cwd}`.toLocaleLowerCase().includes(filter));
}
