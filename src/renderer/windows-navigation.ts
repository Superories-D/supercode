export type WorkspaceLocation =
  | { kind: "workspace" }
  | { kind: "chat"; jobId?: string; cwd?: string }
  | { kind: "tasks"; filter: string; project: string }
  | { kind: "settings"; section: string }
  | { kind: "page"; page: string };
export interface WorkspaceNavigation { entries: WorkspaceLocation[]; index: number; }
export const emptyNavigation = (): WorkspaceNavigation => ({ entries: [], index: -1 });

export function locationKey(location: WorkspaceLocation): string {
  switch (location.kind) {
    case "workspace": return "workspace";
    case "chat": return JSON.stringify(["chat", location.jobId || "", location.jobId ? "" : (location.cwd || "").replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()]);
    case "tasks": return JSON.stringify(["tasks", location.filter, location.project.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase()]);
    case "settings": return JSON.stringify(["settings", location.section]);
    case "page": return JSON.stringify(["page", location.page]);
  }
}

export function visitLocation(state: WorkspaceNavigation, location: WorkspaceLocation, limit = 80): WorkspaceNavigation {
  if (state.entries[state.index] && locationKey(state.entries[state.index]) === locationKey(location)) return state;
  const cap = Math.max(2, Math.min(100, limit));
  const entries = [...state.entries.slice(0, Math.max(0, state.index + 1)), location].slice(-cap);
  return { entries, index: entries.length - 1 };
}

export function moveLocation(state: WorkspaceNavigation, direction: -1 | 1, existingJobIds: ReadonlySet<string>): { state: WorkspaceNavigation; location: WorkspaceLocation } | undefined {
  for (let index = state.index + direction; index >= 0 && index < state.entries.length; index += direction) {
    const location = state.entries[index];
    if (location.kind === "chat" && location.jobId && !existingJobIds.has(location.jobId)) continue;
    return { state: { entries: state.entries, index }, location };
  }
  return undefined;
}
