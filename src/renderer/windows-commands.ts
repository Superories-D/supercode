import type { Job } from "../shared/types";
import type { Project } from "../core/desktop";
import { projectKey } from "../shared/dispatch";

export type CommandKind = "action" | "project" | "chat";
export interface CommandEntry {
  id: string;
  kind: CommandKind;
  label: string;
  detail: string;
  keywords?: string;
  shortcut?: string;
  target: string;
  updatedAt?: number;
  pinned?: boolean;
  archived?: boolean;
}
export interface CommandAction {
  id: string;
  label: string;
  keywords?: string;
  shortcut?: string;
  run: () => void;
}

const folded = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

export function commandEntries(jobs: Job[], projects: Project[], actions: CommandAction[], platform: string): CommandEntry[] {
  const entries: CommandEntry[] = actions.map(action => ({ id: `action:${action.id}`, kind: "action", label: action.label, detail: "", keywords: action.keywords, shortcut: action.shortcut, target: action.id }));
  const seen = new Set<string>();
  for (const project of projects) {
    const key = projectKey(project.cwd, platform);
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({ id: `project:${key}`, kind: "project", label: project.name, detail: project.cwd, target: project.cwd, pinned: project.pinned });
  }
  for (const job of jobs) {
    const cwd = job.projectCwd || job.cwd;
    const key = projectKey(cwd, platform);
    if (!seen.has(key) && !job.archived) {
      seen.add(key);
      entries.push({ id: `project:${key}`, kind: "project", label: cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd, detail: cwd, target: cwd, updatedAt: job.updatedAt });
    }
    entries.push({ id: `chat:${job.id}`, kind: "chat", label: job.title, detail: cwd, target: job.id, updatedAt: job.updatedAt, pinned: job.pinned, archived: job.archived });
  }
  return entries;
}

function subsequence(query: string, text: string): number {
  if (query.length < 2 || query.length > 80 || text.length > 256) return 0;
  let at = 0, gap = 0, previous = -1;
  for (const char of query) {
    at = text.indexOf(char, at);
    if (at < 0) return 0;
    if (previous >= 0) gap += at - previous - 1;
    previous = at++;
  }
  return Math.max(1, 35 - gap);
}

export function searchCommands(entries: CommandEntry[], query: string, limit = 50): CommandEntry[] {
  const input = query.slice(0, 240).trimStart();
  const scopes: Record<string, CommandKind> = { ">": "action", "@": "project", "#": "chat" };
  const scope = scopes[input[0]];
  const text = folded(scope ? input.slice(1) : input);
  const words = text.split(" ").filter(Boolean);
  const ranked = entries.flatMap((entry, index) => {
    if (scope && entry.kind !== scope) return [];
    if (!text && !scope && entry.archived) return [];
    const label = folded(entry.label), detail = folded(entry.detail), keywords = folded(entry.keywords || "");
    const haystack = `${label} ${detail} ${keywords}`;
    let score = !text ? 1 : label === text ? 250 : label.startsWith(text) ? 180 : label.includes(text) ? 140 : keywords.includes(text) ? 120 : detail.includes(text) ? 100 : 0;
    if (!score && words.every(word => haystack.includes(word))) score = 70;
    if (!score && words.length === 1) score = subsequence(text, label);
    if (!score) return [];
    return [{ entry, index, score }];
  }).sort((a, b) => b.score - a.score || Number(!!b.entry.pinned) - Number(!!a.entry.pinned) || (b.entry.updatedAt || 0) - (a.entry.updatedAt || 0) || a.index - b.index);
  const caps: Record<CommandKind, number> = text || scope ? { action: 18, project: 18, chat: 30 } : { action: 8, project: 6, chat: 8 };
  const counts: Record<CommandKind, number> = { action: 0, project: 0, chat: 0 };
  const selected = ranked.filter(({ entry }) => ++counts[entry.kind] <= caps[entry.kind]).slice(0, Math.max(0, Math.min(80, limit)));
  // Group headings retain a predictable keyboard order; relevance ranks within each group.
  const order: Record<CommandKind, number> = { action: 0, project: 1, chat: 2 };
  return selected.sort((a, b) => order[a.entry.kind] - order[b.entry.kind] || b.score - a.score || Number(!!b.entry.pinned) - Number(!!a.entry.pinned) || (b.entry.updatedAt || 0) - (a.entry.updatedAt || 0) || a.index - b.index).map(value => value.entry);
}

export function commandIndex(index: number, delta: number, count: number): number {
  return count ? ((Math.max(0, Math.min(count - 1, index)) + delta) % count + count) % count : 0;
}
