import { z } from "zod";
import type { TeamReference, TeamRepairSource } from "./team-execution";

const id = z.string().trim().min(1).max(120);
const revision = z.number().int().positive();
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
export const teamEvidenceReferenceSchema = z.object({
  kind: z.enum(["delivery", "verification", "artifact", "report", "manual"]),
  id, artifactId: id.optional(), path: z.string().min(1).max(4096).optional(),
  fingerprint: fingerprint.optional(),
}).strict();
export type TeamEvidenceReference = z.infer<typeof teamEvidenceReferenceSchema>;
const artifactReference = z.object({
  kind: z.enum(["artifact", "file", "report"]), id, taskId: id, revision,
  attemptId: id, path: z.string().max(4096).optional(), fingerprint: fingerprint.optional(),
}).strict();
export const teamClaimInputSchema = z.object({
  requestId: id, expectedVersion: z.number().int().nonnegative(),
  taskId: id, revision, attemptId: id, goalRevision: revision.optional(),
  conditions: z.array(z.object({
    conditionId: id, evidence: z.array(teamEvidenceReferenceSchema).max(30),
    note: z.string().max(4000).optional(),
  }).strict()).max(100),
  artifacts: z.array(artifactReference).max(100).default([]),
  decision: z.enum(["submit", "accept"]).default("submit"),
}).strict();
export type TeamClaimInput = z.infer<typeof teamClaimInputSchema>;
export const teamRepairInputSchema = z.object({
  taskId: id, revision, expectedVersion: z.number().int().nonnegative(),
}).strict();
export interface TeamClaimGap {
  code: "missing_artifact" | "changed_file" | "unverified_artifact" | "missing_condition" | "unverified_condition" | "invalid_provenance" | "stale_revision" | "upstream_stale" | "process_unconfirmed" | "cancelled";
  message: string;
  conditionId?: string;
  artifactId?: string;
  path?: string;
  evidenceId?: string;
}
export interface TeamEvidenceObservation {
  kind: TeamEvidenceReference["kind"];
  id: string;
  fingerprint?: string;
  conditionId?: string;
  artifactId?: string;
  path?: string;
  status: "verified" | "unverified" | "changed";
  message: string;
}
export interface TeamCompletionClaim {
  id: string;
  requestId: string;
  fingerprint: string;
  taskId: string;
  revision: number;
  attemptId: string;
  goalRevision?: number;
  actor: "user" | "agent";
  decision: "submit" | "accept";
  conditions: TeamClaimInput["conditions"];
  artifacts: TeamReference[];
  upstream: TeamReference[];
  observations: TeamEvidenceObservation[];
  gaps: TeamClaimGap[];
  status: "accepted" | "rejected" | "stale";
  createdAt: number;
  checkedAt: number;
  staleAt?: number;
  staleReason?: string;
}
export interface TeamRepairProposal {
  version: number;
  contract: import("./team-execution").TeamTaskContract;
  source: TeamRepairSource;
}
export const goalClaimInputSchema = z.object({
  requestId: id, expectedVersion: z.number().int().nonnegative(), goalRevision: revision,
  objective: z.string().trim().min(1).max(4000),
  acceptances: z.array(z.object({taskId: id, revision, attemptId: id, acceptanceId: id}).strict()).min(1).max(500),
}).strict();
export type GoalClaimInput = z.infer<typeof goalClaimInputSchema>;
export interface GoalCompletionClaim {
  id: string;
  requestId: string;
  fingerprint: string;
  goalRevision: number;
  objective: string;
  acceptances: GoalClaimInput["acceptances"];
  actor: "user" | "agent";
  status: "supported" | "stale";
  createdAt: number;
  staleAt?: number;
  staleReason?: string;
}
/** Separate from native ThreadGoal.status: evidence supports a claim, not a native transition. */
export interface GoalCompletionClaimsState {
  version: 1;
  revision: number;
  claims: GoalCompletionClaim[];
}
