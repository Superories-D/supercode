import React, { useEffect, useRef, useState } from "react";
import { FolderOpen, LoaderCircle } from "lucide-react";
import { windowsProjectContentSchema, windowsWorkItemContentSchema, type WindowsProjectProfile, type WindowsWorkbenchView, type WindowsWorkItem } from "../shared/windows-workbench";
import { Dialog } from "./Dialog";
import { CopyButton } from "./CopyButton";
import { t, useI18n } from "./i18n";
import { missionErrorText } from "./windows-mission-errors";
import { mergeMissionProject, missionProjectContent, missionProjectFields, missionRevisionConflict, parseMissionCreationDraft, parseMissionProjectDraft, type MissionCreationDraft, type MissionProjectField, type MissionProjectRequest } from "./windows-mission-forms-model";

type Call = (name: string, args?: unknown) => Promise<any>;
export function WindowsMissionProjectForm({ project, view, call, saved, close }: { project?: WindowsProjectProfile; view: WindowsWorkbenchView; call: Call; saved: (id: string) => Promise<void>; close: () => void }) {
  useI18n();
  const storageKey = `relay.windows.mission.project.v1:${project?.id ?? "new"}`;
  const [initial] = useState(() => { try { return parseMissionProjectDraft(sessionStorage.getItem(storageKey), project?.id); } catch { return undefined; } });
  const seed = () => project ? missionProjectContent(project) : { ...windowsProjectContentSchema.parse({ name: "New project", cwd: "choose", defaults: {} }), name: "", cwd: "" };
  const [base, setBase] = useState(() => initial?.base ?? seed()), [draft, setDraft] = useState(() => initial?.draft ?? seed());
  const [baseRevision, setBaseRevision] = useState(initial?.baseRevision ?? project?.revision ?? view.revision);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [pending, setPending] = useState<MissionProjectRequest | undefined>(initial?.pending), [storageError, setStorageError] = useState(false);
  const [remote, setRemote] = useState<WindowsProjectProfile>(), [choices, setChoices] = useState<Partial<Record<MissionProjectField, "local" | "remote">>>({});
  const lock = useRef(false), complete = useRef(false);
  const record = (command = pending) => ({ version: 1 as const, projectId: project?.id, baseRevision, base, draft, pending: command });
  useEffect(() => {
    if (complete.current) return;
    try { sessionStorage.setItem(storageKey, JSON.stringify(record())); setStorageError(false); } catch { setStorageError(true); }
  }, [draft, base, baseRevision, pending, storageKey]);
  const choose = async () => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try { const directory = await call("choose.directory"); if (typeof directory === "string" && directory) setDraft(previous => ({ ...previous, cwd: directory, name: previous.name.trim() ? previous.name : directory.split(/[\\/]/).filter(Boolean).at(-1)?.slice(0, 120) || "" })); }
    catch (cause) { setError(missionErrorText(cause)); }
    finally { lock.current = false; setBusy(false); }
  };
  const submit = async () => {
    if (lock.current || remote) return;
    lock.current = true; setBusy(true); setError(""); setNotice("");
    try {
      const content = windowsProjectContentSchema.parse(draft);
      const command: MissionProjectRequest = pending ?? (project ? { name: "windows.workbench.project.patch", args: { requestId: crypto.randomUUID(), expectedRevision: baseRevision, id: project.id, patch: { name: content.name, description: content.description, instructions: content.instructions, defaults: content.defaults } } }
        : { name: "windows.workbench.project.create", args: { requestId: crypto.randomUUID(), expectedRevision: Math.max(baseRevision, view.revision), project: content } });
      sessionStorage.setItem(storageKey, JSON.stringify(record(command))); setStorageError(false); setPending(command);
      const result = await call(command.name, command.args) as WindowsProjectProfile;
      await saved(result.id);
      complete.current = true; try { sessionStorage.removeItem(storageKey); } catch {}
      close();
    } catch (cause) {
      setError(missionErrorText(cause));
      if (missionRevisionConflict(cause)) {
        setPending(undefined);
        try {
          const latest = await call("windows.workbench.read") as WindowsWorkbenchView;
          if (project) { const value = latest.projects.find(value => value.id === project.id); if (value) { setRemote(value); setChoices({}); } }
          else setBaseRevision(latest.revision);
        } catch { /* Keep the entered settings and the actionable conflict. */ }
      }
    } finally { lock.current = false; setBusy(false); }
  };
  const merge = remote ? mergeMissionProject(base, draft, missionProjectContent(remote)) : undefined;
  const applyMerge = () => {
    if (!remote || !merge) return;
    for (const field of merge.conflicts) if (choices[field] === "remote") (merge.merged as any)[field] = structuredClone(remote[field]);
    setBase(missionProjectContent(remote)); setBaseRevision(remote.revision); setDraft(merge.merged); setRemote(undefined); setError(""); setPending(undefined); setNotice(t("已合并到最新版本，请检查内容后保存。"));
  };
  return <Dialog title={t(project ? "项目工作约定" : "建立项目工作区")} busy={busy} onClose={close}>
    <form className="wmc-modal" data-testid="mission-project-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <header><p className="wmc-eyebrow">{t("项目")}</p><h2>{t(project ? "项目工作约定" : "建立项目工作区")}</h2><p>{t("项目目标会共用这份背景和默认执行设置。")}</p></header>
      <fieldset disabled={busy || !!pending || !!remote}>
        <label><span>{t("项目名称")}</span><input required autoFocus value={draft.name} maxLength={120} onChange={event => setDraft({ ...draft, name: event.target.value })}/></label>
        <label><span>{t("项目目录")}</span><div className="wmc-input-action"><input required className="wmc-mono" value={draft.cwd} readOnly={!!project} maxLength={32700} onChange={event => setDraft({ ...draft, cwd: event.target.value })}/>{!project && <button type="button" onClick={() => void choose()}><FolderOpen size={16}/>{t("选择目录")}</button>}</div></label>
        <label><span>{t("项目背景")}</span><textarea rows={3} value={draft.description} maxLength={8000} placeholder={t("说明项目用途，以及需要持续保持的约束。")}
          onChange={event => setDraft({ ...draft, description: event.target.value })}/></label>
        <label><span>{t("共用工作说明")}</span><textarea rows={4} value={draft.instructions} maxLength={24000} placeholder={t("这些说明会在准备运行时进入可审阅的执行输入。")}
          onChange={event => setDraft({ ...draft, instructions: event.target.value })}/></label>
        <details className="wmc-advanced"><summary>{t("默认执行设置")}</summary><div className="wmc-field-grid">
          <label><span>{t("默认模型")}</span><input value={draft.defaults.model} maxLength={200} placeholder={t("使用当前可用默认模型")} onChange={event => setDraft({ ...draft, defaults: { ...draft.defaults, model: event.target.value } })}/></label>
          <label><span>{t("推理强度")}</span><select value={draft.defaults.effort} onChange={event => setDraft({ ...draft, defaults: { ...draft.defaults, effort: event.target.value } })}>{["low", "medium", "high", "xhigh"].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
          <label><span>{t("默认工作区权限")}</span><select value={draft.defaults.sandbox} onChange={event => setDraft({ ...draft, defaults: { ...draft.defaults, sandbox: event.target.value as "readOnly" | "workspaceWrite" } })}><option value="readOnly">{t("只读检查")}</option><option value="workspaceWrite">{t("允许修改工作区")}</option></select></label>
          <label><span>{t("项目并发上限")}</span><select value={draft.defaults.maxConcurrency} onChange={event => setDraft({ ...draft, defaults: { ...draft.defaults, maxConcurrency: Number(event.target.value) } })}>{[1, 2, 3, 4, 5, 6, 7, 8].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
        </div><p className="wmc-caption">{t("阶段可以单独指定模型和权限；运行仍遵守调度与审批规则。")}</p></details>
      </fieldset>
      {remote && merge && <section className="wmc-merge"><h3>{t("项目约定已有更新，请合并修改")}</h3><p>{t("独立修改会自动合并；同一字段的不同修改需要你选择。应用合并后仍需保存。")}</p>{merge.conflicts.map(field => <fieldset key={field}><legend>{t(missionProjectFields[field])}</legend><div className="wmc-field-grid">{(["local", "remote"] as const).map(side => <label key={side} className="wmc-merge-choice"><span><input type="radio" name={`project-merge-${field}`} checked={choices[field] === side} onChange={() => setChoices({ ...choices, [field]: side })}/>{t(side === "local" ? "保留本地修改" : "采用已保存版本")}</span><pre>{typeof draft[field] === "string" ? String((side === "local" ? draft : remote)[field]) : JSON.stringify((side === "local" ? draft : remote)[field], null, 2)}</pre></label>)}</div></fieldset>)}<button type="button" disabled={merge.conflicts.some(field => !choices[field])} onClick={applyMerge}>{t("应用合并到草稿")}</button></section>}
      {storageError && <div className="wmc-alert" role="alert"><span>{t("草稿恢复存储暂不可用，请保留输入后重试。")}</span><CopyButton text={JSON.stringify(draft, null, 2)} label={t("复制项目草稿")}/></div>}
      {error && <p className="wmc-alert" role="alert">{error}</p>}{notice && <p className="wmc-success-note" role="status">{notice}</p>}
      {!!pending && !busy && error && <p className="wmc-caption">{t("保存结果尚未确认，重试会沿用同一份内容和请求。")}</p>}
      <footer><button type="button" disabled={busy} onClick={close}>{t(storageError ? "关闭" : "保留草稿并关闭")}</button><button className="wmc-primary" type="submit" disabled={busy || !draft.name.trim() || !draft.cwd.trim() || !!remote}>{busy && <LoaderCircle size={15} className="spin"/>}{t(pending ? "重试同一保存" : project ? "保存项目约定" : "建立工作区")}</button></footer>
    </form>
  </Dialog>;
}

export function WindowsMissionCreateForm({ project, view, call, saved, close }: { project: WindowsProjectProfile; view: WindowsWorkbenchView; call: Call; saved: (item: WindowsWorkItem) => Promise<void>; close: () => void }) {
  useI18n();
  const storageKey = `relay.windows.mission.create.v1:${project.id}`;
  const [initial] = useState<MissionCreationDraft>(() => {
    try { const record = parseMissionCreationDraft(sessionStorage.getItem(storageKey), project.id); if (record) return record; } catch {}
    return { version: 1, requestId: crypto.randomUUID(), title: "", brief: "" };
  });
  const [title, setTitle] = useState(initial.title), [brief, setBrief] = useState(initial.brief), [requestId, setRequestId] = useState(initial.requestId);
  const [pending, setPending] = useState(initial.payload), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [storageError, setStorageError] = useState(false), [revision, setRevision] = useState(view.revision);
  const complete = useRef(false), lock = useRef(false);
  useEffect(() => {
    if (complete.current) return;
    try { sessionStorage.setItem(storageKey, JSON.stringify({ version: 1, requestId, title, brief, payload: pending })); setStorageError(false); }
    catch { setStorageError(true); }
  }, [title, brief, pending, requestId, storageKey]);
  const submit = async () => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try {
      const payload = pending ?? { requestId, expectedRevision: Math.max(revision, view.revision), item: windowsWorkItemContentSchema.parse({ projectId: project.id, title, brief, scope: [], exclusions: [], criteria: [], contextPackIds: [], priority: "normal", steps: [{ id: crypto.randomUUID(), title: title.slice(0, 120), prompt: brief, dependsOn: [], criteria: [], gate: "automatic", access: project.defaults.sandbox }] }) };
      sessionStorage.setItem(storageKey, JSON.stringify({ version: 1, requestId, title, brief, payload })); setStorageError(false);
      setPending(payload);
      const item = await call("windows.workbench.item.create", payload) as WindowsWorkItem;
      await saved(item);
      complete.current = true; try { sessionStorage.removeItem(storageKey); } catch {}
      close();
    } catch (cause) {
      setError(missionErrorText(cause));
      if (missionRevisionConflict(cause)) {
        setPending(undefined); setRequestId(crypto.randomUUID());
        try { const latest = await call("windows.workbench.read") as WindowsWorkbenchView; setRevision(latest.revision); } catch { /* Keep the entered goal. */ }
      }
    } finally { lock.current = false; setBusy(false); }
  };
  return <Dialog title={t("建立工作目标")} busy={busy} onClose={close}>
    <form className="wmc-modal" data-testid="mission-create-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <header><p className="wmc-eyebrow">{project.name}</p><h2>{t("这次要交付什么？")}</h2><p>{t("先保存一阶段草稿，再拆分计划、加入来源并设置验收。保存不会启动任务。")}</p></header>
      <fieldset disabled={busy || !!pending}><label><span>{t("工作名称")}</span><input autoFocus required value={title} maxLength={160} placeholder={t("例如：完成客户报告的可审阅版本")} onChange={event => setTitle(event.target.value)}/></label><label><span>{t("目标与背景")}</span><textarea required rows={8} value={brief} maxLength={24000} placeholder={t("描述希望得到的结果、已有背景，以及必须遵守的限制。")}
        onChange={event => setBrief(event.target.value)}/></label></fieldset>
      {storageError && <div className="wmc-alert" role="alert"><span>{t("草稿恢复存储暂不可用，请保留输入后重试。")}</span><CopyButton text={`${title}\n\n${brief}`} label={t("复制工作草稿")}/></div>}
      {error && <p className="wmc-alert" role="alert">{error}</p>}
      {!!pending && !busy && <p className="wmc-caption">{t("保存结果尚未确认，重试会沿用同一份内容和请求。")}</p>}
      <footer><button type="button" disabled={busy} onClick={close}>{t(storageError ? "关闭" : "保留草稿并关闭")}</button><button type="submit" className="wmc-primary" disabled={busy || !title.trim() || !brief.trim()}>{busy && <LoaderCircle size={15} className="spin"/>}{t(pending ? "重试同一保存" : "保存工作目标")}</button></footer>
    </form>
  </Dialog>;
}
