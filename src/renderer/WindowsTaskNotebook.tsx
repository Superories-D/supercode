import React, { useEffect, useRef, useState } from "react";
import { NotebookPen, Save, Tag } from "lucide-react";
import type { Job } from "../shared/types";
import { Dialog } from "./Dialog";
import { CopyButton } from "./CopyButton";
import { errorText, t, useI18n } from "./i18n";
import { useWindowsWorkspace } from "./useWindowsWorkspace";
import { annotationSignature, parseTaskNoteDraft, taskLabels, taskNoteDraftKey } from "./windows-task-notes";

export function WindowsTaskNotebook({ job, close }: { job: Job; close: () => void }) {
  useI18n();
  const { state, store } = useWindowsWorkspace();
  const current = Object.hasOwn(state.value.annotations, job.id) ? state.value.annotations[job.id] : undefined;
  const [restored] = useState(() => { try { return parseTaskNoteDraft(sessionStorage.getItem(taskNoteDraftKey(job.id)), job.id); } catch { return undefined; } });
  const [base, setBase] = useState(restored?.base ?? annotationSignature(current));
  const [savedValues, setSavedValues] = useState({ notes: current?.notes || "", labels: current?.labels.join(", ") || "" });
  const [notes, setNotes] = useState(restored?.notes ?? current?.notes ?? "");
  const [labels, setLabels] = useState(restored?.labels ?? current?.labels.join(", ") ?? "");
  const [error, setError] = useState("");
  const [draftError, setDraftError] = useState(false);
  const [notice, setNotice] = useState(restored ? t("已恢复本窗口未保存的备注草稿") : "");
  const [closing, setClosing] = useState(false);
  const dirty = notes !== savedValues.notes || labels !== savedValues.labels || base !== annotationSignature(current);
  const draft = useRef({ notes, labels, base, dirty });
  draft.current = { notes, labels, base, dirty };
  const discarded = useRef(false);
  const flush = () => {
    if (discarded.current) return;
    try {
      if (draft.current.dirty) sessionStorage.setItem(taskNoteDraftKey(job.id), JSON.stringify({ version: 1, id: job.id, notes: draft.current.notes, labels: draft.current.labels, base: draft.current.base }));
      else sessionStorage.removeItem(taskNoteDraftKey(job.id));
      setDraftError(false);
    } catch { setDraftError(true); }
  };
  useEffect(() => { const timer = setTimeout(flush, 200); return () => clearTimeout(timer); }, [notes, labels, base, dirty]);
  useEffect(() => {
    const write = () => {
      if (discarded.current) return;
      try {
        if (draft.current.dirty) sessionStorage.setItem(taskNoteDraftKey(job.id), JSON.stringify({ version: 1, id: job.id, notes: draft.current.notes, labels: draft.current.labels, base: draft.current.base }));
        else sessionStorage.removeItem(taskNoteDraftKey(job.id));
      } catch { /* The visible draft warning covers normal operation; cleanup must not mask navigation. */ }
    };
    window.addEventListener("pagehide", write);
    return () => { write(); window.removeEventListener("pagehide", write); };
  }, [job.id]);
  const save = (andClose = false) => {
    setError("");
    try {
      const next = store.saveAnnotation(job.id, { notes, labels: taskLabels(labels) }, base);
      const nextLabels = next?.labels.join(", ") || "";
      setBase(annotationSignature(next)); setSavedValues({ notes: next?.notes || "", labels: nextLabels }); setNotes(next?.notes || ""); setLabels(nextLabels);
      draft.current = { notes: next?.notes || "", labels: nextLabels, base: annotationSignature(next), dirty: false };
      try { sessionStorage.removeItem(taskNoteDraftKey(job.id)); } catch {}
      setNotice(t("本机标签与备注已保存")); setClosing(false);
      if (andClose) close();
    } catch (cause) { setError(errorText(cause)); }
  };
  const loadSaved = () => {
    setBase(annotationSignature(current)); setNotes(current?.notes || ""); setLabels(current?.labels.join(", ") || ""); setSavedValues({ notes: current?.notes || "", labels: current?.labels.join(", ") || "" }); setError(""); setClosing(false); setNotice(t("已载入当前保存版本"));
  };
  return <Dialog title={t("标签与个人备注")} onClose={() => dirty ? setClosing(true) : close()}><form className="ww-dialog ww-notebook" data-testid="task-notebook" onSubmit={event => { event.preventDefault(); save(); }}>
    <h2><NotebookPen size={20}/>{t("标签与个人备注")}</h2><p className="ww-notebook-task">{job.title}</p><p>{t("备注保存在本机，便于你整理工作；不会自动加入模型消息或任务指令。")}</p>
    <label><span><Tag size={14}/>{t("本机标签")}</span><input aria-label={t("本机标签")} placeholder={t("例如：待复核, 发布, 客户演示")} value={labels} maxLength={512} onChange={event => { setLabels(event.target.value); setNotice(""); }}/><small>{t("用逗号分隔，最多 8 个标签，每个最多 32 个字符。")}</small></label>
    <label>{t("个人备注")}<textarea aria-label={t("个人备注")} rows={9} value={notes} maxLength={8000} onChange={event => { setNotes(event.target.value); setNotice(""); }}/><small>{notes.length}/8000 · {t(dirty ? "有未保存修改" : "已保存")}</small></label>
    {base !== annotationSignature(current) && <div className="wt-query-error"><p>{t("这条备注已有其他修改，保存前请对照当前版本。")}</p><details><summary>{t("查看当前保存版本")}</summary><p>{current?.labels.join(", ")}</p><pre>{current?.notes || t("没有已保存备注")}</pre></details><button type="button" onClick={() => { setBase(annotationSignature(current)); setSavedValues({ notes: current?.notes || "", labels: current?.labels.join(", ") || "" }); setError(""); setNotice(t("已对齐当前版本，请检查草稿后保存")); }}>{t("保留草稿并对齐当前版本")}</button><button type="button" onClick={() => setClosing(true)}>{t("其他处理方式")}</button></div>}
    {draftError && <p role="alert" className="wt-query-error">{t("临时草稿无法保存，请复制重要内容后再关闭窗口。")}</p>}
    {error && <p role="alert" className="wt-query-error">{error}</p>}{notice && <p role="status" className="wt-inline-status">{notice}</p>}
    {closing && <section className="ww-unsaved-confirm" aria-label={t("处理未保存修改")}><p>{t("当前备注尚未保存，选择继续编辑、保存，或放弃这次修改。")}</p><button type="button" onClick={() => setClosing(false)}>{t("继续编辑")}</button>{base !== annotationSignature(current) && <button type="button" onClick={loadSaved}>{t("放弃草稿并载入已保存版本")}</button>}<button type="button" onClick={() => { discarded.current = true; try { sessionStorage.removeItem(taskNoteDraftKey(job.id)); } catch {} close(); }}>{t("放弃修改并关闭")}</button><button type="button" className="ww-primary" onClick={() => save(true)}>{t("保存并关闭")}</button></section>}
    <footer><CopyButton text={[labels && `${t("本机标签")}: ${labels}`, notes].filter(Boolean).join("\n\n")} label={t("复制备注")}/><button type="button" onClick={() => dirty ? setClosing(true) : close()}>{t("关闭")}</button><button className="ww-primary" type="submit" disabled={!dirty}><Save size={14}/>{t("保存备注")}</button></footer>
  </form></Dialog>;
}
