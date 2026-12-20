import React, { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Bookmark, ChevronRight, History, LoaderCircle, RefreshCw, Search, X } from "lucide-react";
import type { Snapshot } from "../shared/types";
import { defaultWindowsNavigatorPreferences, windowsNavigationKey, type WindowsNavigationCatalog, type WindowsNavigationResolution, type WindowsNavigationTarget, type WindowsNavigationGroup } from "../shared/windows-navigation";
import { workvisitTarget, type WindowsWorkvisit } from "../shared/windows-workviews";
import { useWindowsWorkviews } from "./useWindowsWorkviews";
import { navigationResults, navigationKeyIndex, navigateAndRecord, navigationGroupLabels, type NavigationResult } from "./windows-navigation-model";
import { Dialog } from "./Dialog";
import { errorText, t, useI18n } from "./i18n";
import "./windows-work-navigator.css";
export interface WindowsWorkNavigatorProps {
  snapshot: Snapshot; call: (name: string, args?: unknown) => Promise<any>; open: boolean; onClose: () => void;
  onNavigate: (target: WindowsNavigationTarget) => Promise<void>; currentProjectId?: string;
  onHistoryIssue?: (message: string) => void;
}
export function WindowsWorkNavigator(props: WindowsWorkNavigatorProps) { return props.open && props.snapshot.platform === "win32" ? <WorkNavigatorContent {...props}/> : null; }
function WorkNavigatorContent(props: WindowsWorkNavigatorProps) {
  useI18n(); const prefs = useWindowsWorkviews(props.call), [catalog, setCatalog] = useState<WindowsNavigationCatalog>(), [reading, setReading] = useState(false);
  const [query, setQuery] = useState(""), [group, setGroup] = useState<WindowsNavigationGroup>("all"), [activeKey, setActiveKey] = useState(""), [hydrated, setHydrated] = useState(false);
  const [error, setError] = useState(""), [opening, setOpening] = useState(false), [opened, setOpened] = useState(false), [blockedTarget, setBlockedTarget] = useState<NavigationResult>();
  const alive = useRef(true), generation = useRef(0), lock = useRef(false), callRef = useRef(props.call), input = useRef<HTMLInputElement>(null); callRef.current = props.call;
  const load = async () => { const ticket = ++generation.current; if (alive.current) setReading(true); try { const next = await callRef.current("windows.navigation.catalog") as WindowsNavigationCatalog; if (!next || !Array.isArray(next.records) || !Array.isArray(next.issues)) throw Error(t("导航目录暂不可读取，请刷新后重试。")); if (alive.current && ticket === generation.current) { setCatalog(next); setError(""); } } catch (cause) { if (alive.current && ticket === generation.current) setError(errorText(cause)); } finally { if (alive.current && ticket === generation.current) setReading(false); } };
  useEffect(() => { alive.current = true; void load(); return () => { alive.current = false; generation.current++; }; }, []);
  useEffect(() => { if (!hydrated && prefs.loaded) { const saved = prefs.view?.navigator; if (saved) { setQuery(saved.query); setGroup(saved.group); setActiveKey(saved.focusedKey || ""); } setHydrated(true); } }, [prefs.loaded, prefs.view?.revision, hydrated]);
  useEffect(() => { if (!hydrated) return; const frame = requestAnimationFrame(() => input.current?.focus()); return () => cancelAnimationFrame(frame); }, [hydrated]);
  const preferences = prefs.view?.navigator || defaultWindowsNavigatorPreferences();
  const candidates = (catalog?.records || []).map(record => ({ ...record, title: t(record.title), subtitle: t(record.subtitle), keywords: `${record.keywords} ${record.title} ${t(navigationGroupLabels[record.group])}` }));
  const results = navigationResults(candidates, query, group, { preferences, history: prefs.view?.history || [], currentProjectId: props.currentProjectId, limit: 40 });
  const index = results.results.findIndex(record => record.key === activeKey), selected = index >= 0 ? results.results[index] : undefined;
  useEffect(() => { if (hydrated && !activeKey && results.results.length) setActiveKey(results.results[0].key); }, [hydrated, activeKey, results.results[0]?.key]);
  useEffect(() => { if (index >= 0) document.getElementById(`work-navigation-result-${index}`)?.scrollIntoView({ block: "nearest" }); }, [index]);
  useEffect(() => {
    if (!hydrated || !prefs.view || prefs.busy || prefs.pending || prefs.error || opening) return;
    if (query === preferences.query && group === preferences.group && (activeKey || undefined) === preferences.focusedKey) return;
    const timer = setTimeout(() => { void prefs.mutate("windows.workviews.navigator.preferences", { query, group, focusedKey: activeKey || undefined }); }, 700); return () => clearTimeout(timer);
  }, [hydrated, query, group, activeKey, prefs.view?.revision, prefs.busy, prefs.pending, prefs.error, opening]);
  const navigate = async (record: NavigationResult) => {
    if (lock.current) return; lock.current = true; setOpening(true); setOpened(false); setError(""); setBlockedTarget(undefined);
    try {
      await prefs.waitForIdle();
      if (prefs.view && !prefs.pending) await prefs.mutate("windows.workviews.navigator.preferences", { query, group, focusedKey: record.key });
      const result = await navigateAndRecord(
        async () => await callRef.current("windows.navigation.resolve", { target: record.target }) as WindowsNavigationResolution,
        async resolved => { await props.onNavigate(resolved.target); if (alive.current) setOpened(true); },
        async resolved => { await prefs.waitForIdle(); const result = await prefs.mutate(record.historyEntryId ? "windows.workviews.history.move" : "windows.workviews.navigator.visit", record.historyEntryId ? { entryId: record.historyEntryId } : { target: resolved.target, label: t(resolved.title), detail: t(resolved.subtitle) }); return !!result; },
      );
      if (!result.recorded) { const message = t("工作位置已打开，但统一位置历史尚未保存；可重试原记录请求。"); props.onHistoryIssue?.(message); if (alive.current) setError(message); if (props.onHistoryIssue) props.onClose(); }
      else props.onClose();
    } catch (cause) { if (alive.current) { setError(errorText(cause)); setBlockedTarget(record); } }
    finally { lock.current = false; if (alive.current) setOpening(false); }
  };
  const fromVisit = (visit: WindowsWorkvisit): NavigationResult => { const target = workvisitTarget(visit), actual = candidates.find(record => record.key === windowsNavigationKey(target)); return { ...(actual || { key: windowsNavigationKey(target), target, title: visit.label || t("原工作位置"), subtitle: visit.detail || "", keywords: "", group: "tools" as const, orphan: true }), key: `history:${visit.id}`, historyEntryId: visit.id }; };
  const setScope = (value: WindowsNavigationGroup) => { setGroup(value); setActiveKey(""); setBlockedTarget(undefined); input.current?.focus(); };
  const pinned = selected && preferences.pins.some(pin => windowsNavigationKey(pin.target) === windowsNavigationKey(selected.target));
  const previous = prefs.view && prefs.view.historyIndex > 0 ? prefs.view.history[prefs.view.historyIndex - 1] : undefined, next = prefs.view && prefs.view.historyIndex < prefs.view.history.length - 1 ? prefs.view.history[prefs.view.historyIndex + 1] : undefined;
  const persistence = (prefs.error || prefs.pending || prefs.view?.issue) && <div className="wwn-notice" role={prefs.error ? "alert" : "status"}><p>{prefs.error || (prefs.pending ? t("统一导航有一条保存结果尚未确认。") : prefs.view?.issue)}</p><div>{prefs.pending && <button type="button" disabled={prefs.busy || opening} onClick={() => void prefs.retry()}>{t("重试原请求")}</button>}<button type="button" disabled={prefs.busy || opening} onClick={() => void prefs.load(true)}>{t("读取保存记录并重新确认")}</button></div></div>;
  return <Dialog title={t("统一工作导航")} busy={opening} onClose={props.onClose}><div className="windows-work-navigator" data-testid="windows-work-navigator">
    <header className="wwn-search"><Search size={20}/><input ref={input} data-testid="work-navigator-query" role="combobox" aria-label={t("搜索工作入口、目标与资料")} aria-expanded="true" aria-controls="work-navigator-results" aria-autocomplete="list" aria-activedescendant={selected ? `work-navigation-result-${index}` : undefined} value={query} maxLength={500} disabled={opening || !hydrated} placeholder={t("搜索项目、目标、执行、交接、决策或资料…")} onChange={event => { setQuery(event.target.value); setActiveKey(""); setBlockedTarget(undefined); }} onKeyDown={event => {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = navigationKeyIndex(event.key, index, results.results.length, { query, composing: event.nativeEvent.isComposing, keyCode: event.nativeEvent.keyCode });
      if (target !== undefined) { event.preventDefault(); setActiveKey(results.results[target].key); }
      else if (event.key === "Enter" && selected) { event.preventDefault(); void navigate(selected); }
    }}/>{query && <button type="button" aria-label={t("清除导航搜索")} disabled={opening} onClick={() => { setQuery(""); setActiveKey(""); input.current?.focus(); }}><X size={15}/></button>}<kbd>Ctrl K</kbd></header>
    <div className="wwn-toolbar"><label><span>{t("查找范围")}</span><select aria-label={t("导航查找范围")} value={group} disabled={opening} onChange={event => setScope(event.target.value as WindowsNavigationGroup)}>{Object.entries(navigationGroupLabels).map(([group, label]) => <option value={group} key={group}>{t(label)}</option>)}</select></label><div className="wwn-history"><button type="button" title={t("返回上一个实际打开位置")} aria-label={t("返回上一个实际打开位置")} disabled={!previous || opening} onClick={() => previous && void navigate(fromVisit(previous))}><ArrowLeft size={15}/></button><button type="button" title={t("前往下一个实际打开位置")} aria-label={t("前往下一个实际打开位置")} disabled={!next || opening} onClick={() => next && void navigate(fromVisit(next))}><ArrowRight size={15}/></button><button type="button" title={t("实际打开历史")} aria-label={t("实际打开历史")} aria-pressed={group === "history"} disabled={opening} onClick={() => setScope("history")}><History size={15}/></button><button type="button" title={t("刷新导航目录")} aria-label={t("刷新导航目录")} disabled={opening || reading} onClick={() => void load()}><RefreshCw size={15} className={reading ? "spin" : ""}/></button></div></div>
    {catalog?.issues.length ? <div className="wwn-notice" role="status"><strong>{t("部分导航来源尚未读取完整。")}</strong>{catalog.issues.map((issue, index) => <p key={index}>{t(issue.source)} · {t(issue.message)}</p>)}</div> : null}{persistence}{error && <div className="wwn-notice" role="alert"><p>{error}</p>{blockedTarget && <div><button type="button" disabled={opening} onClick={() => void navigate(blockedTarget)}>{t("重新核对并定位")}</button>{blockedTarget.historyEntryId && <button type="button" disabled={prefs.busy || !!prefs.pending || opening} onClick={() => void prefs.mutate("windows.workviews.history.remove", { entryId: blockedTarget.historyEntryId }).then(result => { if (result) { setBlockedTarget(undefined); setError(""); setActiveKey(""); } })}>{t("移除失效位置记录")}</button>}</div>}{opened && <button type="button" onClick={props.onClose}>{t("已打开，关闭导航")}</button>}</div>}
    <div className="wwn-results" id="work-navigator-results" role="listbox" aria-label={t("工作导航结果")} aria-busy={reading} data-testid="work-navigator-results">
      {!catalog ? <div className="wwn-empty">{reading ? <LoaderCircle size={24} className="spin"/> : <Search size={24}/>}<h3>{t(reading ? "正在读取真实工作入口…" : "导航来源尚未就绪")}</h3><p>{t("项目与记录会从所属工作域读取。")}</p></div> : !results.results.length ? <div className="wwn-empty"><Search size={25}/><h3>{t("没有匹配的工作入口")}</h3><p>{t("调整查找范围、缩短查询，或重新读取缺失的来源。")}</p></div> : results.results.map((record, index) => <button type="button" id={`work-navigation-result-${index}`} key={record.key} role="option" aria-selected={record.key === activeKey} className="wwn-result" tabIndex={-1} disabled={opening} data-navigation-key={record.key} onMouseDown={event => event.preventDefault()} onMouseEnter={() => !opening && setActiveKey(record.key)} onClick={() => { setActiveKey(record.key); void navigate(record); }}><span className="wwn-group">{t(navigationGroupLabels[record.group])}</span><span className="wwn-result-text"><strong>{record.title}</strong><small>{record.subtitle}{record.archived ? ` · ${t("已归档")}` : ""}{record.unavailable ? ` · ${t("需重新核对")}` : ""}</small></span>{preferences.pins.some(pin => windowsNavigationKey(pin.target) === windowsNavigationKey(record.target)) && <Bookmark size={13}/>}<ChevronRight size={15}/></button>)}
    </div>
    {activeKey && !selected && catalog && results.results.length > 0 && <p className="wwn-caption" role="status">{t("上次选择不在当前结果中。请用方向键或鼠标重新选择，回车不会打开替代位置。")}</p>}
    {selected && <div className="wwn-selection"><div><strong>{selected.title}</strong><small>{selected.unavailable ? t(selected.unavailable) : selected.orphan ? t("目录尚未找到原位置，打开前会重新核对身份。") : t("打开前核对原身份，并保留未保存草稿。")}</small></div><button type="button" data-testid="work-navigator-pin" aria-pressed={!!pinned} disabled={opening || prefs.busy || !prefs.view || !!prefs.pending} onClick={() => void prefs.mutate("windows.workviews.navigator.pin", { target: selected.target, label: selected.title, detail: selected.subtitle, pinned: !pinned })}><Bookmark size={14}/>{t(pinned ? "取消固定" : "固定入口")}</button><button type="button" className="wwn-open" data-testid="work-navigator-open" disabled={opening} onClick={() => void navigate(selected)}>{opening ? <LoaderCircle size={14} className="spin"/> : <ArrowRight size={14}/>}<span>{t("打开")}</span></button></div>}
    <footer><span>{t("↑ ↓ 选择 · Enter 打开 · Tab 切换控件 · Esc 关闭")}</span><span>{catalog ? t("当前匹配 {total} 项，显示 {count} 项", { total: results.total, count: results.results.length }) : t("正在核对目录")}</span></footer>
  </div></Dialog>;
}
