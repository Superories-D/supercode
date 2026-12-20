import type { ConsistencyObservation, ConsistencyReference, ConsistencySource } from "../shared/windows-consistency";
import type { WindowsWorkbenchView } from "../shared/windows-workbench";
import type { ContextView } from "../shared/windows-context";
import type { PlaybookState } from "../shared/windows-playbooks";
import type { RoutineView } from "../shared/windows-routines";
import type { WorkActionsView } from "../shared/windows-work-actions";
import type { WorkBatchesView } from "../shared/windows-work-batches";
import type { ProjectBudgetsView } from "../shared/windows-project-budgets";
import type { ContinuityView } from "../shared/windows-continuity";
import type { WindowsDeliveriesView } from "../shared/windows-deliveries";
import type { WindowsMilestonesView } from "../shared/windows-milestones";
import type { VerificationView } from "../shared/windows-verification";
import type { BlueprintsView } from "../shared/windows-blueprints";
import type { WindowsMigrationView } from "../shared/windows-migration";
import type { WindowsStorageView } from "../shared/windows-storage";
import type { FeedbackView } from "../shared/windows-feedback";
import type { Job } from "../shared/types";
export function windowsConsistencySources(options: {
  workbench: () => Promise<WindowsWorkbenchView>; context: () => Promise<ContextView>; playbooks: () => Promise<PlaybookState & { issue?: string }>;
  routines: () => Promise<RoutineView>; actions: () => Promise<WorkActionsView>; batches: () => Promise<WorkBatchesView>; budgets: () => Promise<ProjectBudgetsView>;
  continuity: () => Promise<ContinuityView>; deliveries: () => Promise<WindowsDeliveriesView>; milestones: () => Promise<WindowsMilestonesView>;
  verification: () => Promise<VerificationView>; jobs: () => Job[];
  blueprints?: () => Promise<BlueprintsView>; migration?: () => Promise<WindowsMigrationView>; storage?: () => Promise<WindowsStorageView>; feedback?: () => Promise<FeedbackView>;
}): ConsistencySource[] {
  const observed = (revision?: number): ConsistencyObservation => ({ revision, records: [], references: [], issues: [] });
  const check = (value: { issue?: string }) => { if (value.issue) throw Error(value.issue); };
  const ref = (value: ConsistencyObservation, from: string, domain: string, key: string, label: string, required = true, projectId?: string, itemId?: string, runId?: string) => value.references.push({ from, to: { domain, key }, required, projectId, label, ...(projectId && itemId ? { location: { projectId, itemId, runId, tab: runId ? "review" : "brief" } } : {}) } as ConsistencyReference);
  const sources: ConsistencySource[] = [
    { id: "workbench", label: "目标、阶段与固定运行", read: async () => {
      const source = await options.workbench(); check(source); const value = observed(source.revision); value.records = source.projects.map(project => `project/${project.id}`);
      for (const item of source.items) { const key = `work/${item.id}`; value.records.push(key); ref(value, key, "workbench", `project/${item.projectId}`, "目标所属项目", true, item.projectId, item.id); for (const pack of item.contextPackIds) ref(value, key, "context", `pack/${pack}`, "当前计划的资料包", !item.archivedAt, item.projectId, item.id);
        for (const run of item.runs) { const runKey = `run/${run.id}`; value.records.push(runKey); for (const job of run.jobs) ref(value, runKey, "jobs", `job/${job.jobId}`, "固定运行的任务身份", true, item.projectId, item.id, run.id); for (const pack of run.frozen.context.ids) ref(value, runKey, "context", `pack/${pack}`, "历史运行资料来源", false, item.projectId, item.id, run.id); }
        for (const review of item.reviews) { const reviewKey = `review/${review.id}`; value.records.push(reviewKey); for (const proof of review.verificationEvidence) ref(value, reviewKey, "verification", `verification/${proof.id}`, "接受决定的程序证据", true, item.projectId, item.id, review.runId); }
      } return value;
    } },
    { id: "jobs", label: "实际任务与工作域归属", read: async () => { const value = observed(), jobs = options.jobs(); value.records = jobs.map(job => `job/${job.id}`); for (const job of jobs) if (job.windowsPlan) { ref(value, `job/${job.id}`, "workbench", `work/${job.windowsPlan.workItemId}`, "任务所属工作目标"); ref(value, `job/${job.id}`, "workbench", `run/${job.windowsPlan.runId}`, "任务所属固定运行"); } return value; } },
    { id: "context", label: "明确保存的资料与知识", read: async () => { const source = await options.context(); check(source); const value = observed(source.revision); for (const pack of source.packs) { value.records.push(`pack/${pack.id}`); ref(value, `pack/${pack.id}`, "workbench", `project/${pack.projectId}`, "资料所属项目", false, pack.projectId); } for (const note of source.notes) { value.records.push(`note/${note.id}`); ref(value, `note/${note.id}`, "workbench", `project/${note.projectId}`, "知识所属项目", false, note.projectId, note.workId); if (note.workId) ref(value, `note/${note.id}`, "workbench", `work/${note.workId}`, "知识关联目标", false, note.projectId, note.workId); for (const linked of note.sources) ref(value, `note/${note.id}`, "jobs", `job/${linked.jobId}`, "知识记录的原任务来源", false, note.projectId, note.workId); } return value; } },
    { id: "playbooks", label: "规程与目标创建回执", read: async () => { const source = await options.playbooks(); check(source); const value = observed(source.revision); value.records = source.items.flatMap(book => [`playbook/${book.id}`, ...book.versions.map(version => `version/${book.id}/${version.version}`)]); for (const intent of source.intents) { value.records.push(`intent/${intent.id}`); ref(value, `intent/${intent.id}`, "playbooks", `version/${intent.playbookId}/${intent.version}`, "固定规程版本"); if (intent.itemId) ref(value, `intent/${intent.id}`, "workbench", `work/${intent.itemId}`, "规程创建的目标", true, intent.projectId, intent.itemId); if (intent.state === "pending") value.issues!.push("存在未完成核对的规程创建请求，请在工作规程中检查原回执。"); } return value; } },
    { id: "routines", label: "周期工作与发生身份", read: async () => { const source = await options.routines(); check(source); const value = observed(source.revision); for (const routine of source.routines) { value.records.push(`routine/${routine.id}`); for (const version of routine.versions) { value.records.push(`version/${routine.id}/${version.version}`); ref(value, `version/${routine.id}/${version.version}`, "playbooks", `version/${version.input.playbookId}/${version.input.playbookVersion}`, "周期工作的固定规程", false, version.input.projectId); } } for (const occurrence of source.occurrences) { const key = `occurrence/${occurrence.id}`; value.records.push(key); ref(value, key, "routines", `version/${occurrence.routineId}/${occurrence.configurationVersion}`, "发生身份的固定配置"); if (occurrence.workId) ref(value, key, "workbench", `work/${occurrence.workId}`, "周期工作创建的目标", true); if (occurrence.runId) ref(value, key, "workbench", `run/${occurrence.runId}`, "周期工作准备的运行", true); if (occurrence.phase === "attention") value.issues!.push("周期工作存在需要核对的发生记录，请读取原目标后处理。"); } return value; } },
    { id: "actions", label: "承接、返工与项目结项", read: async () => { const source = await options.actions(); check(source); const value = observed(source.revision); value.records = source.intents.map(intent => `action/${intent.id}`); for (const intent of source.intents) { ref(value, `action/${intent.id}`, "workbench", `project/${intent.source.projectId}`, "工作动作所属项目", true, intent.source.projectId); if (intent.itemId) ref(value, `action/${intent.id}`, "workbench", `work/${intent.itemId}`, "工作动作的结果目标", true, intent.source.projectId, intent.itemId); } for (const handoff of source.handoffs) { value.records.push(`closure/${handoff.id}`); ref(value, `closure/${handoff.id}`, "workbench", `project/${handoff.projectId}`, "结项决定所属项目", true, handoff.projectId); } return value; } },
    { id: "batches", label: "批次成员与准备结果", read: async () => { const source = await options.batches(); check(source); const value = observed(source.revision); for (const batch of source.batches) { value.records.push(`batch/${batch.id}`); for (const member of batch.members) { ref(value, `batch/${batch.id}`, "workbench", `work/${member.workId}`, "固定批次目标", true, batch.projectId, member.workId); if (member.resultRunId) ref(value, `batch/${batch.id}`, "workbench", `run/${member.resultRunId}`, "批次结果运行", true, batch.projectId, member.workId, member.resultRunId); } } return value; } },
    { id: "budgets", label: "执行容量与用量归属", read: async () => { const source = await options.budgets(); check(source); const value = observed(source.revision); value.records = source.periods.map(period => `period/${period.id}`); for (const policy of source.policies) { value.records.push(`policy/${policy.projectId}`); ref(value, `policy/${policy.projectId}`, "workbench", `project/${policy.projectId}`, "预算规则所属项目", true, policy.projectId); } for (const attempt of source.attempts) { value.records.push(`attempt/${attempt.id}`); ref(value, `attempt/${attempt.id}`, "budgets", `period/${attempt.periodId}`, "启动记录所属计量周期"); ref(value, `attempt/${attempt.id}`, "jobs", `job/${attempt.jobId}`, "启动记录的实际任务", false); } return value; } },
    { id: "continuity", label: "工作交接、决策与知识发布", read: async () => { const source = await options.continuity(); check(source); const value = observed(source.revision); for (const record of source.handoffs) { value.records.push(`handoff/${record.id}`); ref(value, `handoff/${record.id}`, "workbench", `work/${record.itemId}`, "交接的原工作目标", false, record.projectId, record.itemId); } for (const record of source.decisions) { value.records.push(`decision/${record.id}`); for (const work of record.content.affectedItemIds) ref(value, `decision/${record.id}`, "workbench", `work/${work}`, "决策影响的目标", false, record.content.projectId, work); } for (const publication of source.publications) { value.records.push(`publication/${publication.id}`); if (publication.noteId) ref(value, `publication/${publication.id}`, "context", `note/${publication.noteId}`, "明确发布的知识记录", true); } return value; } },
    { id: "verification", label: "程序验收记录与原运行", read: async () => { const source = await options.verification(); if (!source.available || source.issues.length) throw Error(source.issues.join("\n") || "程序验收记录尚不可读取"); const value = observed(); value.records = source.runs.map(run => `verification/${run.id}`); for (const run of source.runs) { if (run.association) { ref(value, `verification/${run.id}`, "workbench", `work/${run.association.workId}`, "程序验收关联的目标", false); if (run.association.runId) ref(value, `verification/${run.id}`, "workbench", `run/${run.association.runId}`, "程序验收关联的运行", false); } if (run.status === "recoveryRequired") value.issues!.push("程序验收仍有进程域需要恢复确认。"); } return value; } },
    { id: "deliveries", label: "交付版本与接受来源", read: async () => { const source = await options.deliveries(); check(source); const value = observed(source.revision); for (const entry of source.entries) { value.records.push(`delivery/${entry.id}`); ref(value, `delivery/${entry.id}`, "workbench", `run/${entry.runId}`, "交付版本的接受来源", false, entry.projectId, entry.workId, entry.runId); } return value; } },
    { id: "milestones", label: "里程碑固定成员与交付版本", read: async () => { const source = await options.milestones(); check(source); check(source.packages); const value = observed(source.revision); for (const plan of source.plans) { value.records.push(`milestone/${plan.id}`); for (const work of plan.targetWorkIds) ref(value, `milestone/${plan.id}`, "workbench", `work/${work}`, "里程碑目标成员", true, plan.projectId, work); for (const pin of plan.pins) ref(value, `milestone/${plan.id}`, "deliveries", `delivery/${pin.deliveryId}`, "里程碑选择的交付版本", true, plan.projectId, pin.workId); } for (const entry of source.packages.entries) value.records.push(`release/${entry.id}`); return value; } },
  ];
  if (options.blueprints) sources.push({ id: "blueprints", label: "项目起步方案与创建意图", read: async () => {
    const source = await options.blueprints!(); check(source); const value = observed(source.revision);
    for (const intent of source.intents) { const key = `blueprint/${intent.id}`; value.records.push(key); ref(value, key, "workbench", `project/${intent.preview.input.projectId}`, "起步方案所属项目", true, intent.preview.input.projectId);
      if (intent.itemId) ref(value, key, "workbench", `work/${intent.itemId}`, "起步方案创建的目标", true, intent.preview.input.projectId, intent.itemId);
      if (["pending", "attention"].includes(intent.state)) value.issues!.push("起步方案仍有需要核对的创建请求，请检查原始回执。");
    } return value;
  } });
  if (options.migration) sources.push({ id: "migration", label: "项目迁移与恢复身份", read: async () => {
    const source = await options.migration!(); check(source); check(source.packages); const value = observed(source.revision); value.records = source.packages.entries.map(entry => `backup/${entry.id}`);
    for (const record of source.imports) { const key = `restore/${record.requestId}`; value.records.push(key);
      if (record.state === "ready") { ref(value, key, "workbench", `project/${record.projectId}`, "已恢复的项目身份", true, record.projectId); for (const item of record.plan.items) ref(value, key, "workbench", `work/${item.id}`, "已恢复的目标草稿", true, record.projectId, item.id); }
      else value.issues!.push("项目恢复仍有未发布的目标，请从原回执继续处理。");
    } return value;
  } });
  if (options.storage) sources.push({ id: "storage", label: "空间隔离与清理回执", read: async () => {
    const source = await options.storage!(); check(source); const value = observed(source.revision); value.records = source.receipts.map(receipt => `storage/${receipt.id}`);
    if (source.receipts.some(receipt => ["moving", "restoring", "purging", "blocked"].includes(receipt.state))) value.issues!.push("空间管理存在待核对操作，请在原隔离回执中检查文件位置。");
    return value;
  } });
  if (options.feedback) sources.push({ id: "feedback", label: "外部审阅意见与裁决", read: async () => {
    const source = await options.feedback!(); check(source); check(source.packages); const value = observed(source.revision);
    value.records = source.packages.entries.map(entry => `package/${entry.id}`);
    for (const response of source.responses) { const key = `response/${response.id}`; value.records.push(key); ref(value, key, "feedback", `package/${response.packageId}`, "反馈所属的固定审阅包", true, response.projectId, response.workId, response.runId); ref(value, key, "workbench", `run/${response.runId}`, "外部审阅对应的原运行", false, response.projectId, response.workId, response.runId); }
    for (const decision of source.decisions) { const key = `decision/${decision.id}`; value.records.push(key); ref(value, key, "feedback", `response/${decision.responseId}`, "裁决对应的原始反馈"); }
    return value;
  } });
  return sources;
}
