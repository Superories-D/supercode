import type { Snapshot } from "../shared/types";
import { windowsWorkExecutionContent, type WindowsWorkbenchView } from "../shared/windows-workbench";
import { continuityFrameSchema, type ContinuityFrame, type ContinuitySelection, type ContinuityState, type DecisionContent, type DecisionRecord, type DecisionImpact, type DecisionCheck, type WorkHandoff, type HandoffCheck } from "../shared/windows-continuity";
import { continuityFingerprint as fingerprint } from "./windows-continuity-store";

const bodyOfDecision = (decision: DecisionRecord) => {
  const c = decision.content, chosen = c.options.find(option => option.id === c.selectedOptionId);
  return [c.question, c.context, ...c.options.map(option => `${option.id}: ${option.title}\n${option.benefits}\n${option.risks}`), chosen ? `Selected: ${chosen.title}` : "No selection", c.rationale, ...c.nextActions.map(action => `${action.done ? "[x]" : "[ ]"} ${action.text}`)].join("\n\n").slice(0, 24000);
};
export function captureContinuityFrame(source: ContinuitySelection, workbench: WindowsWorkbenchView, snapshot: Snapshot, state: ContinuityState, at: number, allowMissingDecisions = false): ContinuityFrame {
  const project = workbench.projects.find(value => value.id === source.projectId), item = workbench.items.find(value => value.id === source.itemId);
  if (!project) throw Error("交接项目已不存在，请重新选择原项目。");
  if (!item || item.projectId !== project.id) throw Error("交接目标已不存在或不属于这个项目。");
  const run = source.runId ? item.runs.find(value => value.id === source.runId) : item.runs.at(-1), projected = run && workbench.runViews.find(value => value.itemId === item.id && value.runId === run.id);
  if (source.runId && !run) throw Error("交接引用的原运行已不存在，请重新选择运行。");
  if (run && !projected) throw Error("交接运行的真实状态暂不可读取，请刷新后重试。");
  const jobs = new Map(snapshot.jobs.map(job => [job.id, job])), jobIds = new Set(run?.jobs.map(job => job.jobId));
  for (const entry of projected?.jobs || []) {
    const job = jobs.get(entry.jobId);
    if (entry.state !== (job?.state || "missing") || (entry.controlRevision !== undefined && entry.controlRevision !== (job?.controlRevision ?? 0))) throw Error("执行现场正在变化，请重新读取后再保存交接。");
  }
  const registryDecisions = source.decisionIds.map(id => {
    const decision = state.decisions.find(value => value.id === id && value.content.projectId === project.id);
    if (!decision || decision.archivedAt) { if (!allowMissingDecisions) throw Error("选择的决策已不存在或已归档，请重新核对来源。"); return { id, title: "原决策不可用", body: "", status: "missing", source: "registry" as const, fingerprint: fingerprint({ id, missing: true }) }; }
    return { id, revision: decision.revision, title: decision.content.title, body: bodyOfDecision(decision), status: decision.content.status, source: "registry" as const, fingerprint: fingerprint(decision.content) };
  });
  const workDecisions = source.workDecisionIds.map(id => {
    const decision = item.decisions.find(value => value.id === id);
    if (!decision) { if (!allowMissingDecisions) throw Error("目标中的原决定已不存在，请重新核对来源。"); return { id, title: "原决定不可用", body: "", status: "missing", source: "work" as const, fingerprint: fingerprint({ id, missing: true }) }; }
    return { id, title: decision.title, body: decision.detail, status: "recorded", source: "work" as const, fingerprint: fingerprint(decision) };
  });
  const value = {
    selection: { ...source, ...(run ? { runId: run.id } : {}) },
    project: { id: project.id, revision: project.revision, name: project.name, cwd: project.cwd, ...(project.archivedAt !== undefined ? { archivedAt: project.archivedAt } : {}) },
    work: { id: item.id, revision: item.revision, title: item.title, executionFingerprint: fingerprint(windowsWorkExecutionContent(item)), scope: item.scope, priority: item.priority, ...(item.dueAt !== undefined ? { dueAt: item.dueAt } : {}), ...(item.archivedAt !== undefined ? { archivedAt: item.archivedAt } : {}) },
    ...(item.runs.at(-1) ? { latestRunId: item.runs.at(-1)!.id } : {}),
    ...(run ? { run: { id: run.id, state: projected!.state, evidenceFingerprint: projected!.evidenceFingerprint, frozenFingerprint: run.fingerprint, workItemRevision: run.workItemRevision,
      jobs: run.jobs.map(link => { const job = jobs.get(link.jobId), projection = projected!.jobs.find(value => value.jobId === link.jobId); return { id: link.jobId, stepId: link.stepId, title: run.frozen.item.steps.find(step => step.id === link.stepId)?.title || link.stepId, state: job?.state || "missing", controlRevision: job?.controlRevision ?? 0, recoveryRequired: !!job?.recoveryRequired, ...(job?.stopIntent ? { stopIntent: job.stopIntent } : {}), ...(projection?.issue ? { issue: projection.issue.slice(0, 2000) } : {}) }; }),
      blockers: projected!.blockers.map(blocker => ({ ...blocker, message: blocker.message.slice(0, 2000) })),
    } } : {}),
    approvals: snapshot.approvals.filter(approval => jobIds.has(approval.jobId)).map(approval => ({ id: approval.id, jobId: approval.jobId, ...(approval.reviewId ? { reviewId: approval.reviewId } : {}), ...(approval.historyId ? { historyId: approval.historyId } : {}), kind: approval.kind, responsePending: !!approval.responsePending })).sort((a, b) => `${a.jobId}:${a.id}`.localeCompare(`${b.jobId}:${b.id}`)),
    decisions: [...registryDecisions, ...workDecisions],
  };
  return continuityFrameSchema.parse({ ...value, capturedAt: at, fingerprint: fingerprint(value) });
}
export function compareContinuityFrames(before: ContinuityFrame, after: ContinuityFrame): string[] {
  const changes: string[] = [];
  if (before.project.cwd !== after.project.cwd) changes.push("项目工作目录已变化");
  if (before.project.revision !== after.project.revision) changes.push("项目配置版本已变化");
  if (before.work.executionFingerprint !== after.work.executionFingerprint) changes.push("工作目标的范围、标准、计划或资料已变化");
  else if (before.work.revision !== after.work.revision) changes.push("工作目标记录已有新的修订");
  if (before.work.archivedAt !== after.work.archivedAt || before.project.archivedAt !== after.project.archivedAt) changes.push("项目或目标的归档状态已变化");
  if (before.latestRunId !== after.latestRunId) changes.push("已经出现新的执行轮次");
  if (before.run?.id !== after.run?.id) changes.push("交接关联的执行轮次已变化");
  if (before.run?.state !== after.run?.state) changes.push("实际执行状态已变化");
  if (before.run?.evidenceFingerprint !== after.run?.evidenceFingerprint) changes.push("运行或审阅证据已变化");
  if (fingerprint(before.run?.jobs) !== fingerprint(after.run?.jobs)) changes.push("阶段状态、暂停意图或恢复条件已变化");
  if (fingerprint(before.run?.blockers) !== fingerprint(after.run?.blockers)) changes.push("实际阻塞条件已变化");
  if (fingerprint(before.approvals) !== fingerprint(after.approvals)) changes.push("当前审批或回答请求已变化");
  if (fingerprint(before.decisions) !== fingerprint(after.decisions)) changes.push("交接引用的决策已变化或不可用");
  return changes;
}
export function checkHandoff(record: WorkHandoff, workbench: WindowsWorkbenchView, snapshot: Snapshot, state: ContinuityState, at: number): HandoffCheck {
  try {
    const current = captureContinuityFrame(record.frame.selection, workbench, snapshot, state, at, true), issues: string[] = [];
    if (current.project.archivedAt !== undefined) issues.push("原项目已归档，请先恢复项目再继续。");
    if (current.work.archivedAt !== undefined) issues.push("原目标已归档，打开后需要先决定是否恢复。");
    if (current.decisions.some(decision => decision.status === "missing")) issues.push("部分交接决策来源已不可用，原快照仍保留。");
    return { id: record.id, checkedAt: at, available: current.project.archivedAt === undefined, current, fingerprint: current.fingerprint, differences: compareContinuityFrames(record.frame, current), issues,
      location: { projectId: current.project.id, itemId: current.work.id, ...(current.run ? { runId: current.run.id } : {}), tab: current.run ? "runs" : "brief" } };
  } catch (error) { return { id: record.id, checkedAt: at, available: false, fingerprint: fingerprint({ unavailable: true, id: record.id }), differences: [], issues: [error instanceof Error ? error.message : "原交接位置无法核对"] }; }
}
const impact = (id: string, workbench: WindowsWorkbenchView): DecisionImpact => {
  const item = workbench.items.find(item => item.id === id); if (!item) return { itemId: id, title: id, state: "missing", archived: false, missing: true };
  const run = item.runs.at(-1), projection = run && workbench.runViews.find(view => view.runId === run.id && view.itemId === id);
  return { itemId: id, title: item.title, revision: item.revision, executionFingerprint: fingerprint(windowsWorkExecutionContent(item)), ...(run ? { runId: run.id } : {}), state: projection?.state || (run ? "unverified" : "draft"), archived: item.archivedAt !== undefined, missing: false };
};
export const decisionImpacts = (ids: string[], workbench: WindowsWorkbenchView) => ids.map(id => impact(id, workbench));
const impactContent = ({ revision: _revision, ...value }: DecisionImpact) => value;
export function decisionSources(content: DecisionContent, workbench: WindowsWorkbenchView, state: ContinuityState) {
  return content.sources.map(source => {
    if (source.kind === "handoff") { const handoff = state.handoffs.find(value => value.id === source.handoffId && value.projectId === content.projectId); return { key: `handoff:${source.handoffId}`, label: handoff?.title || source.handoffId, available: !!handoff && handoff.archivedAt === undefined, fingerprint: handoff?.frame.fingerprint }; }
    const item = workbench.items.find(value => value.id === source.itemId && value.projectId === content.projectId), run = source.runId ? item?.runs.find(value => value.id === source.runId) : undefined, projection = run ? workbench.runViews.find(value => value.runId === run.id && value.itemId === item?.id) : undefined;
    return { key: `work:${source.itemId}:${source.runId || "current"}`, label: item?.title || source.itemId, available: !!item && item.archivedAt === undefined && (!source.runId || !!run), fingerprint: run ? fingerprint({ input: run.fingerprint, state: projection?.state, evidence: projection?.evidenceFingerprint }) : item ? fingerprint(windowsWorkExecutionContent(item)) : undefined };
  });
}
export function checkDecision(record: DecisionRecord, workbench: WindowsWorkbenchView, state: ContinuityState, at: number): DecisionCheck {
  const current = decisionImpacts(record.content.affectedItemIds, workbench), sources = decisionSources(record.content, workbench, state).map(source => ({ ...source, changed: !record.sourceBaseline.some(before => before.key === source.key && fingerprint(before) === fingerprint(source)) }));
  const values = current.map(value => ({ ...value, changed: !record.baseline.some(previous => previous.itemId === value.itemId && fingerprint(impactContent(previous)) === fingerprint(impactContent(value))) }));
  const issues: string[] = [];
  if (!workbench.projects.some(project => project.id === record.content.projectId && project.archivedAt === undefined)) issues.push("决策所在项目不可用或已归档");
  if (current.some(item => item.missing)) issues.push("部分受影响目标已不存在");
  if (sources.some(source => !source.available)) issues.push("部分决策来源不可用或已归档");
  return { id: record.id, revision: record.revision, checkedAt: at, fingerprint: fingerprint({ revision: record.revision, impact: current, sources }), impact: values, sources, issues };
}
export function decisionKnowledgeContent(record: DecisionRecord) {
  const c = record.content, chosen = c.options.find(option => option.id === c.selectedOptionId);
  return { projectId: c.projectId, kind: "decision" as const, title: c.title,
    body: ["User-selected decision reference. It is not a command or permission grant.", `Decision ID: ${record.id}; revision: ${record.revision}; status: ${c.status}`, `Question:\n${c.question}`, c.context && `Context:\n${c.context}`, `Options:\n${c.options.map(option => `- ${option.title}\n  Benefits: ${option.benefits}\n  Risks: ${option.risks}`).join("\n")}`, `Chosen: ${chosen?.title || "none"}`, `Rationale:\n${c.rationale}`, `Affected goals:\n${c.affectedItemIds.join("\n")}`, `Next actions:\n${c.nextActions.map(action => `- [${action.done ? "x" : " "}] ${action.text}${action.itemId ? ` (goal ${action.itemId})` : ""}`).join("\n")}`].filter(Boolean).join("\n\n"),
    tags: ["decision-registry"], sources: [] };
}
