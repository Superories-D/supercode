import type { TeamBlocker, TeamProcessState, TeamScope } from "./team-execution";

export interface NormalizedTeamScopePath {
  path: string;
  kind: "file" | "directory";
  access: "read" | "write";
}
export interface NormalizedTeamScope {
  root: string;
  mode: TeamScope["mode"];
  paths: NormalizedTeamScopePath[];
}
export interface TeamScopeBlocker extends TeamBlocker {
  code: "scope_conflict";
  process: TeamProcessState;
  exitConfirmedAt?: number;
}
export interface TeamWorkspaceFile {
  path: string;
  sha256?: string;
  size?: number;
  mode?: number;
  state: "observed" | "missing" | "unverifiable";
  reason?: string;
}
export interface TeamWorkspaceSnapshot {
  version: 1;
  root: string;
  capturedAt: number;
  scope: NormalizedTeamScope;
  source: "git" | "selected";
  files: TeamWorkspaceFile[];
  /** Complete enumeration of the stated coverage, not all possible workspace files. */
  enumerationComplete: boolean;
  coverage: "git-tracked-and-untracked-nonignored-plus-selected" | "selected-only";
  unverifiable: string[];
}
export interface TeamFileChange {
  path: string;
  change: "added" | "modified" | "deleted";
  declaration: "declared" | "undeclared";
  beforeSha256?: string;
  afterSha256?: string;
}
export interface TeamChangeManifest {
  version: 1;
  root: string;
  beforeAt: number;
  afterAt: number;
  declared: NormalizedTeamScope;
  observed: TeamFileChange[];
  added: string[];
  modified: string[];
  deleted: string[];
  drift: string[];
  unverifiable: string[];
  /** Snapshots observe net changes; they cannot establish which process authored them. */
  attribution: "workspace-observation";
}
