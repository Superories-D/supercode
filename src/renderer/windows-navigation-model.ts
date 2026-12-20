import { windowsNavigationKey, type WindowsNavigationCandidate, type WindowsNavigationGroup, type WindowsNavigatorPreferences } from "../shared/windows-navigation";
import { workvisitTarget, type WindowsWorkvisit } from "../shared/windows-workviews";
export interface NavigationResult extends WindowsNavigationCandidate { historyEntryId?: string; orphan?: boolean; }
export const navigationGroupLabels: Record<WindowsNavigationGroup, string> = { all: "所有入口", projects: "项目", goals: "工作目标", runs: "执行轮次", sessions: "原执行会话", handoffs: "工作交接", decisions: "关键决策", references: "知识与资料", tools: "工作工具", pinned: "固定入口", history: "实际打开历史" };
const normalize = (text: string) => text.normalize("NFKC").normalize("NFD").replace(/\p{Mark}/gu, "").toLocaleLowerCase();
function titleScore(title: string, token: string): number {
  if (title === token) return 180; if (title.startsWith(token)) return 120; const index = title.indexOf(token); if (index >= 0) return /\s/.test(title[index - 1] || " ") ? 90 : 70;
  if (!/^[a-z0-9]{2,32}$/.test(token)) return 0;
  let position = -1, first = -1; for (const char of token) { position = title.indexOf(char, position + 1); if (position < 0) return 0; if (first < 0) first = position; }
  return Math.max(2, 20 - (position - first - token.length));
}
export function navigationResults(records: WindowsNavigationCandidate[], query: string, group: WindowsNavigationGroup, options: { preferences: WindowsNavigatorPreferences; history: WindowsWorkvisit[]; currentProjectId?: string; limit?: number }) {
  const byKey = new Map(records.map(record => [record.key, record])), pinned = new Set(options.preferences.pins.map(pin => windowsNavigationKey(pin.target))), recent = new Map<string, number>();
  [...options.history].reverse().forEach((visit, index) => { const key = windowsNavigationKey(workvisitTarget(visit)); if (!recent.has(key)) recent.set(key, index); });
  let candidates: NavigationResult[] = records;
  if (group === "pinned") candidates = options.preferences.pins.map(pin => { const key = windowsNavigationKey(pin.target); return byKey.get(key) || { key, target: pin.target, title: pin.label, subtitle: pin.detail, keywords: "", group: "tools", at: pin.at, orphan: true }; });
  else if (group === "history") candidates = [...options.history].reverse().map(visit => { const target = workvisitTarget(visit), key = windowsNavigationKey(target), actual = byKey.get(key); return { ...(actual || { key, target, title: visit.label || (target.kind === "work" ? target.itemId || target.projectId : key), subtitle: visit.detail || "", keywords: "", group: target.kind === "work" ? "goals" as const : "tools" as const, orphan: true }), key: `history:${visit.id}`, historyEntryId: visit.id, at: visit.at }; });
  else if (group !== "all") candidates = records.filter(record => record.group === group);
  const terms = normalize(query).trim().split(/\s+/).filter(Boolean), matches = candidates.flatMap(record => {
    const title = normalize(record.title), subtitle = normalize(record.subtitle), keywords = normalize(record.keywords);
    let score = 0;
    for (const term of terms) { const part = Math.max(titleScore(title, term), subtitle.includes(term) ? 35 : 0, keywords.includes(term) ? 15 : 0); if (!part) return []; score += part; }
    const key = windowsNavigationKey(record.target), projectId = "projectId" in record.target ? record.target.projectId : undefined;
    if (pinned.has(key)) score += terms.length ? 8 : 80;
    if (options.currentProjectId && projectId === options.currentProjectId) score += 20;
    if (recent.has(key)) score += Math.max(1, 40 - recent.get(key)!);
    if (record.unavailable) score -= 80;
    if (record.archived) score -= 12;
    return [{ record, score }];
  });
  if (group !== "history") matches.sort((a, b) => b.score - a.score || (b.record.at || 0) - (a.record.at || 0) || a.record.key.localeCompare(b.record.key));
  const limit = Math.max(1, Math.min(100, options.limit || 40)); return { results: matches.slice(0, limit).map(match => match.record), total: matches.length };
}
export function navigationKeyIndex(key: string, current: number, length: number, options: { composing?: boolean; keyCode?: number; query?: string } = {}) {
  if (!length || options.composing || options.keyCode === 229) return undefined;
  if (key === "ArrowDown") return (current + 1 + length) % length;
  if (key === "ArrowUp") return (current - 1 + length) % length;
  if (key === "PageDown") return Math.min(length - 1, current + 10);
  if (key === "PageUp") return Math.max(0, current - 10);
  if (!options.query && key === "Home") return 0;
  if (!options.query && key === "End") return length - 1;
  return undefined;
}
export async function navigateAndRecord<T>(resolve: () => Promise<T>, open: (resolved: T) => Promise<void>, record: (resolved: T) => Promise<boolean>) { const resolved = await resolve(); await open(resolved); return { resolved, recorded: await record(resolved) }; }
