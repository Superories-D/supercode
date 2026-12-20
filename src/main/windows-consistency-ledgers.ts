import { createHash } from "node:crypto";
import type { ConsistencyLedger } from "../shared/windows-consistency";
import { baselineStateSchema } from "../shared/windows-baselines";
import { traceStateSchema } from "../shared/windows-traceability";
import { runComparisonsStateSchema } from "../shared/windows-run-comparisons";
import { evidenceSearchStateSchema } from "../shared/windows-evidence-search";
import { windowsWorkviewsStateSchema } from "../shared/windows-workviews";
import { workbenchFingerprint as hash } from "./windows-workbench-store";
import { validateWorkbenchState } from "./windows-workbench-store";
import { contextStateSchema } from "../shared/windows-context";
import { playbookStateSchema } from "../shared/windows-playbooks";
import { routineStateSchema } from "../shared/windows-routines";
import { workActionsStateSchema } from "../shared/windows-work-actions";
import { workBatchesStateSchema } from "../shared/windows-work-batches";
import { projectBudgetsStateSchema } from "../shared/windows-project-budgets";
import { continuityStateSchema } from "../shared/windows-continuity";
import { windowsDeliveryStateSchema } from "../shared/windows-deliveries";
import { milestoneStateSchema } from "../shared/windows-milestones";
import { blueprintStateSchema } from "../shared/windows-blueprints";
import { migrationStateSchema } from "../shared/windows-migration";
import { storageStateSchema } from "../shared/windows-storage";
import { feedbackStateSchema } from "../shared/windows-feedback";
const unique = (values: string[]) => { if (new Set(values).size !== values.length) throw Error("恢复候选中存在重复身份"); };
/** Only observational records and personal navigation can be repaired here.
 * Task identities, process ownership, budgets, schedules, credentials and
 * cross-store execution receipts must never be rolled back by this mechanism. */
