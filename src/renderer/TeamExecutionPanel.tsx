import React, { useEffect, useRef, useState } from "react";
import type { Job } from "../shared/types";
import type { TeamPreview, TeamTaskContract, TeamTaskSummary } from "../shared/team-execution";
import { WindowsVerification } from "./WindowsVerification";
import type { ContextSource, ContextReadCursor } from "../shared/context-continuation";
import { teamClaimInputSchema, goalClaimInputSchema } from "../shared/team-claims";
import { projectBudgetRulesSchema } from "../shared/windows-project-budgets";
import { t, useI18n, errorText } from "./i18n";
import "./team-execution.css";
type Call = (name: string, args?: unknown) => Promise<any>;

/** Keeps an ambiguous transport retry on the exact original request and version. */
export class TeamRequestLedger {
  private rows = new Map<string, { requestId: string; expectedVersion: number; settled: boolean }>();
  constructor(private id: () => string = () => crypto.randomUUID()) {}
  request(operation: string, payload: unknown, version: number) {
    const key = JSON.stringify([operation, payload]);
    const prior = this.rows.get(key);
    if (prior && (!prior.settled || prior.expectedVersion === version)) return { requestId: prior.requestId, expectedVersion: prior.expectedVersion };
    const value = { requestId: this.id(), expectedVersion: version, settled: false };
    this.rows.set(key, value);
    if (this.rows.size > 100) { const oldestSettled = [...this.rows].find(([candidate, row]) => candidate !== key && row.settled); if (oldestSettled) this.rows.delete(oldestSettled[0]); }
    return { requestId: value.requestId, expectedVersion: value.expectedVersion };
  }
  reject(operation: string, payload: unknown) { this.rows.delete(JSON.stringify([operation, payload])); }
  settle(operation: string, payload: unknown) { const row = this.rows.get(JSON.stringify([operation, payload])); if (row) row.settled = true; }
}
export class TeamResponseGuard {
  private generation = 0;
  begin() { return ++this.generation; }
  accepts(generation: number) { return generation === this.generation; }
  invalidate() { this.generation++; }
}
export function isDefinitiveTeamVersionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /stale (?:team|(?:or missing )?task|goal claim) (?:version|revision)|team (?:budget state|version) changed|(?:团队|任务|目标|预算).{0,24}(?:版本|修订|状态).{0,12}(?:变化|过期|不匹配|不一致)|(?:版本|修订).{0,12}(?:已变化|已过期)/i.test(message);
}
export function isAmbiguousTeamTransportError(error: unknown): boolean {
  return /network|failed to fetch|fetch failed|timeout|timed out|disconnect|socket|ECONN|EPIPE|transport|connection|aborted|网络|连接|超时|通信|断开/i.test(error instanceof Error ? error.message : String(error));
}
export function prepareTeamClaimDraft(detail: any) {
  return {taskId: detail.id, revision: detail.revision, attemptId: detail.attemptId, goalRevision: detail.contract.goalRevision,
    conditions: detail.contract.conditions.map((condition: any) => ({conditionId: condition.id, evidence: []})), artifacts: structuredClone(detail.artifacts ?? [])};
}
export function prepareTeamGoalDraft(page: any, fallbackObjective = "") {
  return {goalRevision: page.goalRevision, objective: page.objective ?? fallbackObjective, acceptances: structuredClone(page.acceptedReferences ?? [])};
}
export function isStaleTeamContext(error: unknown): boolean {
  return /context source changed|invalid context cursor|上下文.{0,20}(?:变化|游标)|游标.{0,12}(?:过期|无效)/i.test(error instanceof Error ? error.message : String(error));
}
export function TeamJsonView({value}: {value: unknown}) {
  const [expanded, setExpanded] = useState(false), text = JSON.stringify(value, null, 2) ?? "";
  return <div><pre>{expanded ? text : text.slice(0, 16000)}</pre>{text.length > 16000 && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{t(expanded ? "收起完整内容" : "展开完整内容")}</button>}</div>;
}
export function parseTeamPlanDraft(raw: string): { title?: string; tasks: TeamTaskContract[] } {
  const value = JSON.parse(raw);
  if (!value || typeof value !== "object" || !Array.isArray(value.tasks) || !value.tasks.length || value.tasks.length > 500) throw Error(t("计划必须包含 1–500 个任务。"));
  if (value.title !== undefined && (typeof value.title !== "string" || !value.title.trim())) throw Error(t("计划标题无效。"));
  const ids = new Set<string>();
  for (const task of value.tasks) {
    if (!task || typeof task.id !== "string" || !task.id.trim() || ids.has(task.id) || !Number.isInteger(task.revision) || task.revision < 1 || typeof task.objective !== "string" || !task.objective.trim() || !["read", "write", "undeclared"].includes(task.scope?.mode)) throw Error(t("请检查任务标识、版本、目标和范围。"));
    ids.add(task.id);
  }
  return { ...(value.title ? { title: value.title } : {}), tasks: value.tasks };
}
export const teamSamplePlan = () => JSON.stringify({ title: "Interface → frontend / backend → review", tasks: [
  { id: "interface", revision: 1, objective: "Define the shared interface and document acceptance criteria", inputs: [], dependsOn: [], artifacts: [{ id: "interface-spec", description: "Shared interface specification", path: "docs/interface.md", kind: "file", required: true }], conditions: [{ id: "interface-review", text: "Review and accept the interface", kind: "review" }], scope: { mode: "write", paths: [{ path: "docs/interface.md", kind: "file" }] } },
  ...["frontend", "backend"].map(id => ({ id, revision: 1, objective: `Implement the ${id} against the accepted interface`, inputs: [], dependsOn: [{ taskId: "interface", condition: "accepted" }], artifacts: [{ id: `${id}-files`, description: `${id} implementation`, path: `src/${id}`, kind: "directory", required: true }], conditions: [{ id: `${id}-verification`, text: "Provide verification evidence", kind: "verification" }], scope: { mode: "write", paths: [{ path: `src/${id}`, kind: "directory" }], readPaths: [{ path: "docs/interface.md", kind: "file" }] } })),
  { id: "review", revision: 1, objective: "Review frontend and backend integration and record evidence", inputs: [], dependsOn: [{ taskId: "frontend", condition: "accepted" }, { taskId: "backend", condition: "accepted" }], artifacts: [{ id: "review-report", description: "Review report with concrete findings", kind: "report", required: true }], conditions: [{ id: "review-acceptance", text: "User accepts the review and evidence", kind: "manual" }], scope: { mode: "read", paths: [{ path: "src/frontend", kind: "directory" }, { path: "src/backend", kind: "directory" }, { path: "docs/interface.md", kind: "file" }] } },
] }, null, 2);
const stateLabels: Record<string, string> = { waiting: "等待依赖", ready: "可执行", running: "运行中", produced: "已产出", verifying: "验收中", accepted: "已验收", blocked: "受阻", cancelled: "已取消", not_started: "尚未启动", exit_unknown: "退出未确认", exited: "已退出" };
export function teamUsageLabel(usage?: TeamTaskSummary["usage"]) { return usage?.reliable && usage.measured && typeof usage.reportedTokens === "number" ? `${usage.reportedTokens.toLocaleString()} tokens` : t("令牌用量未知"); }
const scopeLabel = (scope: TeamTaskSummary["scope"]) => scope.mode === "undeclared" ? t("未声明：独占工作区") : `${t(scope.mode === "read" ? "只读" : "写入")}: ${scope.paths.map(p => `${p.path}${p.kind === "directory" ? "/" : ""}`).join(", ")}${scope.mode === "write" && scope.readPaths?.length ? ` · ${t("只读")}: ${scope.readPaths.map(p => p.path).join(", ")}` : ""}`;
export function TeamTaskRow({ task, selected, select }: { task: TeamTaskSummary; selected: boolean; select: (id: string) => void }) {
  return <button type="button" className={`team-task-row ${selected ? "selected" : ""}`} onClick={() => select(task.id)} aria-pressed={selected}>
    <span><strong>{task.id}</strong><small>r{task.revision} · {t(stateLabels[task.state] ?? task.state)}</small></span>
    <span>{task.objective}</span><small>{t("依赖")}: {task.dependencies.map(d => `${d.taskId} (${t(stateLabels[d.condition] ?? d.condition)})`).join(", ") || "—"}</small>
    <small>{t("代理")}: {task.agentId || "—"} · {t("尝试")}: {task.attemptId || "—"} · {task.process ? t(stateLabels[task.process] ?? task.process) : t("尚未启动")}</small>
    <small>{scopeLabel(task.scope)}</small>{task.scopeTruncated && <small>{t("范围摘要已截断，请打开详情查看完整声明。")}</small>}<small>{teamUsageLabel(task.usage)}</small>
    {task.blockers.slice(0, 3).map((reason, i) => <span className="team-blocker" key={i}>{reason.message}{reason.taskId ? ` · ${reason.taskId}` : ""}{reason.conflictingScope ? ` · ${reason.conflictingScope}` : ""}</span>)}
    {(task.blockerCount ?? task.blockers.length) > 3 && <small>{t("更多阻塞原因请打开详情。")}</small>}
  </button>;
}
function storedDraft(id: string) { try { return localStorage.getItem(`relay.team.plan.${id}`) ?? teamSamplePlan(); } catch { return teamSamplePlan(); } }
export function TeamExecutionPanel({ job, call }: { job: Job; call: Call }) { return <TeamPanel key={job.id} job={job} call={call}/>; }
function TeamPanel({ job, call }: { job: Job; call: Call }) {
  useI18n();
  const [preview, setPreview] = useState<(TeamPreview & { enabled?: boolean; nextOffset?: number; totalTasks?: number; executableCount?: number; waitingCount?: number })>(), [offset, setOffset] = useState(0), [selected, setSelected] = useState(""), [detail, setDetail] = useState<any>(), [page, setPage] = useState<any>(), [kind, setKind] = useState("task"), [pageOffset, setPageOffset] = useState(0), [draft, setDraft] = useState(() => storedDraft(job.id)), [editor, setEditor] = useState(false), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  const [claimDraft, setClaimDraft] = useState(""), [budgetDraft, setBudgetDraft] = useState(JSON.stringify({ enabled: true, capacity: 2, maxAttempts: 20, maxReportedTokens: 100000, unknownTokens: "block" }, null, 2)), [budgetEditor, setBudgetEditor] = useState(false);
  const [verificationOpen, setVerificationOpen] = useState(false), [verificationUnavailable, setVerificationUnavailable] = useState("");
  const [contextSource, setContextSource] = useState<ContextSource>("messages"), [contextCursor, setContextCursor] = useState<ContextReadCursor>(), [contextTrail, setContextTrail] = useState<Array<ContextReadCursor | undefined>>([]);
  const [goalOpen, setGoalOpen] = useState(false), [goalPage, setGoalPage] = useState<any>(), [goalOffset, setGoalOffset] = useState(0), [goalDraft, setGoalDraft] = useState("");
  const goalGuard = useRef(new TeamResponseGuard()), goalView = useRef({open: goalOpen, offset: goalOffset}); goalView.current = {open: goalOpen, offset: goalOffset};
  const contextView = useRef(""); contextView.current = JSON.stringify([contextSource, contextCursor]);
  const budgetDirty = useRef(false);
  const detailKind = useRef(kind); detailKind.current = kind;
  const viewOffset = useRef(offset); viewOffset.current = offset;
  const detailOffset = useRef(pageOffset); detailOffset.current = pageOffset;
  const ledger = useRef(new TeamRequestLedger()), previewGuard = useRef(new TeamResponseGuard()), detailGuard = useRef(new TeamResponseGuard()), mounted = useRef(true), lock = useRef(false), selection = useRef(selected);
  selection.current = selected;
  const version = preview?.version ?? job.teamSummary?.revision ?? 0;
  const changeDraft = (value: string) => { setDraft(value); try { localStorage.setItem(`relay.team.plan.${job.id}`, value); } catch { /* In-memory draft remains usable. */ } };
  async function refresh() {
    const generation = previewGuard.current.begin();
    try { const value = await call("team.preview", { id: job.id, offset, limit: 12 }); if (mounted.current && previewGuard.current.accepts(generation) && viewOffset.current === offset) { setPreview(value); if (!budgetDirty.current && value.budget?.rules) setBudgetDraft(JSON.stringify(value.budget.rules, null, 2)); } }
    catch (e) { if (mounted.current && previewGuard.current.accepts(generation) && viewOffset.current === offset) setError(errorText(e)); }
  }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; previewGuard.current.invalidate(); detailGuard.current.invalidate(); goalGuard.current.invalidate(); }; }, []);
  useEffect(() => { void refresh(); const timer = setInterval(() => void refresh(), 8000); return () => { clearInterval(timer); previewGuard.current.invalidate(); }; }, [job.id, job.teamSummary?.revision, offset]);
  async function readDetail(nextKind = kind, nextOffset = pageOffset, taskId = selected) {
    if (!taskId) return;
    const generation = detailGuard.current.begin(), contextKey = JSON.stringify([contextSource, contextCursor]);
    try {
      const result = await call("team.read", { id: job.id, taskId, kind: nextKind, offset: nextOffset, limit: 5, ...(nextKind === "context" ? {source: contextSource, ...(contextCursor ? {cursor: contextCursor} : {}), characters: 12000} : {}) });
      if (!mounted.current || !detailGuard.current.accepts(generation) || selection.current !== taskId || detailKind.current !== nextKind || detailOffset.current !== nextOffset || nextKind === "context" && contextView.current !== contextKey) return;
      if (nextKind === "task") setDetail(result.task); else setPage(result);
    } catch (e) { if (mounted.current && detailGuard.current.accepts(generation) && selection.current === taskId && (nextKind !== "context" || contextView.current === contextKey)) {
      if (nextKind === "context" && isStaleTeamContext(e)) { setError(t("上下文已变化，已保留来源并返回第一页。")); setContextCursor(undefined); setContextTrail([]); setPage(undefined); }
      else setError(errorText(e));
    } }
  }
  useEffect(() => { setPage(undefined); void readDetail(); return () => detailGuard.current.invalidate(); }, [selected, kind, pageOffset, contextSource, contextCursor]);
  const choose = (taskId: string) => { selection.current = taskId; detailGuard.current.invalidate(); setSelected(taskId); setContextCursor(undefined); setContextTrail([]); setVerificationOpen(false); setVerificationUnavailable(""); setClaimDraft(""); setKind("task"); setPageOffset(0); setDetail(undefined); setPage(undefined); };
  async function mutate(operation: string, payload: Record<string, unknown>, expectedVersion = version) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    const identity = ledger.current.request(operation, payload, expectedVersion), taskAtStart = selected, kindAtStart = kind;
    try {
      await call(operation, { id: job.id, ...payload, ...identity });
      ledger.current.settle(operation, payload);
      if (mounted.current) { await refresh(); if (payload.target === "goal") await loadGoal(); if (taskAtStart && selection.current === taskAtStart && detailKind.current === kindAtStart) await readDetail(); }
    } catch (e) {
      const stale = isDefinitiveTeamVersionError(e);
      if (stale) ledger.current.settle(operation, payload);
      else if (!isAmbiguousTeamTransportError(e)) ledger.current.reject(operation, payload);
      if (mounted.current) {
        if (selection.current === taskAtStart || payload.target === "goal") setError(errorText(e));
        if (stale) { await refresh(); if (payload.target === "goal") await loadGoal(); }
      }
    }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  }
  async function save() { try { const input = parseTeamPlanDraft(draft); await mutate("team.plan", input); } catch (e) { setError(errorText(e)); } }
  async function repair() {
    if (!detail || lock.current) return;
    lock.current = true; setBusy(true); setError(""); const taskId = selected, generation = detailGuard.current.begin();
    try { const result = await call("team.repair", { id: job.id, taskId, revision: detail.revision, expectedVersion: version }); if (mounted.current && selection.current === taskId && detailGuard.current.accepts(generation)) { changeDraft(JSON.stringify({ tasks: [result.contract] }, null, 2)); setEditor(true); } }
    catch (e) { if (mounted.current && selection.current === taskId) setError(errorText(e)); }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  }
  async function claim(decision: "submit" | "accept") {
    try {
      const raw = JSON.parse(claimDraft);
      if (!detail || raw.taskId !== selected || raw.revision !== detail.revision || raw.attemptId !== detail.attemptId) throw Error(t("声明必须匹配当前任务版本与尝试。"));
      if (decision === "accept" && Array.isArray(raw.conditions)) raw.conditions = raw.conditions.map((condition: any) => {
        const declared = detail.contract.conditions.find((c: any) => c.id === condition.conditionId);
        return declared && ["manual", "review"].includes(declared.kind) && Array.isArray(condition.evidence) && !condition.evidence.length ? { ...condition, evidence: [{ kind: "manual", id: condition.conditionId }] } : condition;
      });
      const validated = teamClaimInputSchema.parse({ ...raw, decision, requestId: "validate", expectedVersion: version });
      const { requestId, expectedVersion, ...payload } = validated;
      await mutate("team.claim", payload);
    } catch (e) { setError(errorText(e)); }
  }
  async function recheck() {
    if (lock.current) return; lock.current = true; setBusy(true); setError("");
    try { await call("team.recheck", { id: job.id }); if (mounted.current) { await refresh(); await readDetail(); } }
    catch (e) { if (mounted.current) setError(errorText(e)); }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  }
  const verificationCall: Call = async (name, args) => {
    const identity = { jobId: job.id, taskId: selected, revision: detail?.revision, attemptId: detail?.attemptId };
    if (!identity.taskId || !identity.attemptId) throw Error(t("声明必须匹配当前任务版本与尝试。"));
    const result = await call(name, name === "windows.verification.preview" ? { ...(args as Record<string, unknown>), association: { workId: job.id, team: identity } } : args);
    if (name === "windows.verification.read") {
      if (result.available === false && mounted.current && selection.current === identity.taskId) setVerificationUnavailable(result.issues?.join("; ") || t("当前平台不支持此功能"));
      return { ...result, runs: (result.runs || []).filter((row: any) => row.association?.team?.jobId === identity.jobId && row.association.team.taskId === identity.taskId && row.association.team.revision === identity.revision && row.association.team.attemptId === identity.attemptId) };
    }
    return result;
  };
  async function loadGoal() {
    const generation = goalGuard.current.begin(), requestedOffset = goalOffset;
    try { const result = await call("team.read", {id: job.id, kind: "goal_claims", offset: requestedOffset, limit: 5});
      if (mounted.current && goalGuard.current.accepts(generation) && goalView.current.open && goalView.current.offset === requestedOffset) setGoalPage(result);
    } catch (e) { if (mounted.current && goalGuard.current.accepts(generation) && goalView.current.open) setError(errorText(e)); }
  }
  useEffect(() => { if (goalOpen) void loadGoal(); return () => goalGuard.current.invalidate(); }, [goalOpen, goalOffset]);
  async function submitGoal() {
    try { const parsed = goalClaimInputSchema.parse({...JSON.parse(goalDraft), requestId: "validate", expectedVersion: goalPage?.version});
      const {requestId, expectedVersion, ...payload} = parsed; await mutate("team.claim", {target: "goal", ...payload}, expectedVersion);
    } catch (e) { setError(errorText(e)); }
  }
  async function saveBudget() { try { await mutate("team.budget", { rules: projectBudgetRulesSchema.parse(JSON.parse(budgetDraft)) }); } catch (e) { setError(errorText(e)); } }
  async function enable() {
    if (lock.current) return; lock.current = true; setBusy(true); setError("");
    try { await call("chat.subagents", { id: job.id, argument: "on" }); if (mounted.current) await refresh(); }
    catch (e) { if (mounted.current) setError(errorText(e)); }
    finally { lock.current = false; if (mounted.current) setBusy(false); }
  }
  return <section className="team-execution" aria-label={t("团队任务")}>
    <header><strong>{t("团队任务")}</strong><small>{t("任务与代理分开追踪；产出后仍需验收。")}</small></header>
    <div className="team-toolbar"><button type="button" onClick={() => setEditor(!editor)}>{t("编辑任务图")}</button><button type="button" onClick={() => void refresh()}>{t("刷新预览")}</button><button type="button" disabled={busy || !preview || preview.enabled === false} onClick={() => void recheck()}>{t("复核证据是否过期")}</button>{preview?.enabled !== false && preview && <><button type="button" disabled={busy} onClick={() => void mutate("team.control", { action: "continue" })}>{t("继续执行")}</button><button type="button" disabled={busy} onClick={() => void mutate("team.control", { action: "pause" })}>{t("暂停扩张")}</button></>}</div>
    {!job.multiAgent && <p>{t("请先在主会话启用子代理。")} <button type="button" disabled={busy || job.mode !== "cli" || !!job.agentOrigin} onClick={() => void enable()}>{t("启用子代理")}</button></p>}
    <div className="team-toolbar"><button type="button" onClick={() => setBudgetEditor(!budgetEditor)}>{t("编辑团队预算")}</button></div>
    {budgetEditor && <div className="team-editor"><p>{t("设置 enabled、capacity、maxAttempts、maxReportedTokens 与 unknownTokens；未知用量不会计为零。")}</p><textarea aria-label={t("团队预算 JSON")} value={budgetDraft} onChange={e => { budgetDirty.current = true; setBudgetDraft(e.target.value); }}/><button type="button" disabled={busy || !preview || preview.enabled === false} onClick={() => void saveBudget()}>{t("保存团队预算")}</button></div>}
    <div className="team-toolbar"><button type="button" onClick={() => setGoalOpen(!goalOpen)}>{t("目标完成主张")}</button></div>
    {goalOpen && <section className="team-editor"><p>{t("目标主张引用已验收任务，不会更改原生 CLI 目标状态。请核对并编辑准确目标。")}</p><button type="button" disabled={!goalPage?.goalRevision || busy} onClick={() => setGoalDraft(JSON.stringify(prepareTeamGoalDraft(goalPage, job.goal?.objective ?? ""), null, 2))}>{t("准备目标主张草稿")}</button>{goalPage?.acceptedReferenceCount > (goalPage?.acceptedReferences?.length ?? 0) && <p>{t("仅预填部分已验收引用，可在草稿中补充其余真实引用。")}</p>}{goalDraft && <><textarea aria-label={t("目标主张 JSON")} value={goalDraft} onChange={event => setGoalDraft(event.target.value)}/><button type="button" disabled={busy || !goalPage} onClick={() => void submitGoal()}>{t("提交目标主张")}</button></>}{goalPage ? <><TeamJsonView key={`goal:${goalOffset}`} value={goalPage}/><div className="team-toolbar"><button type="button" disabled={!goalOffset} onClick={() => setGoalOffset(Math.max(0, goalOffset - 5))}>{t("上一页")}</button><button type="button" disabled={goalPage.nextOffset === undefined} onClick={() => setGoalOffset(goalPage.nextOffset)}>{t("下一页")}</button></div></> : <p>{t("正在读取团队任务…")}</p>}</section>}
    {error && <p role="alert" className="team-error">{error}</p>}
    {editor && <div className="team-editor"><p>{t("编辑实际任务合同；保存后运行前会重新检查。版本修改须递增，草稿在失败后保留。")}</p><textarea aria-label={t("任务图 JSON")} spellCheck={false} value={draft} onChange={e => changeDraft(e.target.value)}/><button type="button" disabled={busy || !job.multiAgent} onClick={() => void save()}>{t("保存任务图")}</button></div>}
    {!preview ? <p>{t("正在读取团队任务…")}</p> : preview.enabled === false ? <p>{t("尚未建立任务图。打开编辑器调整示例后保存。")}</p> : <>
      <p>{preview.paused ? t("团队扩张已暂停") : t("团队扩张已启用")} · {t("可执行")}: {preview.executableCount ?? preview.executable.length} · {t("受阻或等待")}: {preview.waitingCount ?? preview.waiting.length} · v{preview.version}</p>
      <small>{t("预览只读；实际启动会重新核验依赖、范围和预算。")}</small>
      {preview.mainAdmission && <div className="team-blocker"><p>{t(preview.mainAdmission.allowed ? "继续会先启动主代理；预览已为它计入并发额度。" : "主代理接续暂不能启动；子任务保留等待。")}</p>{preview.mainAdmission.reasons.slice(0, 8).map((reason, index) => <p key={index}>{reason.message}</p>)}</div>}
      <div className="team-task-list">{preview.tasks.map(task => <TeamTaskRow key={task.id} task={task} selected={selected === task.id} select={choose}/>)}</div>
      <div className="team-toolbar"><button type="button" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 12))}>{t("上一页")}</button><small>{offset + 1}–{offset + preview.tasks.length} / {preview.totalTasks ?? preview.tasks.length}</small><button type="button" disabled={preview.nextOffset === undefined} onClick={() => setOffset(preview.nextOffset!)}>{t("下一页")}</button></div>
    </>}
    {selected && <section className="team-task-detail"><header><strong>{selected}</strong><button type="button" onClick={() => choose("")}>{t("关闭")}</button></header>
      <div className="team-toolbar">{([["task", "合同与阻塞"], ["attempts", "尝试"], ["reports", "报告"], ["claims", "证据与验收"], ["budget", "预算"], ["context", "上下文"]] as const).map(([value, label]) => <button type="button" key={value} aria-pressed={kind === value} onClick={() => { detailGuard.current.invalidate(); setKind(value); setPageOffset(0); setPage(undefined); }}>{t(label)}</button>)}</div>
      {kind === "context" && <label>{t("上下文来源")}<select value={contextSource} onChange={event => { detailGuard.current.invalidate(); setContextSource(event.target.value as ContextSource); setContextCursor(undefined); setContextTrail([]); setPage(undefined); }}>{(["messages", "control", "tasks", "reports", "files"] as const).map(source => <option key={source} value={source}>{t({messages: "消息", control: "控制", tasks: "任务", reports: "报告", files: "文件"}[source])}</option>)}</select></label>}
      {kind === "claims" && detail && <div><button type="button" disabled={busy || detail.process !== "exited" || !detail.attemptId} onClick={() => setVerificationOpen(!verificationOpen)}>{t("真实验收执行台")}</button>
        {verificationOpen && (verificationUnavailable ? <p role="status">{t(verificationUnavailable)}</p> : <WindowsVerification key={`${job.id}:${selected}:${detail.revision}:${detail.attemptId}`} call={verificationCall} cwd={job.cwd} workId={job.id} sourcePaths={detail.contract.scope.mode === "undeclared" ? [] : detail.contract.scope.paths.filter((entry: any) => entry.kind === "file").map((entry: any) => entry.path).slice(0, 60)} onChanged={async () => { await call("team.recheck", {id: job.id}); if (mounted.current) await refresh(); }}/>)}</div>}
      {kind === "claims" && detail && <div className="team-editor"><p>{t("提交证据引用供复核。用户确认只适用于人工条件，不能代替未运行的验证。")}</p><button type="button" disabled={busy || !detail.attemptId} onClick={() => setClaimDraft(JSON.stringify(prepareTeamClaimDraft(detail), null, 2))}>{t("准备声明草稿")}</button>{claimDraft && <><ul>{detail.contract.conditions.filter((c: any) => ["manual", "review"].includes(c.kind)).map((c: any) => <li key={c.id}>{c.text}</li>)}</ul><textarea aria-label={t("验收声明 JSON")} value={claimDraft} onChange={e => setClaimDraft(e.target.value)}/><div className="team-toolbar"><button type="button" disabled={busy} onClick={() => void claim("submit")}>{t("提交证据复核")}</button><button type="button" disabled={busy || !detail.contract.conditions.some((c: any) => ["manual", "review"].includes(c.kind))} onClick={() => void claim("accept")}>{t("明确确认人工验收条件")}</button></div></>}</div>}
      {kind === "task" && detail ? <>
        <p>{t(stateLabels[detail.state] ?? detail.state)} · r{detail.revision} · {teamUsageLabel(detail.usage)}</p><p>{scopeLabel(detail.scope)}</p>
        <div className="team-toolbar">{detail.dependencies.map((d: any) => <button type="button" key={d.taskId} onClick={() => choose(d.taskId)}>{t("依赖")}: {d.taskId} · {t(stateLabels[d.condition] ?? d.condition)}</button>)}</div>
        {detail.blockers.map((blocker: any, i: number) => <div className="team-blocker" key={i}><p>{blocker.message}</p><code>{[blocker.agentId, blocker.attemptId, blocker.scope, blocker.conflictingScope].filter(Boolean).join(" · ")}</code>{blocker.taskId && blocker.taskId !== selected && <button type="button" onClick={() => choose(blocker.taskId)}>{t("打开关联任务")}</button>}<button type="button" onClick={() => { setKind(blocker.action === "evidence" ? "claims" : "reports"); setPageOffset(0); }}>{t("查看报告或证据")}</button></div>)}
        <div className="team-toolbar">{(detail.process === "exit_unknown" || detail.blockers.some((b: any) => b.code === "reconcile" || b.code === "exit_unknown")) && <button type="button" disabled={busy} onClick={() => void mutate("team.control", {action: "reconcile", taskId: selected, revision: detail.revision})}>{t("核查进程退出并恢复协调")}</button>}<button type="button" disabled={busy} onClick={() => { changeDraft(JSON.stringify({ tasks: [{ ...detail.contract, revision: detail.revision + 1 }] }, null, 2)); setEditor(true); }}>{t("编辑新版本")}</button><button type="button" disabled={busy || detail.process === "exit_unknown" || detail.process === "running"} onClick={() => void mutate("team.control", { action: "retry", taskId: selected, revision: detail.revision })}>{t("重试原任务")}</button><button type="button" disabled={busy} onClick={() => void mutate("team.control", { action: "cancel", taskId: selected, revision: detail.revision })}>{t("取消任务")}</button><button type="button" disabled={busy} onClick={() => void repair()}>{t("生成可编辑修复草稿")}</button></div>
        <TeamJsonView key={`${selected}:contract:${detail.revision}`} value={detail.contract}/>
      </> : kind === "task" ? <p>{t("正在读取团队任务…")}</p> : page ? <><TeamJsonView key={`${selected}:${kind}:${pageOffset}:${contextView.current}`} value={page}/><div className="team-toolbar">{kind === "context" ? <><button type="button" disabled={!contextTrail.length} onClick={() => { detailGuard.current.invalidate(); setContextCursor(contextTrail.at(-1)); setContextTrail(contextTrail.slice(0, -1)); }}>{t("上一页")}</button><button type="button" disabled={!page.nextCursor} onClick={() => { detailGuard.current.invalidate(); setContextTrail([...contextTrail, contextCursor]); setContextCursor(page.nextCursor); }}>{t("下一页")}</button></> : <><button type="button" disabled={!pageOffset} onClick={() => setPageOffset(Math.max(0, pageOffset - 5))}>{t("上一页")}</button><button type="button" disabled={page.nextOffset === undefined} onClick={() => setPageOffset(page.nextOffset)}>{t("下一页")}</button></>}</div></> : <p>{t("正在读取团队任务…")}</p>}
    </section>}
  </section>;
}
