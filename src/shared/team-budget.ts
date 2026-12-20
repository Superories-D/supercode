import { z } from "zod";
import { projectBudgetRulesSchema, type ProjectBudgetRules } from "./windows-project-budgets";

export type TeamBudgetProcess = "reserved" | "starting" | "running" | "exit_unknown" | "exited";
export interface TeamBudgetEntry {
  attemptId: string;
  admissionId: string;
  jobId: string;
  cwd: string;
  projectCwd?: string;
  role: "main" | "child";
  taskId?: string;
  revision?: number;
  projectAdmissionId?: string;
  /** Scheduler owns settlement for its already-reserved first main admission. */
  projectAdmissionAdopted?: boolean;
  projectStarted?: boolean;
  projectSettled?: boolean;
  projectReservationChecked?: boolean;
  process: TeamBudgetProcess;
  reservedTokens: number;
  baseline?: number;
  last?: number;
  reportedTokens: number;
  measured: boolean;
  reliable: boolean;
  resetCount: number;
  reservedAt: number;
  startedAt?: number;
  observedAt?: number;
  exitedAt?: number;
  outcome?: string;
}
const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const stamp = z.number().finite().nonnegative();
export const teamBudgetEntrySchema = z.object({
  attemptId: z.string().min(1).max(256), admissionId: z.string().min(1).max(256),
  jobId: z.string().min(1), cwd: z.string().min(1), projectCwd: z.string().optional(),
  role: z.enum(["main", "child"]), taskId: z.string().optional(), revision: count.optional(),
  projectAdmissionId: z.string().optional(), projectAdmissionAdopted: z.boolean().optional(),
  projectStarted: z.boolean().optional(), projectSettled: z.boolean().optional(), projectReservationChecked: z.boolean().optional(),
  process: z.enum(["reserved", "starting", "running", "exit_unknown", "exited"]), reservedTokens: count,
  baseline: count.optional(), last: count.optional(), reportedTokens: count, measured: z.boolean(), reliable: z.boolean(), resetCount: count,
  reservedAt: stamp, startedAt: stamp.optional(), observedAt: stamp.optional(), exitedAt: stamp.optional(), outcome: z.string().optional(),
}).strict();
export const teamBudgetLedgerSchema = z.object({ version: z.literal(1), rules: projectBudgetRulesSchema.optional(),
  policyRevision: count, entries: z.array(teamBudgetEntrySchema).max(10000),
  historyUnmeasured: z.object({actorIds: z.array(z.string().min(1).max(160)).max(1001), reason: z.string().max(2000)}).strict().optional(), }).strict();
export interface TeamBudgetLedger {
  version: 1;
  rules?: ProjectBudgetRules;
  policyRevision: number;
  entries: TeamBudgetEntry[];
  historyUnmeasured?: {actorIds: string[]; reason: string};
}
export interface TeamBudgetSummary {
  policyRevision: number;
  rules?: ProjectBudgetRules;
  attempts: number;
  mainAttempts: number;
  childAttempts: number;
  measuredAttempts: number;
  unmeasuredAttempts: number;
  reserved: number;
  running: number;
  exitUnknown: number;
  exited: number;
  reportedTokens: number;
  reservedTokens: number;
  /** Actual reported lower bound plus retained uncertain/open reservation exposure. */
  exposureTokens: number;
  unreliableAttempts: number;
  unknownExposure: boolean;
  unmeasuredHistoricalActors?: number;
  projectAccounting: "available" | "unavailable" | "not_checked";
}
export const teamBudgetCommandSchema = z.object({
  requestId: z.string().trim().min(1).max(120),
  expectedVersion: z.number().int().nonnegative(),
  rules: projectBudgetRulesSchema,
}).strict();
export type TeamBudgetCommand = z.infer<typeof teamBudgetCommandSchema>;
