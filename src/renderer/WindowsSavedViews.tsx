import React, { useState } from "react";
import { Bookmark, Pencil, Plus, Trash2 } from "lucide-react";
import { Dialog } from "./Dialog";
import { errorText, t, useI18n } from "./i18n";
import type { TaskView } from "./windows-task-query";
import { sameTaskView, type SavedTaskView, type WorkspaceRead } from "./windows-workspace-store";
import { useWindowsWorkspace } from "./useWindowsWorkspace";

export function WorkspaceStorageNotice({ state, retry }: { state: WorkspaceRead; retry: () => void }) {
  if (!state.warning) return null;
  return <div className="ww-notice wt-storage-notice" role="status"><span>{t(state.warning === "recovered" ? "已从上一代本机记录恢复工作台数据；下次保存会修复当前记录。" : state.warning === "corrupt" ? "本机工作台数据无法读取，原数据已保留；任务和聊天不受影响。" : "本机存储暂不可用，工作台偏好尚未读取。")}</span><button onClick={retry}>{t("重试")}</button></div>;
}

export function WindowsSavedViews({ view, change }: { view: TaskView; change: (view: TaskView) => void }) {
  useI18n();
  const { state, store } = useWindowsWorkspace();
  const [edit, setEdit] = useState<{ item?: SavedTaskView; name: string }>();
  const [error, setError] = useState("");
  const [remove, setRemove] = useState(false);
  const [notice, setNotice] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const selected = state.value.views.find(item => item.id === selectedId);
  const active = selected && sameTaskView(selected.view, view) ? selected : state.value.views.find(item => sameTaskView(item.view, view));
  const editingTarget = selected || active;
  const begin = (item?: SavedTaskView) => { setEdit({ item, name: item?.name || "" }); setError(""); setRemove(false); setNotice(""); };
  return <section className="wt-saved-views" data-testid="windows-saved-views" aria-label={t("保存的任务视图")}>
    <WorkspaceStorageNotice state={state} retry={store.refresh}/>
    <div className="wt-views-toolbar"><span><Bookmark size={14}/>{t("我的视图")}</span><div className="wt-view-chips">{state.value.views.map(item => <button key={item.id} aria-pressed={active?.id === item.id} onClick={() => { setSelectedId(item.id); change(item.view); setNotice(""); }}>{item.name}</button>)}</div><button onClick={() => begin()}><Plus size={13}/>{t("保存当前视图")}</button>{editingTarget && <button aria-label={t("编辑视图 {name}", { name: editingTarget.name })} onClick={() => begin(editingTarget)}><Pencil size={13}/>{t(sameTaskView(editingTarget.view, view) ? "编辑" : "更新所选视图")}</button>}</div>
    {notice && <p className="wt-inline-status" role="status">{notice}</p>}
    {edit && <Dialog title={t(edit.item ? "编辑任务视图" : "保存任务视图")} onClose={() => setEdit(undefined)}><form className="ww-dialog" onSubmit={event => {
      event.preventDefault(); setError("");
      try { const saved = store.saveView(edit.name, view, edit.item && { id: edit.item.id, revision: edit.item.revision }); setSelectedId(saved.id); setNotice(t("视图已保存：{name}", { name: saved.name })); setEdit(undefined); }
      catch (cause) { setError(errorText(cause)); }
    }}><h2>{t(edit.item ? "编辑任务视图" : "保存任务视图")}</h2><p>{t("保存当前查询、项目和状态筛选；会话内容和运行权限保持独立。")}</p><label>{t("视图名称")}<input required maxLength={60} autoFocus value={edit.name} onChange={event => setEdit({ ...edit, name: event.target.value })}/></label><div className="wt-view-preview"><span>{t("当前查询")}</span><code>{view.query || t("无文本限制")}</code><span>{t("项目")}</span><code>{view.project || t("全部项目")}</code></div>{error && <p role="alert" className="wt-query-error">{error}</p>}<footer><button type="button" onClick={() => setEdit(undefined)}>{t("取消")}</button><button className="ww-primary" disabled={!edit.name.trim()} type="submit">{t("保存")}</button></footer>{edit.item && <div className="wt-remove-view">{!remove ? <button type="button" onClick={() => setRemove(true)}><Trash2 size={13}/>{t("删除这个视图")}</button> : <><p>{t("只删除这个筛选视图，任务和聊天记录会保留。")}</p><button type="button" onClick={() => { try { store.removeView(edit.item!.id, edit.item!.revision); setEdit(undefined); setNotice(t("视图已删除")); } catch (cause) { setError(errorText(cause)); } }}>{t("确认删除视图")}</button><button type="button" onClick={() => setRemove(false)}>{t("取消")}</button></>}</div>}</form></Dialog>}
  </section>;
}
