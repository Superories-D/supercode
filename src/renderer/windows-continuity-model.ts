import { z } from "zod";
import { continuitySelectionSchema, type HandoffNotes, type DecisionContent, type DecisionRecord } from "../shared/windows-continuity";
export const handoffDraftSchema = z.object({ version: z.literal(1), source: continuitySelectionSchema, notes: z.object({ title: z.string().max(160), summary: z.string().max(12000), nextSteps: z.array(z.string().max(2000)).max(20), blockersNote: z.string().max(8000) }).strict() }).strict();
export type HandoffDraft = z.infer<typeof handoffDraftSchema>;
export function initialHandoffDraft(projectId: string, itemId: string): HandoffDraft { return { version: 1, source: { projectId, itemId, decisionIds: [], workDecisionIds: [] }, notes: { title: "", summary: "", nextSteps: [""], blockersNote: "" } }; }
export function normalizedHandoffNotes(notes: HandoffNotes) { return { ...notes, nextSteps: notes.nextSteps.map(line => line.trim()).filter(Boolean) }; }
export function blankDecision(projectId: string, itemId?: string): DecisionContent {
  return { projectId, title: "", question: "", context: "", options: [0, 1].map(() => ({ id: crypto.randomUUID(), title: "", benefits: "", risks: "" })), rationale: "", status: "open", affectedItemIds: itemId ? [itemId] : [], nextActions: [], sources: itemId ? [{ kind: "work", itemId }] : [] };
}
export function decisionChanges(before: DecisionContent, after: DecisionContent): string[] {
  const fields = { title: "决策名称", question: "待定问题", context: "决策背景", options: "候选方案", selectedOptionId: "选择方案", rationale: "选择理由", status: "决策状态", affectedItemIds: "受影响目标", reviewDueAt: "下次复核日期", nextActions: "后续行动", sources: "明确选择的来源" };
  return Object.entries(fields).filter(([key]) => JSON.stringify(before[key as keyof DecisionContent]) !== JSON.stringify(after[key as keyof DecisionContent])).map(([, label]) => label);
}
export const decisionStatusLabels: Record<DecisionContent["status"], string> = { open: "待定问题", decided: "已确定", retired: "已停止适用" };
export function filterDecisions(records: DecisionRecord[], projectId: string, query: string, state: "all" | "review-due" | DecisionContent["status"], includeArchived: boolean, now = Date.now()) {
  const normalized = query.trim().normalize("NFKC").toLocaleLowerCase();
  return records.filter(record => record.content.projectId === projectId && (includeArchived || record.archivedAt === undefined) && (!normalized || [record.content.title, record.content.question, record.content.rationale].join("\n").normalize("NFKC").toLocaleLowerCase().includes(normalized)) && (state === "all" || state === "review-due" ? state !== "review-due" || (record.content.reviewDueAt !== undefined && record.content.reviewDueAt <= now && record.content.status !== "retired") : record.content.status === state)).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
}
export function localDateInput(at?: number): string { if (at === undefined) return ""; const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; }
export function parseLocalDecisionDate(value: string): number | undefined { if (!value) return undefined; const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value); if (!match) return undefined; const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 23, 59, 59, 999); return localDateInput(d.getTime()) === value ? d.getTime() : undefined; }

const draftLine = z.string().max(2000), uuid = z.string().uuid();
const decisionDraftContentSchema = z.object({
  projectId: uuid, title: z.string().max(160), question: z.string().max(12000), context: z.string().max(24000),
  options: z.array(z.object({ id: uuid, title: z.string().max(160), benefits: z.string().max(4000), risks: z.string().max(4000) }).strict()).min(2).max(12), selectedOptionId: uuid.optional(),
  rationale: z.string().max(12000), status: z.enum(["open", "decided", "retired"]), affectedItemIds: z.array(uuid).max(50), reviewDueAt: z.number().finite().nonnegative().optional(),
  nextActions: z.array(z.object({ id: uuid, text: draftLine, itemId: uuid.optional(), done: z.boolean() }).strict()).max(30),
  sources: z.array(z.union([z.object({ kind: z.literal("work"), itemId: uuid, runId: uuid.optional() }).strict(), z.object({ kind: z.literal("handoff"), handoffId: uuid }).strict()])).max(30),
}).strict();
export const decisionDraftSchema = z.object({ version: z.literal(1), baseRevision: z.number().int().nonnegative(), base: decisionDraftContentSchema, draft: decisionDraftContentSchema }).strict();
export type DecisionDraft = z.infer<typeof decisionDraftSchema>;
export function mergeDecisionDraft(value: DecisionDraft, remote: DecisionRecord) {
  const draft = structuredClone(value.draft), conflicts: (keyof DecisionContent)[] = [];
  for (const key of Object.keys(remote.content) as (keyof DecisionContent)[]) {
    const localChanged = JSON.stringify(value.base[key]) !== JSON.stringify(value.draft[key]), remoteChanged = JSON.stringify(value.base[key]) !== JSON.stringify(remote.content[key]);
    if (!localChanged) Object.assign(draft, { [key]: structuredClone(remote.content[key]) });
    else if (remoteChanged && JSON.stringify(value.draft[key]) !== JSON.stringify(remote.content[key])) conflicts.push(key);
  }
  // Optional fields removed remotely must participate in the same comparison.
  for (const key of ["selectedOptionId", "reviewDueAt"] as const) if (!(key in remote.content)) {
    if (JSON.stringify(value.base[key]) === JSON.stringify(value.draft[key])) delete draft[key];
    else if (value.base[key] !== undefined && value.draft[key] !== undefined && !conflicts.includes(key)) conflicts.push(key);
  }
  return { value: { version: 1 as const, baseRevision: remote.revision, base: structuredClone(remote.content), draft }, conflicts };
}

export const continuityStateLabels: Record<string, string> = {
  admitting: "正在核对准备结果", ready: "准备就绪", active: "正在执行", attention: "需要处理", paused: "已暂停", "awaiting-review": "等待审阅", accepted: "成果已接受", cancelled: "已取消",
  queued: "排队中", preparing: "连接中", running: "正在工作", pausing: "正在停止", rotating: "自动切换账户", waiting: "等待可用额度", watching: "监控中", needs_attention: "需要处理", completed: "本轮完成", missing: "记录不可用", unverified: "尚未核实", draft: "工作草稿",
  open: "待定问题", decided: "已确定", retired: "已停止适用", recorded: "已记录",
};