export function windowsConsistencyLedgers(): ConsistencyLedger[] { return [
  { id: "workbench", label: "工作目标与运行身份", file: "windows-workbench/state.json", backup: "windows-workbench/state.previous.json", maxBytes: 64 * 1024 * 1024, validate(value) { const state = validateWorkbenchState(value); return { revision: state.revision, records: state.items.length + state.projects.length + state.items.reduce((count, item) => count + item.runs.length, 0) }; } },
  { id: "context", label: "资料包与项目知识", file: "windows-context.json", backup: "windows-context.json.previous", maxBytes: 24 * 1024 * 1024, validate(value) { const state = contextStateSchema.parse(value); unique(state.notes.map(note => note.id)); unique(state.packs.map(pack => pack.id)); for (const pack of state.packs) { if (createHash("sha256").update(JSON.stringify({ projectId: pack.projectId, title: pack.title, files: pack.files, notes: pack.notes })).digest("hex") !== pack.fingerprint) throw Error("资料包完整指纹校验失败"); } return { revision: state.revision, records: state.notes.length + state.packs.length }; } },
  { id: "playbooks", label: "规程版本与创建回执", file: "windows-playbooks.json", backup: "windows-playbooks.json.previous", maxBytes: 24 * 1024 * 1024, validate(value) { const state = playbookStateSchema.parse(value); return { revision: state.revision, records: state.items.length + state.intents.length }; } },
  { id: "routines", label: "周期工作与发生身份", file: "windows-routines.json", backup: "windows-routines.json.previous", maxBytes: 32 * 1024 * 1024, validate(value) { const state = routineStateSchema.parse(value); return { revision: state.revision, records: state.routines.length + state.occurrences.length }; } },
  { id: "actions", label: "工作动作与结项记录", file: "windows-work-actions.json", backup: "windows-work-actions.json.previous", maxBytes: 32 * 1024 * 1024, validate(value) { const state = workActionsStateSchema.parse(value); return { revision: state.revision, records: state.intents.length }; } },
  { id: "batches", label: "工作批次与固定命令", file: "windows-work-batches.json", backup: "windows-work-batches.json.previous", maxBytes: 32 * 1024 * 1024, validate(value) { const state = workBatchesStateSchema.parse(value); return { revision: state.revision, records: state.batches.length }; } },
  { id: "budgets", label: "项目预算与启动账本", file: "windows-project-budgets.json", backup: "windows-project-budgets.json.previous", maxBytes: 32 * 1024 * 1024, validate(value) { const state = projectBudgetsStateSchema.parse(value); return { revision: state.revision, records: state.policies.length + state.attempts.length }; } },
  { id: "continuity", label: "交接与决策记录", file: "windows-continuity.json", backup: "windows-continuity.previous.json", maxBytes: 32 * 1024 * 1024, validate(value) { const state = continuityStateSchema.parse(value); return { revision: state.revision, records: state.handoffs.length + state.decisions.length }; } },
  { id: "deliveries", label: "封存交付身份", file: "windows-deliveries/index.json", backup: "windows-deliveries/index.json.previous", maxBytes: 24 * 1024 * 1024, validate(value) { const state = windowsDeliveryStateSchema.parse(value); return { revision: state.revision, records: state.entries.length }; } },
  { id: "milestones", label: "里程碑发布计划", file: "windows-milestones.json", backup: "windows-milestones.json.previous", maxBytes: 16 * 1024 * 1024, validate(value) { const state = milestoneStateSchema.parse(value); return { revision: state.revision, records: state.plans.length }; } },
  { id: "blueprints", label: "项目起步方案与创建意图", file: "windows-blueprints.json", backup: "windows-blueprints.json.previous", maxBytes: 32 * 1024 * 1024, validate(value) { const state = blueprintStateSchema.parse(value); unique(state.intents.map(intent => intent.id)); unique(state.receipts.map(receipt => receipt.requestId)); return { revision: state.revision, records: state.intents.length }; } },
  { id: "migration", label: "项目迁移与恢复身份", file: "windows-project-imports/index.json", backup: "windows-project-imports/index.json.previous", maxBytes: 64 * 1024 * 1024, validate(value) { const state = migrationStateSchema.parse(value); return { revision: state.revision, records: state.imports.length }; } },
  { id: "storage", label: "空间隔离与清理回执", file: "windows-storage/index.json", backup: "windows-storage/index.json.previous", maxBytes: 32 * 1024 * 1024, validate(value) { const state = storageStateSchema.parse(value); return { revision: state.revision, records: state.receipts.length }; } },
  { id: "feedback", label: "外部审阅意见与裁决", file: "windows-feedback.json", backup: "windows-feedback.json.previous", maxBytes: 32 * 1024 * 1024, validate(value) { const state = feedbackStateSchema.parse(value); unique(state.responses.map(response => response.id)); unique(state.decisions.map(decision => decision.id)); unique(state.receipts.map(receipt => receipt.requestId)); return { revision: state.revision, records: state.responses.length + state.decisions.length }; } },
  { id: "baselines", label: "工作区文件基线", file: "windows-baselines.json", backup: "windows-baselines.json.previous", repairAllowed: true, maxBytes: 64 * 1024 * 1024, validate(value) {
    const state = baselineStateSchema.parse(value); unique(state.baselines.map(value => value.id)); unique(state.decisions.map(value => value.id)); unique(state.receipts.map(value => value.requestId));
    for (const baseline of state.baselines) { const { fingerprint, archivedAt: _, ...body } = baseline; if (hash(body) !== fingerprint) throw Error("基线指纹校验失败"); for (const file of baseline.files) if (file.content !== undefined && (Buffer.byteLength(file.content) !== file.bytes || createHash("sha256").update(file.content).digest("hex") !== file.sha256)) throw Error("基线正文指纹校验失败"); }
    if (state.decisions.some(value => !state.baselines.some(baseline => baseline.id === value.baselineId)) || state.receipts.some(value => value.kind === "archive" ? !state.baselines.some(baseline => baseline.id === value.id) : !state.decisions.some(decision => decision.id === value.id && decision.requestId === value.requestId))) throw Error("基线候选中的审阅引用不完整"); return { revision: state.revision, records: state.baselines.length + state.decisions.length };
  } },
  { id: "traceability", label: "验收条件追溯", file: "windows-traceability.json", backup: "windows-traceability.json.previous", repairAllowed: true, maxBytes: 48 * 1024 * 1024, validate(value) {
    const state = traceStateSchema.parse(value); unique(state.mappings.map(value => value.id)); unique(state.audits.map(value => value.id)); unique(state.receipts.map(value => value.requestId)); for (const audit of state.audits) { const { id: _, checkedAt: _time, fingerprint, ...body } = audit.report; if (hash(body) !== fingerprint || audit.itemId !== audit.report.itemId) throw Error("追溯候选证据校验失败"); }
    if (state.receipts.some(value => !state.mappings.some(map => map.id === value.resultId) && !state.audits.some(audit => audit.id === value.resultId))) throw Error("追溯候选回执不完整"); return { revision: state.revision, records: state.mappings.length + state.audits.length };
  } },
  { id: "comparisons", label: "运行比较结论", file: "windows-run-comparisons.json", backup: "windows-run-comparisons.json.previous", repairAllowed: true, maxBytes: 48 * 1024 * 1024, validate(value) {
    const state = runComparisonsStateSchema.parse(value); unique(state.conclusions.map(value => value.id)); unique(state.receipts.map(value => value.requestId)); for (const record of state.conclusions) { const { id: _, checkedAt: _time, fingerprint, ...body } = record.comparison; if (hash(body) !== fingerprint || record.itemId !== record.comparison.itemId || !state.receipts.some(receipt => receipt.resultId === record.id && receipt.requestId === record.requestId)) throw Error("比较候选证据校验失败"); } if (state.receipts.some(value => !state.conclusions.some(record => record.id === value.resultId && record.requestId === value.requestId))) throw Error("比较候选回执不完整"); return { revision: state.revision, records: state.conclusions.length };
  } },
  { id: "evidence-search", label: "证据收藏", file: "windows-evidence-search.json", backup: "windows-evidence-search.json.previous", repairAllowed: true, maxBytes: 8 * 1024 * 1024, validate(value) { const state = evidenceSearchStateSchema.parse(value); unique(state.bookmarks.map(value => value.id)); unique(state.bookmarks.map(value => value.key)); unique(state.receipts.map(value => value.requestId)); return { revision: state.revision, records: state.bookmarks.length }; } },
  { id: "workviews", label: "个人工作视图与位置", file: "windows-workviews.json", backup: "windows-workviews.previous.json", repairAllowed: true, maxBytes: 4 * 1024 * 1024, validate(value) { const state = windowsWorkviewsStateSchema.parse(value); return { revision: state.revision, records: state.history.length + state.views.length }; } },
]; }
