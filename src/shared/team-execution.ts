/** Optional business execution state. The existing Job/SubagentTeam owns native processes. */
import type { Provider } from "./providers";

export type TeamTaskState = "waiting" | "ready" | "running" | "produced" | "verifying" | "accepted" | "blocked" | "cancelled";
export type TeamProcessState = "not_started" | "running" | "exit_unknown" | "exited";
export type TeamScope =
  | { mode: "undeclared" }
  | { mode: "read"; paths: TeamScopePath[] }
  | { mode: "write"; paths: TeamScopePath[]; readPaths?: TeamScopePath[] };
export interface TeamScopePath { path: string; kind: "file" | "directory" }
export interface TeamReference {
  kind: "task" | "artifact" | "evidence" | "report" | "file";
  id: string;
  taskId?: string;
  revision?: number;
  attemptId?: string;
  fingerprint?: string;
  path?: string;
}
export interface TeamDependency {
  taskId: string;
  condition: "accepted" | "produced";
  /** Pin an upstream revision when the input requires that exact definition. */
  revision?: number;
}
export interface TeamArtifactSpec { id: string; description: string; path?: string; kind: "file" | "directory" | "report"; required: boolean }
export interface TeamCondition { id: string; text: string; kind: "artifact" | "verification" | "review" | "manual"; artifactIds?: string[] }
export interface TeamAssignment { provider?: Provider; model?: string; effort?: string; name?: string }
export interface TeamTaskContract {
  id: string;
  revision: number;
  objective: string;
  inputs: TeamReference[];
  dependsOn: TeamDependency[];
  artifacts: TeamArtifactSpec[];
  conditions: TeamCondition[];
  scope: TeamScope;
  assignment?: TeamAssignment;
  reserveTokens?: number;
  goalRevision?: number;
  repairOf?: TeamRepairSource;
}
export interface TeamBlocker {
  code: "dependency" | "upstream_failed" | "upstream_stale" | "scope_conflict" | "agent_limit" | "budget" | "account" | "model" | "exit_unknown" | "paused" | "cancelled" | "evidence" | "revision" | "reconcile";
  message: string;
  taskId?: string;
  agentId?: string;
  attemptId?: string;
  scope?: string;
  conflictingScope?: string;
  chain?: string[];
  action?: "dependency" | "conflict" | "report" | "evidence" | "retry" | "repair" | "resume" | "reconcile";
}
export interface TeamAttempt {
  id: string;
  requestId: string;
  admissionId: string;
  taskId: string;
  revision: number;
  contract: TeamTaskContract;
  agentId?: string;
  provider?: Provider;
  model?: string;
  effort?: string;
  status: "reserved" | "starting" | "running" | "produced" | "failed" | "cancelled" | "uncertain";
  process: TeamProcessState;
  scopeHeld: boolean;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  exitConfirmedAt?: number;
  nativeOutcome?: string;
  observation?: {status: "complete" | "unverified"; at: number; reasons: string[]};
  observationPending?: boolean;
  reportMessageId?: number;
  upstream: TeamReference[];
  artifacts: TeamReference[];
  manifest?: import("./team-scope").TeamChangeManifest;
  scopeSnapshot?: import("./team-scope").TeamWorkspaceSnapshot;
  usage?: { reportedTokens?: number; reliable: boolean; measured: boolean; durationMs: number; observedAt?: number };
  error?: string;
}
export interface TeamAcceptance {
  id: string;
  taskId: string;
  revision: number;
  attemptId: string;
  claimId: string;
  acceptedAt: number;
  acceptedBy: "evidence" | "user";
  evidence: TeamReference[];
  staleAt?: number;
  staleReason?: string;
}
export interface TeamRepairSource { taskId: string; revision: number; attemptId?: string; claimId?: string; gaps: string[] }
export interface TeamTask {
  id: string;
  currentRevision: number;
  revisions: TeamTaskContract[];
  attempts: TeamAttempt[];
  currentAttemptId?: string;
  state: TeamTaskState;
  claims: import("./team-claims").TeamCompletionClaim[];
  acceptances: TeamAcceptance[];
  blockers: TeamBlocker[];
  cancelledAt?: number;
  staleReason?: string;
  repairOf?: TeamRepairSource;
  createdAt: number;
  updatedAt: number;
}
export interface TeamReceipt { requestId: string; fingerprint: string; operation: string; taskId?: string; attemptId?: string; version: number; result?: Record<string, unknown> }
export interface TeamExecutionState {
  version: 1;
  revision: number;
  id: string;
  jobId: string;
  title: string;
  planRevision: number;
  paused: boolean;
  createdAt: number;
  updatedAt: number;
  tasks: TeamTask[];
  receipts: TeamReceipt[];
  budget?: import("./team-budget").TeamBudgetLedger;
  recoveryIssue?: string;
}
export interface TeamTaskSummary {
  id: string;
  revision: number;
  objective: string;
  state: TeamTaskState;
  dependencies: TeamDependency[];
  agentId?: string;
  attemptId?: string;
  process?: TeamProcessState;
  scope: TeamScope;
  scopeTruncated?: boolean;
  blockerCount?: number;
  blockers: TeamBlocker[];
  usage?: TeamAttempt["usage"];
  hasReport: boolean;
  hasClaims: boolean;
  staleReason?: string;
  repairOf?: TeamRepairSource;
}
export interface TeamPreview {
  teamId: string;
  version: number;
  generatedAt: number;
  paused: boolean;
  executable: string[];
  executableCount?: number;
  waitingCount?: number;
  totalTasks?: number;
  nextOffset?: number;
  waiting: Array<{ taskId: string; reasons: TeamBlocker[] }>;
  tasks: TeamTaskSummary[];
  budget?: import("./team-budget").TeamBudgetSummary;
  mainAdmission?: {required: true; allowed: boolean; reasons: TeamBlocker[]};
  /** Read-only snapshot token; execute revalidates instead of trusting it. */
  stateToken: string;
}
export interface TeamPage<T> { items: T[]; version: number; offset: number; nextOffset?: number; total: number }
