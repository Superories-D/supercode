import { z } from "zod";

export const projectSetupRecordInputSchema = z.object({ requestId: z.string().uuid(), revision: z.number().int().nonnegative(), projectId: z.string().uuid(), assessmentId: z.string().uuid(), firstWorkId: z.string().uuid().optional() }).strict();
export type ProjectSetupRecordInput = z.infer<typeof projectSetupRecordInputSchema>;

export interface ProjectAssessmentCheck {
  id: "directory" | "write" | "cli" | "accounts" | "git" | "definition";
  status: "passed" | "attention" | "blocked" | "unknown";
  title: string; detail: string; action?: "accounts" | "runtime" | "project";
}
export interface ProjectAssessment {
  id: string; projectId: string; projectRevision: number; checkedAt: number; expiresAt: number;
  directory: string; fingerprint: string; checks: ProjectAssessmentCheck[];
  git?: { root: string; branch: string; head?: string; staged: number; unstaged: number; untracked: number; conflicts: number; statusFingerprint: string };
  manifests: { path: string; bytes: number; sha256: string }[];
  scripts: { name: string; command: string; source: string }[];
  accountObservation: { observedAt: number; enabled: number; eligible: number; limited: number; uncertain: number };
}
export interface ProjectSetupRecord {
  projectId: string; revision: number; assessment?: { id: string; fingerprint: string; at: number };
  firstWorkId?: string; acceptedRunId?: string; acceptedFingerprint?: string; completedAt?: number; updatedAt: number;
  completion?: "current" | "historical" | "unavailable";
}
export interface ProjectSetupView { version: 1; revision: number; items: ProjectSetupRecord[] }
