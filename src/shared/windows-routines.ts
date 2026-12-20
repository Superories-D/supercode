import { z } from "zod";
import { windowsWorkItemContentSchema, windowsProjectProfileSchema } from "./windows-workbench";

const id = z.string().uuid(), revision = z.number().int().nonnegative(), time = z.number().finite().nonnegative();
export const routineCadenceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("interval"), minutes: z.number().int().min(15).max(10080) }).strict(),
  z.object({ kind: z.literal("daily"), hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59), zone: z.string().min(1).max(100) }).strict(),
  z.object({ kind: z.literal("weekly"), hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59), zone: z.string().min(1).max(100), weekday: z.number().int().min(0).max(6) }).strict(),
]);
export type RoutineCadence = z.infer<typeof routineCadenceSchema>;
export const routineInputSchema = z.object({
  name: z.string().trim().min(1).max(160), projectId: id, playbookId: id, playbookVersion: z.number().int().positive(),
  values: z.record(z.string().max(40), z.string().max(4000)), cadence: routineCadenceSchema,
  mode: z.enum(["draft", "prepare", "execute"]), enabled: z.boolean(),
  latePolicy: z.enum(["skip", "latest"]), maxLateMinutes: z.number().int().min(15).max(10080),
  overlap: z.enum(["acceptance", "completion"]), acknowledgeAutomaticExecution: z.boolean(),
}).strict().superRefine((value, context) => {
  if (value.mode === "execute" && !value.acknowledgeAutomaticExecution) context.addIssue({ code: "custom", path: ["acknowledgeAutomaticExecution"], message: "请明确确认周期工作可以自动开始执行" });
  if (value.cadence.kind !== "interval") {
    try { new Intl.DateTimeFormat("en", { timeZone: value.cadence.zone }).format(0); }
    catch { context.addIssue({ code: "custom", path: ["cadence", "zone"], message: "请选择可识别的时区" }); }
  }
});
export type RoutineInput = z.infer<typeof routineInputSchema>;
export const routineConfigurationSchema = z.object({
  version: z.number().int().positive(), createdAt: time, input: routineInputSchema,
  project: windowsProjectProfileSchema, item: windowsWorkItemContentSchema,
  sourceName: z.string().max(160), sourceFingerprint: z.string().regex(/^[a-f0-9]{64}$/), fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type RoutineConfiguration = z.infer<typeof routineConfigurationSchema>;
export const routineSchema = z.object({
  id, revision, createdAt: time, updatedAt: time, enabled: z.boolean(), nextAt: time,
  versions: z.array(routineConfigurationSchema).min(1).max(30), lastIssue: z.string().max(2000).optional(), archivedAt: time.optional(),
}).strict();
export type WindowsRoutine = z.infer<typeof routineSchema>;
const createCommand = z.object({ requestId: id, expectedRevision: revision, item: windowsWorkItemContentSchema }).strict();
const prepareCommand = z.object({ requestId: id, expectedRevision: revision, expectedProjectRevision: revision.optional(), id }).strict();
const startCommand = z.object({ requestId: id, expectedRevision: revision, id, runId: id }).strict();
export const routineOccurrenceSchema = z.object({
  id, routineId: id, configurationVersion: z.number().int().positive(), scheduledAt: time, observedAt: time,
  origin: z.enum(["clock", "manual"]), coalesced: z.boolean(),
  phase: z.enum(["reserved", "created", "prepared", "started", "skipped", "attention", "handed-off"]),
  create: createCommand.optional(), prepare: prepareCommand.optional(), start: startCommand.optional(),
  workId: id.optional(), runId: id.optional(), issue: z.string().max(2000).optional(), completedAt: time.optional(), handoffNote: z.string().max(2000).optional(),
}).strict();
export type RoutineOccurrence = z.infer<typeof routineOccurrenceSchema>;
export const routineStateSchema = z.object({
  version: z.literal(1), revision, routines: z.array(routineSchema).max(100), occurrences: z.array(routineOccurrenceSchema).max(1500),
  receipts: z.array(z.object({ requestId: id, fingerprint: z.string().length(64), targetId: id }).strict()).max(3000),
}).strict();
export type RoutineState = z.infer<typeof routineStateSchema>;
export interface RoutinePreview { id: string; expiresAt: number; routineId?: string; routineRevision?: number; configuration: RoutineConfiguration; nextOccurrences: number[]; }
export interface RoutineRunPreview { id: string; expiresAt: number; routineId: string; routineRevision: number; configuration: RoutineConfiguration; blockers: string[]; }
export interface RoutineView extends RoutineState { now: number; running: boolean; issue?: string; }

function civil(formatter: Intl.DateTimeFormat, at: number) {
  const parts = Object.fromEntries(formatter.formatToParts(at).filter(part => part.type !== "literal").map(part => [part.type, Number(part.value)]));
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute };
}
/** A repeated wall time occurs once (the first occurrence); nonexistent wall
 * times are skipped. The stored IANA zone is independent of Windows zone changes. */
export function nextRoutineAt(cadence: RoutineCadence, after: number): number {
  if (cadence.kind === "interval") return after + cadence.minutes * 60_000;
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: cadence.zone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const today = civil(formatter, after), midnight = Date.UTC(today.year, today.month - 1, today.day);
  for (let day = 0; day <= 15; day++) {
    const date = new Date(midnight + day * 86400_000);
    if (cadence.kind === "weekly" && date.getUTCDay() !== cadence.weekday) continue;
    const nominal = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), cadence.hour, cadence.minute), offsets = new Set<number>();
    for (const hours of [-36, -12, 0, 12, 36]) {
      const instant = nominal + hours * 3600_000, local = civil(formatter, instant);
      offsets.add(Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute) - instant);
    }
    const candidates = [...offsets].map(offset => nominal - offset).filter(instant => {
      const local = civil(formatter, instant);
      return local.year === date.getUTCFullYear() && local.month === date.getUTCMonth() + 1 && local.day === date.getUTCDate() && local.hour === cadence.hour && local.minute === cadence.minute;
    }).sort((a, b) => a - b);
    if (candidates.length && candidates[0] > after) return candidates[0];
  }
  throw Error("无法计算下一次周期工作，请检查时区和时间设置。");
}

export function freshRoutineWork(content: z.infer<typeof windowsWorkItemContentSchema>, uuid: () => string) {
  const identities = new Map<string, string>(); const remap = (old: string) => { if (!identities.has(old)) identities.set(old, uuid()); return identities.get(old)!; };
  return windowsWorkItemContentSchema.parse({ ...structuredClone(content), dueAt: undefined,
    criteria: content.criteria.map(criterion => ({ ...criterion, id: remap(criterion.id) })),
    steps: content.steps.map(step => ({ ...step, id: remap(step.id), dependsOn: step.dependsOn.map(remap), criteria: step.criteria.map(criterion => ({ ...criterion, id: remap(criterion.id) })) })),
  });
}
