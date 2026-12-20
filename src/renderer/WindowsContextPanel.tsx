import React, { useEffect, useRef, useState } from "react";
import { Archive, BookOpen, Check, ChevronRight, Copy, Download, FileText, History, Plus, RefreshCw, Search, Upload } from "lucide-react";
import type { ContextView, ContextPack, ContextPreview, ContextComparison, KnowledgeNote, KnowledgeSearchResult } from "../shared/windows-context";
import { knowledgeContentSchema, knowledgeSaveInputSchema, type KnowledgeSaveInput } from "../shared/windows-context";
import type { Job } from "../shared/types";
import type { WindowsRecordIntent, WindowsRecordHandled } from "../shared/windows-navigation";
import { resolveContextNavigation } from "./windows-context-navigation";
import { Dialog } from "./Dialog";
import { CopyButton } from "./CopyButton";
import { t, useI18n, errorText, formatDate } from "./i18n";
import "./windows-context.css";

type Call = (name: string, args?: unknown) => Promise<any>;
type Draft = { id?: string; kind: KnowledgeNote["kind"]; title: string; body: string; tags: string; source: string };
const noteKinds = { decision: "决策", specification: "规范", finding: "发现", note: "笔记" };
const comparisonLabels = { current: "与来源一致", changed: "来源已变化", missing: "来源已丢失", unverified: "无法复核", archived: "来源已归档" };
const emptyDraft = (): Draft => ({ kind: "decision", title: "", body: "", tags: "", source: "" });

