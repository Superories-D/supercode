import { z } from "zod";
import { windowsProjectContentSchema, windowsProjectCreateSchema, windowsProjectPatchSchema, windowsWorkItemCreateSchema, type WindowsProjectProfile } from "../shared/windows-workbench";
import { missionEqual } from "./windows-mission-model";

export type MissionProjectContent = z.infer<typeof windowsProjectContentSchema>;
export const missionProjectFields = { name: "项目名称", description: "项目背景", instructions: "共用工作说明", defaults: "默认执行设置" } as const;
export type MissionProjectField = keyof typeof missionProjectFields;
export function missionProjectContent(project: WindowsProjectProfile): MissionProjectContent {
  return structuredClone({ name: project.name, cwd: project.cwd, description: project.description, instructions: project.instructions, defaults: project.defaults });
}
export function mergeMissionProject(base: MissionProjectContent, local: MissionProjectContent, remote: MissionProjectContent) {
  const merged = structuredClone(remote), conflicts: MissionProjectField[] = [];
  for (const key of Object.keys(missionProjectFields) as MissionProjectField[]) {
    if (missionEqual(local[key], base[key])) continue;
    if (!missionEqual(remote[key], base[key]) && !missionEqual(remote[key], local[key])) conflicts.push(key);
    (merged as any)[key] = structuredClone(local[key]);
  }
  return { merged, conflicts };
}

const projectInputSchema = windowsProjectContentSchema.extend({ name: z.string().max(120), cwd: z.string().max(32700) });
const projectRequestSchema = z.discriminatedUnion("name", [
  z.object({ name: z.literal("windows.workbench.project.create"), args: windowsProjectCreateSchema }).strict(),
  z.object({ name: z.literal("windows.workbench.project.patch"), args: windowsProjectPatchSchema }).strict(),
]);
export type MissionProjectRequest = z.infer<typeof projectRequestSchema>;
const projectDraftSchema = z.object({ version: z.literal(1), projectId: z.string().uuid().optional(), baseRevision: z.number().int().nonnegative(), base: projectInputSchema, draft: projectInputSchema, pending: projectRequestSchema.optional() }).strict();
export type MissionProjectDraft = z.infer<typeof projectDraftSchema>;
export function parseMissionProjectDraft(raw: string | null, projectId?: string): MissionProjectDraft | undefined {
  try {
    if (!raw || raw.length > 500000) return;
    const record = projectDraftSchema.parse(JSON.parse(raw));
    if (record.projectId !== projectId) return;
    if (record.pending?.name === "windows.workbench.project.patch" && record.pending.args.id !== projectId) return;
    if (record.pending?.name === "windows.workbench.project.create" && projectId) return;
    return record;
  } catch { return; }
}
const creationDraftSchema = z.object({ version: z.literal(1), requestId: z.string().uuid(), title: z.string().max(160), brief: z.string().max(24000), payload: windowsWorkItemCreateSchema.optional() }).strict();
export type MissionCreationDraft = z.infer<typeof creationDraftSchema>;
export function parseMissionCreationDraft(raw: string | null, projectId: string): MissionCreationDraft | undefined {
  try {
    if (!raw || raw.length > 250000) return;
    const record = creationDraftSchema.parse(JSON.parse(raw));
    if (record.payload && (record.payload.item.projectId !== projectId || record.payload.requestId !== record.requestId)) return;
    return record;
  } catch { return; }
}

// CAS is rejected before a mutation is written. Only this explicit server
// response permits replacing an uncertain request with a newly based intent.
export function missionRevisionConflict(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  return message.includes("目标或项目版本已变化，请载入最新版本后合并修改");
}

export function missionValidationIssue(cause: unknown): { field: string; reason: string } | undefined {
  if (!(cause instanceof z.ZodError)) return;
  const issue = cause.issues[0]; if (!issue) return;
  const labels: Record<string, string> = { title: "工作名称", brief: "目标与背景", scope: "工作范围", exclusions: "范围之外", criteria: "完成标准", steps: "执行计划", contextPackIds: "来源资料", name: "项目名称", cwd: "项目目录", description: "项目背景", instructions: "共用工作说明", defaults: "默认执行设置" };
  return { field: labels[String(issue.path[0])] || "输入内容", reason: issue.code === "too_small" ? "请补全必填内容并检查数量" : issue.code === "too_big" ? "内容长度或数量超出允许范围" : "请检查填写内容与依赖关系" };
}
