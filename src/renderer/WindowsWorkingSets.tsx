import React, { useMemo, useState } from "react";
import { ArrowRight, ChevronDown, Layers, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import type { Job } from "../shared/types";
import { Dialog } from "./Dialog";
import { errorText, t, useI18n } from "./i18n";
import { useWindowsWorkspace } from "./useWindowsWorkspace";
import { WorkspaceStorageNotice } from "./WindowsSavedViews";
import type { WorkspaceSet } from "./windows-workspace-store";
import { resolveWorkspaceSet, workspaceStates } from "./windows-workspace";

export function WorkspaceSetEditor({ jobs, item, seedIds = [], close, saved }: { jobs: Job[]; item?: WorkspaceSet; seedIds?: string[]; close: () => void; saved?: (item?: WorkspaceSet) => void }) {
  useI18n();
  const { store } = useWindowsWorkspace();
  const [name, setName] = useState(item?.name || "");
  const [ids, setIds] = useState(item?.jobIds || [...new Set(seedIds)]);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [error, setError] = useState(seedIds.length > 50 ? t("工作集最多 50 个会话，请缩小选择范围") : "");
  const [remove, setRemove] = useState(false);
  const candidates = useMemo(() => jobs.filter(job => `${job.title} ${job.projectCwd || ""} ${job.cwd}`.toLowerCase().includes(query.toLowerCase())).sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)), [jobs, query]);
  const pages = Math.max(1, Math.ceil(candidates.length / 30));
  const currentPage = Math.min(page, pages - 1);
  const visible = candidates.slice(currentPage * 30, (currentPage + 1) * 30);
  const resolution = resolveWorkspaceSet(ids, jobs);
  return <Dialog title={t(item ? "编辑工作集" : "创建工作集")} onClose={close}>
    <form className="ww-dialog ww-set-editor" data-testid="workspace-set-editor" onSubmit={event => {
      event.preventDefault(); setError("");
      try { const result = store.saveSet(name, ids, item && { id: item.id, revision: item.revision }); saved?.(result); close(); }
      catch (cause) { setError(errorText(cause)); }
    }}><h2>{t(item ? "编辑工作集" : "创建工作集")}</h2><p>{t("把常用会话保存为一组，随时继续其中的工作。保存和打开工作集不会启动任务。")}</p>
      <label>{t("工作集名称")}<input required maxLength={60} autoFocus value={name} onChange={event => setName(event.target.value)}/></label>
      <label className="ww-set-search"><span><Search size={14}/>{t("查找要加入的会话")}</span><input aria-label={t("查找要加入的会话")} maxLength={200} value={query} onChange={event => { setQuery(event.target.value); setPage(0); }}/></label>
      <div className="ww-set-selection"><span role="status">{t("已选 {count}/50 个会话", { count: ids.length })}</span><button type="button" onClick={() => { const next = [...new Set([...ids, ...visible.map(job => job.id)])]; if (next.length > 50) setError(t("工作集最多 50 个会话，请缩小选择范围")); else { setIds(next); setError(""); } }}>{t("选择此页")}</button><button type="button" disabled={!ids.length} onClick={() => setIds([])}>{t("清除选择")}</button></div>
      <div className="ww-set-candidates">{visible.map(job => <label key={job.id}><input type="checkbox" checked={ids.includes(job.id)} disabled={!ids.includes(job.id) && ids.length >= 50} onChange={event => setIds(previous => event.target.checked ? [...previous, job.id] : previous.filter(id => id !== job.id))}/><span><strong>{job.title}</strong><small>{job.projectCwd || job.cwd} · {t(job.archived ? "已归档" : workspaceStates[job.state])}</small></span></label>)}{!visible.length && <p>{t("没有匹配的聊天")}</p>}</div>
      <div className="ww-set-pagination"><button type="button" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>{t("上一页")}</button><span>{t("第 {page} / {total} 页", { page: currentPage + 1, total: pages })}</span><button type="button" disabled={currentPage >= pages - 1} onClick={() => setPage(currentPage + 1)}>{t("下一页")}</button></div>
      {resolution.missing.length > 0 && <div className="ww-set-missing"><p>{t("{count} 个已保存会话暂不可用，保留原 ID，不会绑定到同名会话。", { count: resolution.missing.length })}</p><button type="button" onClick={() => setIds(previous => previous.filter(id => !resolution.missing.includes(id)))}><X size={13}/>{t("从工作集中移除不可用项")}</button></div>}
      {error && <p className="wt-query-error" role="alert">{error}</p>}<footer><button type="button" onClick={close}>{t("取消")}</button><button type="submit" className="ww-primary" disabled={!name.trim() || !ids.length || ids.length > 50}>{t("保存工作集")}</button></footer>
      {item && <div className="wt-remove-view">{!remove ? <button type="button" onClick={() => setRemove(true)}><Trash2 size={13}/>{t("删除工作集")}</button> : <><p>{t("只删除工作集，会话和文件会保留。")}</p><button type="button" onClick={() => { try { store.removeSet(item.id, item.revision); saved?.(); close(); } catch (cause) { setError(errorText(cause)); } }}>{t("确认删除工作集")}</button><button type="button" onClick={() => setRemove(false)}>{t("取消")}</button></>}</div>}
    </form>
  </Dialog>;
}

export function WindowsWorkingSets({ jobs, open }: { jobs: Job[]; open: (job: Job) => void }) {
  useI18n();
  const { state, store } = useWindowsWorkspace();
  const [expanded, setExpanded] = useState("");
  const [edit, setEdit] = useState<{ item?: WorkspaceSet }>();
  const current = state.value.sets.find(item => item.id === expanded);
  const resolution = current && resolveWorkspaceSet(current.jobIds, jobs);
  return <section className="ww-working-sets" data-testid="windows-working-sets" aria-label={t("工作集")}>
    <WorkspaceStorageNotice state={state} retry={store.refresh}/>
    <div className="ww-section-heading"><h2><Layers size={18}/>{t("工作集")}</h2><button onClick={() => setEdit({})}><Plus size={14}/>{t("创建工作集")}</button></div>
    {!state.value.sets.length && <p className="ww-set-intro">{t("将跨项目的常用会话存成一组，下次回来直接继续。")}</p>}
    <div className="ww-set-chips">{state.value.sets.map(item => <button key={item.id} aria-expanded={expanded === item.id} onClick={() => setExpanded(expanded === item.id ? "" : item.id)}><Layers size={14}/><span>{item.name}</span><small>{item.jobIds.length}</small><ChevronDown size={13}/></button>)}</div>
    {current && resolution && <div className="ww-open-set"><header><strong>{current.name}</strong><button onClick={() => setEdit({ item: current })}><Pencil size={13}/>{t("编辑工作集")}</button></header><div>{resolution.jobs.map(job => <button key={job.id} onClick={() => open(job)}><span><strong>{job.title}</strong><small>{job.projectCwd || job.cwd} · {t(job.archived ? "已归档" : workspaceStates[job.state])}</small></span><ArrowRight size={14}/></button>)}</div>{resolution.missing.length > 0 && <p role="status">{t("{count} 个已保存会话暂不可用，保留原 ID，不会绑定到同名会话。", { count: resolution.missing.length })}</p>}</div>}
    {edit && <WorkspaceSetEditor jobs={jobs} item={edit.item} close={() => setEdit(undefined)} saved={item => setExpanded(item?.id || "")}/>}
  </section>;
}