export function WindowsContextPanel({ projectId, workId, jobs = [], call, selectedPackIds = [], onSelection, initialRecord, onRecordHandled }: {
  projectId: string; workId?: string; jobs?: Job[]; call: Call; selectedPackIds?: string[]; onSelection?: (ids: string[]) => Promise<unknown>;
  initialRecord?: WindowsRecordIntent; onRecordHandled?: WindowsRecordHandled;
}) {
  useI18n();
  const draftKey = `relay.windows.knowledge-draft:${projectId}:${workId || "project"}`;
  const [draftOwner, setDraftOwner] = useState(draftKey);
  const [view, setView] = useState<ContextView>(), [tab, setTab] = useState<"packs" | "knowledge" | "search">("packs");
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  const [draft, setDraft] = useState<Draft>(), [selected, setSelected] = useState<ContextPack>();
  const [capture, setCapture] = useState(false), [title, setTitle] = useState(""), [paths, setPaths] = useState(""), [noteIds, setNoteIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<ContextPreview>(), [comparison, setComparison] = useState<ContextComparison>();
  const [importPreview, setImportPreview] = useState<{ previewId: string; expiresAt: number; pack: ContextPack }>();
  const [archived, setArchived] = useState(false), [query, setQuery] = useState(""), [results, setResults] = useState<KnowledgeSearchResult[]>();
  const live = useRef(true), lock = useRef(false), generation = useRef(0), callRef = useRef(call); callRef.current = call;
  const [noteRequest, setNoteRequest] = useState<KnowledgeSaveInput>();
  const [navigationNote, setNavigationNote] = useState<KnowledgeNote>(), [recordPending, setRecordPending] = useState<WindowsRecordIntent>();
  const recordGeneration = useRef(0), recordHandled = useRef(""), callbackRef = useRef(onRecordHandled); callbackRef.current = onRecordHandled;
  const load = async () => {
    const ticket = ++generation.current, value = await callRef.current("windows.context.list");
    if (live.current && ticket === generation.current) setView(value);
  };
  const run = async (fn: () => Promise<void>) => {
    if (lock.current) return; lock.current = true; setBusy(true); setError(""); setNotice("");
    try { await fn(); } catch (error) { if (live.current) setError(errorText(error)); }
    finally { lock.current = false; if (live.current) setBusy(false); }
  };
  useEffect(() => {
    live.current = true; setDraftOwner(draftKey); setView(undefined); setDraft(undefined); setNoteRequest(undefined); setSelected(undefined); setPreview(undefined); setComparison(undefined);
    void load().catch(error => { if (live.current) setError(errorText(error)); });
    try { const raw = localStorage.getItem(draftKey); if (raw && raw.length < 40000) {
      const value = JSON.parse(raw); if (["decision", "specification", "finding", "note"].includes(value.kind) && [value.title, value.body, value.tags, value.source].every(v => typeof v === "string")) setDraft(value);
    } } catch { setError(t("输入草稿无法读取，请重新检查未保存内容。")); }
    try {
      const raw = localStorage.getItem(draftKey + ":pending");
      if (raw && raw.length < 100000) {
        const saved = knowledgeSaveInputSchema.parse(JSON.parse(raw));
        if (saved.note.projectId !== projectId || !saved.requestId) throw Error("Wrong project");
        setNoteRequest(saved); setDraft({ id: saved.id, kind: saved.note.kind, title: saved.note.title, body: saved.note.body, tags: saved.note.tags.join(", "), source: saved.note.sources[0]?.jobId ?? "" }); setTab("knowledge");
      }
    } catch { setError(t("待确认知识保存无法恢复，请核对已保存记录后再操作。")); }
    return () => { live.current = false; generation.current++; };
  }, [projectId, workId]);
  useEffect(() => {
    if (!draft || draftOwner !== draftKey) return;
    const timer = setTimeout(() => { try { localStorage.setItem(draftKey, JSON.stringify(draft)); } catch { setError(t("输入草稿无法保存，请先复制内容再离开。")); } }, 250);
    return () => clearTimeout(timer);
  }, [draft, draftKey, draftOwner]);
  useEffect(() => {
    if (!initialRecord || recordHandled.current === initialRecord.requestId) return;
    const intent = initialRecord, ticket = ++recordGeneration.current; let active = true;
    void callRef.current("windows.context.list").then((next: ContextView) => {
      if (!active || !live.current || ticket !== recordGeneration.current) return;
      if (!next || !Array.isArray(next.notes) || !Array.isArray(next.packs) || next.issue) throw Error(next?.issue || t("资料导航返回的数据无法识别。"));
      const resolved = resolveContextNavigation(next, projectId, intent); setView(next); setArchived(resolved.record.archivedAt !== undefined);
      if (resolved.kind === "note") { setNavigationNote(resolved.record); setSelected(undefined); setTab("knowledge"); }
      else { setSelected(resolved.record); setNavigationNote(undefined); setComparison(undefined); setTab("packs"); }
      setRecordPending(intent);
    }).catch(cause => { if (active && live.current && ticket === recordGeneration.current) { setError(errorText(cause)); recordHandled.current = intent.requestId; callbackRef.current?.(intent.requestId, cause instanceof Error && cause.message.includes("不存在或不属于") ? "missing" : "failed"); } });
    return () => { active = false; };
  }, [initialRecord?.requestId, projectId]);
  useEffect(() => {
    if (!recordPending || (recordPending.kind === "note" ? navigationNote?.id : selected?.id) !== recordPending.id) return;
    const intent = recordPending, frame = requestAnimationFrame(() => { if (live.current && recordHandled.current !== intent.requestId) { recordHandled.current = intent.requestId; callbackRef.current?.(intent.requestId, "opened"); setRecordPending(undefined); } });
    return () => cancelAnimationFrame(frame);
  }, [recordPending?.requestId, navigationNote?.id, selected?.id]);
  const notes = (view?.notes || []).filter(note => note.projectId === projectId && (archived || !note.archivedAt));
  const availableNotes = (view?.notes || []).filter(note => note.projectId === projectId && !note.archivedAt);
  const packs = (view?.packs || []).filter(pack => pack.projectId === projectId && (archived || !pack.archivedAt));
  const chooseNote = (note: KnowledgeNote) => { if (noteRequest) return; setDraft({ id: note.id, kind: note.kind, title: note.title, body: note.body, tags: note.tags.join(", "), source: note.sources[0]?.jobId || "" }); setTab("knowledge"); };
  const acceptView = (next: ContextView) => { if (live.current) setView(next); };
  const saveNote = () => run(async () => {
    if (!draft || !view) return;
    const source = jobs.find(job => job.id === draft.source);
    const previous = draft.id ? view.notes.find(note => note.id === draft.id) : undefined;
    const owner = previous ? previous.workId : workId;
    const note = knowledgeContentSchema.parse({ projectId, ...(owner ? { workId: owner } : {}),
      kind: draft.kind, title: draft.title, body: draft.body, tags: [...new Set(draft.tags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean))],
      sources: source ? [{ jobId: source.id, label: source.title }] : previous?.sources || [] });
    const payload = noteRequest ?? { revision: view.revision, requestId: crypto.randomUUID(), ...(draft.id ? { id: draft.id } : {}), note };
    setNoteRequest(payload); localStorage.setItem(draftKey + ":pending", JSON.stringify(payload));
    const value = await callRef.current("windows.context.note.save", payload);
    acceptView(value.view); setDraft(undefined); setNoteRequest(undefined);
    try { localStorage.removeItem(draftKey); localStorage.removeItem(draftKey + ":pending"); } catch { setError(t("输入草稿无法保存，请先复制内容再离开。")); }
    setNotice(t("知识记录已保存，下次运行只会使用你明确选入的记录。"));
  });
  const togglePack = (pack: ContextPack) => run(async () => {
    if (!onSelection) return;
    const next = selectedPackIds.includes(pack.id) ? selectedPackIds.filter(id => id !== pack.id) : [...selectedPackIds, pack.id];
    await onSelection(next); setNotice(t("资料选择已加入目标草稿，请保存目标后准备执行。"));
  });
  return <section className="windows-context-panel" data-testid="windows-context-panel">
    <header className="wc-heading"><div><p className="wc-eyebrow">CONTEXT & KNOWLEDGE</p><h2>{t("把可靠的资料带入下一轮工作")}</h2><p>{t("固定文件版本，记录决策来源，在发送前核对实际使用的内容。")}</p></div>
      <button type="button" disabled={busy} onClick={() => void run(load)}><RefreshCw size={16}/>{t("刷新")}</button></header>
    <nav className="wc-tabs" aria-label={t("资料视图")}>{([["packs", "上下文包", BookOpen], ["knowledge", "项目知识", FileText], ["search", "检索资料", Search]] as const).map(([id, label, Icon]) => <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}><Icon size={16}/>{t(label)}</button>)}</nav>
    {error && <div className="wc-error" role="alert"><p>{error}</p><button disabled={busy} onClick={() => void run(load)}>{t("重新读取最新记录")}</button>{draft && <CopyButton text={draft.body} label={t("复制未保存内容")}/>}</div>}
    {noteRequest && <div className="wc-error"><p>{t("这条知识保存仍待确认，重试会使用原请求和原内容。")}</p><button disabled={busy} onClick={() => void saveNote()}>{t("重试同一知识保存")}</button><button disabled={busy} onClick={() => void run(async () => { await load(); setNoteRequest(undefined); localStorage.removeItem(draftKey + ":pending"); setNotice(t("已重新读取记录，请核对是否已经保存后再编辑。")); })}>{t("核对记录并停止重试")}</button></div>}{notice && <p className="wc-notice" role="status"><Check size={16}/>{notice}</p>}
    {!view && !error && <p role="status">{t("正在读取项目资料…")}</p>}
    {view && <>
      <div className="wc-toolbar"><label><input type="checkbox" checked={archived} onChange={event => setArchived(event.target.checked)}/>{t("包含归档记录")}</label><small>{t("存储版本 {revision}", { revision: view.revision })}</small>
        {tab === "packs" && <><button disabled={busy} onClick={() => void run(async () => { const value = await callRef.current("windows.context.import.preview", { projectId }); if (value) setImportPreview(value); })}><Upload size={15}/>{t("导入资料包")}</button><button className="wc-primary" onClick={() => { setCapture(true); setPreview(undefined); }}><Plus size={16}/>{t("制作上下文包")}</button></>}
        {tab === "knowledge" && <button className="wc-primary" disabled={busy || !!noteRequest} onClick={() => setDraft(emptyDraft())}><Plus size={16}/>{t("记录新决策")}</button>}
      </div>
      {tab === "packs" && <div className="wc-pack-list">{!packs.length ? <div className="wc-empty"><BookOpen size={34}/><h3>{t("让下一次执行知道你已经知道的事情")}</h3><p>{t("选择规范、说明文件和项目决策，生成可核对版本的上下文包。")}</p><button onClick={() => setCapture(true)}>{t("制作第一个上下文包")}</button></div> : packs.map(pack => <article className="wc-pack" key={pack.id} data-selected={selectedPackIds.includes(pack.id)}><div className="wc-pack-mark"><BookOpen size={22}/></div><div><h3>{pack.title}</h3><p>{t("{files} 个文件 · {notes} 条知识", { files: pack.files.length, notes: pack.notes.length })} · {formatDate(pack.createdAt)}</p><code>{pack.fingerprint.slice(0, 16)}</code><small>{t(pack.origin === "imported" ? "导入的固定资料" : "本机文件快照")}</small>{pack.archivedAt && <span className="wc-badge">{t("已归档")}</span>}</div><div className="wc-pack-actions"><button onClick={() => { setSelected(pack); setComparison(undefined); }}>{t("查看内容")}<ChevronRight size={14}/></button>{onSelection && !pack.archivedAt && <button disabled={busy} aria-pressed={selectedPackIds.includes(pack.id)} onClick={() => void togglePack(pack)}>{t(selectedPackIds.includes(pack.id) ? "已用于本目标" : "用于本目标")}</button>}</div></article>)}</div>}
      {tab === "knowledge" && <div className="wc-knowledge-grid"><section>{!notes.length && <div className="wc-empty"><FileText size={30}/><h3>{t("记录判断，也记录它的来源")}</h3><p>{t("规范、发现和决策会留在项目中，只有加入上下文包后才会交给模型。")}</p></div>}{notes.map(note => <article key={note.id} className="wc-note"><div><span className="wc-badge">{t(noteKinds[note.kind])}</span><small>{formatDate(note.updatedAt)}</small></div><button className="wc-note-title" onClick={() => chooseNote(note)}>{note.title}</button><p>{note.body.slice(0, 220)}</p><footer>{note.tags.map(tag => <span key={tag}>#{tag}</span>)}<button disabled={busy} onClick={() => void run(async () => acceptView(await callRef.current("windows.context.archive", { revision: view.revision, id: note.id, kind: "note", archived: !note.archivedAt })))}>{t(note.archivedAt ? "恢复记录" : "归档记录")}</button></footer></article>)}</section>
        {draft && <form className="wc-editor" onSubmit={event => { event.preventDefault(); void saveNote(); }}><h3>{t(draft.id ? "编辑知识记录" : "记录新决策")}</h3><fieldset disabled={busy || !!noteRequest}><label>{t("记录类型")}<select value={draft.kind} onChange={event => setDraft({ ...draft, kind: event.target.value as Draft["kind"] })}>{Object.entries(noteKinds).map(([key, label]) => <option value={key} key={key}>{t(label)}</option>)}</select></label><label>{t("标题")}<input required maxLength={160} value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })}/></label><label>{t("内容与理由")}<textarea required rows={10} maxLength={32000} value={draft.body} onChange={event => setDraft({ ...draft, body: event.target.value })}/></label><label>{t("标签，以逗号分隔")}<input value={draft.tags} onChange={event => setDraft({ ...draft, tags: event.target.value })}/></label><label>{t("关联来源任务")}<select value={draft.source} onChange={event => setDraft({ ...draft, source: event.target.value })}><option value="">{t("用户记录")}</option>{jobs.map(job => <option key={job.id} value={job.id}>{job.title}</option>)}</select></label></fieldset><p className="wc-muted">{t("输入草稿保留在本机；保存后成为项目知识。")}</p><div className="wc-actions"><button className="wc-primary" disabled={busy || !draft.title.trim() || !draft.body.trim()} type="submit">{t("保存知识记录")}</button><button type="button" disabled={busy || !!noteRequest} onClick={() => { setDraft(undefined); localStorage.removeItem(draftKey); }}>{t("放弃草稿")}</button></div></form>}
      </div>}
      {tab === "search" && <section className="wc-search"><form onSubmit={event => { event.preventDefault(); void run(async () => setResults(await callRef.current("windows.context.search", { projectId, query, archived }))); }}><label><Search size={17}/><input aria-label={t("搜索项目资料")} placeholder={t("搜索决策、规范和快照正文…")} maxLength={200} value={query} onChange={event => setQuery(event.target.value)}/></label><button disabled={busy || !query.trim()}>{t("检索")}</button></form><p className="wc-muted">{t("检索已保存的资料版本，不会扫描未选择的项目文件。")}</p>{results?.length === 0 && <p>{t("没有匹配的资料")}</p>}{results?.map(result => <button className="wc-search-result" key={`${result.kind}/${result.id}/${result.packId}`} onClick={() => { if (result.kind === "note") { const note = view.notes.find(note => note.id === result.id); if (note) chooseNote(note); } else { const pack = view.packs.find(pack => pack.id === result.packId); if (pack) setSelected(pack); } }}><strong>{result.title}</strong><span>{result.excerpt}</span><small>{formatDate(result.at)}</small></button>)}</section>}
    </>}
    {capture && <Dialog title={t("制作上下文包")} busy={busy} onClose={() => setCapture(false)}><div className="wc-dialog"><h2>{t("制作上下文包")}</h2><p>{t("预览显示实际进入模型上下文的完整文字。保存后固定内容，源文件变化不会改写已保存版本。")}</p><label>{t("资料包名称")}<input value={title} maxLength={160} disabled={!!preview || busy} onChange={event => setTitle(event.target.value)}/></label><label>{t("项目内文件，每行一个相对路径")}<textarea rows={5} placeholder={"README.md\ndocs/specification.md"} disabled={!!preview || busy} value={paths} onChange={event => setPaths(event.target.value)}/></label><fieldset disabled={!!preview || busy}><legend>{t("明确选择要包含的知识")}</legend>{availableNotes.map(note => <label className="wc-check" key={note.id}><input type="checkbox" checked={noteIds.includes(note.id)} onChange={event => setNoteIds(event.target.checked ? [...noteIds, note.id] : noteIds.filter(id => id !== note.id))}/><span>{note.title}</span></label>)}</fieldset>{error && <p className="wc-error" role="alert">{error}</p>}{preview && <><p>{t("已读取 {bytes} 字节", { bytes: preview.bytes.toLocaleString() })}</p><ContextContents pack={preview}/></>}<div className="wc-actions">{preview ? <><button disabled={busy} onClick={() => setPreview(undefined)}>{t("修改选择")}</button><button className="wc-primary" disabled={busy || !view} onClick={() => void run(async () => { const result = await callRef.current("windows.context.capture", { revision: view!.revision, previewId: preview.id }); acceptView(result.view); setCapture(false); setPreview(undefined); setSelected(result.pack); setTitle(""); setPaths(""); setNoteIds([]); })}>{t("保存固定版本")}</button></> : <button className="wc-primary" disabled={busy || !title.trim() || !paths.trim() && !noteIds.length} onClick={() => void run(async () => setPreview(await callRef.current("windows.context.preview", { projectId, title, paths: paths.split(/\r?\n/).map(value => value.trim()).filter(Boolean), noteIds })))}>{t("读取并预览完整内容")}</button>}</div></div></Dialog>}
    {selected && <Dialog title={selected.title} busy={busy} onClose={() => setSelected(undefined)}><div className="wc-dialog" data-navigation-record={selected.id}><header className="wc-heading"><div><h2>{selected.title}</h2><p>{formatDate(selected.createdAt)}</p><code>{selected.fingerprint}</code></div></header><div className="wc-actions"><button disabled={busy} onClick={() => void run(async () => setComparison(await callRef.current("windows.context.compare", selected.id)))}><RefreshCw size={15}/>{t("与当前来源复核")}</button><button disabled={busy} onClick={() => void run(async () => { const result = await callRef.current("windows.context.export", selected.id); if (result.saved) setNotice(t("资料包已导出。")); })}><Download size={15}/>{t("导出资料包")}</button><button disabled={busy || !view} onClick={() => void run(async () => { const next = await callRef.current("windows.context.archive", { revision: view!.revision, id: selected.id, kind: "pack", archived: !selected.archivedAt }); acceptView(next); setSelected(next.packs.find((pack: ContextPack) => pack.id === selected.id)); })}><Archive size={15}/>{t(selected.archivedAt ? "恢复记录" : "归档记录")}</button></div>{comparison && <section className="wc-comparison"><h3>{t(comparison.current ? "资料与当前来源一致" : "存在变化，请核对版本")}</h3>{comparison.files.map(file => <p key={file.path}><code>{file.path}</code><span data-status={file.status}>{t(comparisonLabels[file.status])}</span></p>)}{comparison.notes.map(note => <p key={note.id}><span>{note.title}</span><span data-status={note.status}>{t(comparisonLabels[note.status])}</span></p>)}</section>}{error && <p className="wc-error" role="alert">{error}</p>}<ContextContents pack={selected}/></div></Dialog>}
    {navigationNote && <Dialog title={navigationNote.title} onClose={() => setNavigationNote(undefined)}><div className="wc-dialog" data-navigation-record={navigationNote.id}><h2>{navigationNote.title}</h2><p>{t("正在查看明确定位的已保存知识，原编辑草稿仍然保留。")}</p><small>{t("版本 {revision}", { revision: navigationNote.revision })} · {formatDate(navigationNote.updatedAt)}</small><div className="wc-contents"><pre>{navigationNote.body}</pre>{navigationNote.sources.map(source => <p key={source.jobId}>{t("来源")}: {source.label} · {source.jobId}</p>)}</div><CopyButton text={navigationNote.body} label={t("复制资料内容")}/></div></Dialog>}
    {importPreview && <Dialog title={t("核对导入资料")} busy={busy} onClose={() => setImportPreview(undefined)}><div className="wc-dialog"><h2>{t("核对导入资料")}</h2><p>{t("导入为新的固定资料，不会写入项目文件、改变权限或运行任务。")}</p><h3>{importPreview.pack.title}</h3><ContextContents pack={importPreview.pack}/>{error && <p className="wc-error" role="alert">{error}</p>}<button className="wc-primary" disabled={busy || !view} onClick={() => void run(async () => { const result = await callRef.current("windows.context.import", { revision: view!.revision, previewId: importPreview.previewId }); acceptView(result.view); setImportPreview(undefined); setSelected(result.pack); })}>{t("确认导入这些资料")}</button></div></Dialog>}
  </section>;
}
function ContextContents({ pack }: { pack: Pick<ContextPack, "files" | "notes"> }) {
  return <div className="wc-contents">{pack.notes.map(note => <details key={note.id}><summary><BookOpen size={15}/><strong>{note.title}</strong><span>{t(noteKinds[note.kind])}</span></summary><pre>{note.body}</pre>{note.sources.map(source => <p key={source.jobId}>{t("来源")}: {source.label} · <code>{source.jobId}</code></p>)}</details>)}{pack.files.map(file => <details key={file.path}><summary><FileText size={15}/><strong>{file.path}</strong><span>{file.bytes.toLocaleString()} B</span></summary><code>SHA256 {file.sha256}</code><pre>{file.content}</pre></details>)}</div>;
}
