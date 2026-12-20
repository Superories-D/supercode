import { ArrowLeft, ListChecks, Plus } from "lucide-react";
import { WorkflowReport } from "./WorkflowReport";
import {WorkspaceCheckpoints} from "./WorkspaceCheckpoints";
import { DeliveryCenter } from "./DeliveryCenter";
import { OperationsCenter } from "./OperationsCenter";
import { WorkflowBuilder } from "./WorkflowBuilder";
import { dispatchHeld, projectKey, projectLimit } from "../shared/dispatch";
import { dependencyBlockers } from "../shared/task-dependencies";
import { TaskDependencies } from "./TaskDependencies";
import React, { useEffect, useState } from "react";
import type { Job, Snapshot,Approval } from "../shared/types";
import { orderTasks } from "../shared/task-order";
import { t, useI18n, errorText } from "./i18n";
import { RecoveryNotice } from "./RecoveryNotice";
import { workspaceAttention } from "./windows-workspace";
import { WindowsTaskFilters } from "./WindowsTaskFilters";
import { WindowsSavedViews } from "./WindowsSavedViews";
import { WorkspaceSetEditor } from "./WindowsWorkingSets";
import { WindowsTaskNotebook } from "./WindowsTaskNotebook";
import { useWindowsWorkspace } from "./useWindowsWorkspace";
import { WindowsTaskPager } from "./WindowsTaskPager";
import { extendTaskSelection, taskPage } from "./windows-task-list";
import { defaultTaskView, filterWorkspaceTasks, taskQueryError, type TaskGroup, type TaskView } from "./windows-task-query";
import "./windows-workspace.css";
import "./task-center.css";
const labels: Record<string, string> = {
  queued: "排队中",
  running: "正在工作",
  preparing: "连接中",
  rotating: "自动切换账户",
  waiting: "等待可用额度",
  pausing: "正在停止",
  paused: "已暂停",
  needs_attention: "需要处理",
  completed: "本轮完成",
  cancelled: "已取消",
  watching: "监控中",
};
const active = (job: Job) =>
  !["completed", "cancelled", "paused"].includes(job.state);
export function WindowsTaskCenter({
  snapshot,
  call,
  open,
  close,
  approval,
  manage,
  initialFilter = "active",
  initialProject = "",
}: {
  snapshot: Snapshot;
  call: (name: string, args?: unknown) => Promise<any>;
  open: (job: Job) => void;
  close: () => void;
  approval?:(a:Approval,respond:(v:unknown)=>void)=>React.ReactNode;
  manage?:(section:string)=>void;
  initialFilter?: string;
  initialProject?: string;
}) {
  useI18n();
  const [workflowReport, setWorkflowReport] = useState<string>();
  const [checkpoints,setCheckpoints]=useState(false);
  const [deliveryCenter, setDeliveryCenter] = useState(false);
  const [cockpit,setCockpit]=useState(false);
  const [building, setBuilding] = useState(false);
  const [editing, setEditing] = useState<Job>();
  const [filter, setFilter] = useState(initialFilter);
  const [project, setProject] = useState(initialProject);
  const [query, setQuery] = useState("");
  const [extraFilters, setExtraFilters] = useState(() => defaultTaskView());
  const [saveWorkingSet, setSaveWorkingSet] = useState(false);
  const [notebookId, setNotebookId] = useState("");
  const { state: workspaceData } = useWindowsWorkspace();
  const [listPage, setListPage] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [report, setReport] =
    useState<{ id: string; ok: boolean; error?: string }[]>();
  const [error, setError] = useState("");
  const jobs = snapshot.jobs.filter((j) => !j.archived);
  const needsAttention = workspaceAttention(snapshot);
  const windows = snapshot.platform === "win32";
  const taskView: TaskView = { ...extraFilters, group: filter as TaskGroup, project, query };
  const setTaskView = (value: TaskView) => { setFilter(value.group); setProject(value.project); setQuery(value.query); setExtraFilters(value); };
  const windowsFiltered = windows ? filterWorkspaceTasks(snapshot, taskView, workspaceData.value.annotations) : undefined;
  const notebookJob = snapshot.jobs.find(job => job.id === notebookId);
  const annotationLabels = [...new Set(Object.values(workspaceData.value.annotations).flatMap(item => item.labels))].sort((a, b) => a.localeCompare(b));
  const filtered = windowsFiltered?.jobs ?? orderTasks(jobs).filter(
    (j) =>
      (!project || projectKey(j.projectCwd || j.cwd, snapshot.platform) === projectKey(project, snapshot.platform)) &&
      `${j.title} ${j.cwd}`.toLowerCase().includes(query.toLowerCase()) &&
      (filter === "all" ||
        (filter === "active"
          ? active(j)
          : filter === "recovering"
            ? !!j.autoRecovery
            : filter === "attention"
              ? needsAttention.has(j.id)
              : j.state === filter)),
  );
  const eligible = filtered.filter(
    (j) =>
      !j.archived && !["completed", "cancelled"].includes(j.state) &&
      (!j.existing || j.existing.phase === "managed"),
  );
  const targets = eligible.filter((j) => selected.includes(j.id));
  const pagination = taskPage(filtered, listPage, pageSize);
  const displayed = windows ? pagination.items : filtered;
  const viewSignature = JSON.stringify(taskView);
  useEffect(() => { setListPage(0); }, [viewSignature]);
  useEffect(() => { if (windows && listPage !== pagination.index) setListPage(pagination.index); }, [windows, listPage, pagination.index]);
  useEffect(() => {
    const valid = new Set(snapshot.jobs.map(job => job.id));
    setSelected(previous => { const next = previous.filter(id => valid.has(id)); return next.length === previous.length ? previous : next; });
  }, [snapshot.jobs]);
  const addSelection = (ids: string[]) => {
    const next = extendTaskSelection(selected, ids);
    if (next.exceeded) setError(t("最多选择 100 个会话，已有选择已保留"));
    else { setSelected(next.ids); setError(""); }
  };
  const projectPaused = snapshot.dispatch?.projects.some(
    (cwd) =>
      projectKey(cwd, snapshot.platform) ===
      projectKey(project, snapshot.platform),
  );
  async function setDispatch(paused: boolean, cwd?: string) {
    setBusy(true);
    setError("");
    try {
      await call("scheduler.dispatch", { paused, ...(cwd ? { cwd } : {}) });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function setLimit(limit: number | null) {
    setBusy(true);
    setError("");
    try {
      await call("scheduler.projectLimit", { cwd: project, limit });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  const run = async (action: "pause" | "resume") => {
    setBusy(true);
    setError("");
    setReport(undefined);
    try {
      const response = await call("jobs.control", {
        ids: targets.map((j) => j.id),
        action,
      });
      setReport(response.results);
      setSelected(
        response.results
          .filter((r: { ok: boolean }) => !r.ok)
          .map((r: { id: string }) => r.id),
      );
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (deliveryCenter) return <DeliveryCenter snapshot={snapshot} call={call} open={open} back={() => setDeliveryCenter(false)}/>;
  if(cockpit)return <OperationsCenter snapshot={snapshot} call={call} open={open} back={()=>setCockpit(false)} approval={approval} manage={manage}/>;
  return (
    <main className={windows ? "task-center windows-task-center" : "task-center"} data-testid="task-center">
      <header className="wt-hero-header">
        <div className="tw-heading">
          <h1>{t("任务中心")}</h1>
        </div>
        <div className="tw-header-actions">
          <button onClick={close}><ArrowLeft size={15}/>{t("返回聊天")}</button>
          <button onClick={() => setCheckpoints(true)}>{t("工作区检查点")}</button>
          <button onClick={() => setCockpit(true)}>{t("任务运行台")}</button>
          <button onClick={() => setDeliveryCenter(true)}>{t("交付中心")}</button>
          <button className="tw-primary workflow-trigger" onClick={() => setBuilding(true)}>
            <Plus size={15}/>{t("新建工作流")}
          </button>
        </div>
      </header>
      {windows && <WindowsSavedViews view={taskView} change={setTaskView}/>}
      {checkpoints&&<WorkspaceCheckpoints call={call} jobs={jobs} initialCwd={project} initialJob={jobs.find(job=>selected.length===1&&job.id===selected[0])} close={()=>setCheckpoints(false)} open={job=>{setCheckpoints(false);open(job);}}/>}
      <section className="dispatch-controls">
        <div>
          <strong>
            {t(snapshot.dispatch?.paused ? "调度已暂停" : "自动调度已开启")}
          </strong>
          <p>
            {t(
              "暂停调度只阻止新任务启动，当前任务会继续完成。设置在重启后保留。",
            )}
          </p>
        </div>
        <button
          disabled={busy}
          onClick={() => void setDispatch(!snapshot.dispatch?.paused)}
        >
          {t(snapshot.dispatch?.paused ? "开启全局调度" : "暂停全局调度")}
        </button>
      </section>
      <div className="task-summary">
        {[
          ["active", "进行中", jobs.filter(active).length],
          ["recovering", "自动恢复", jobs.filter((j) => j.autoRecovery).length],
          [
            "attention",
            "需要处理",
            needsAttention.size,
          ],
          ["paused", "已暂停", jobs.filter((j) => j.state === "paused").length],
          ["all", "全部任务", jobs.length],
        ].map(([value, label, count]) => (
          <button
            key={value}
            aria-pressed={filter === value}
            onClick={() => setFilter(String(value))}
          >
            <strong>{count}</strong>
            {t(String(label))}
          </button>
        ))}
      </div>
      <div className="task-filters">
        <input
          aria-label={t("搜索任务")}
          data-testid={windows ? "windows-task-search" : undefined}
          placeholder={t(windows ? "搜索标题、目录，或输入 state:running" : "搜索任务")}
          maxLength={windows ? 512 : undefined}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label={t("筛选项目")}
          value={project}
          onChange={(e) => setProject(e.target.value)}
        >
          <option value="">{t("全部项目")}</option>
          {[
            ...new Set([
              ...jobs.map((j) => j.projectCwd || j.cwd),
              ...(snapshot.dispatch?.projects || []),
              ...(snapshot.projectLimits || []).map((p) => p.cwd),
            ]),
          ].map((cwd) => (
            <option key={cwd} value={cwd}>
              {cwd}
            </option>
          ))}
        </select>
      </div>
      {windows && <WindowsTaskFilters view={taskView} change={setTaskView} labels={annotationLabels}/>}
      {windowsFiltered?.error && <p className="wt-query-error" role="alert">{t(taskQueryError(windowsFiltered.error))}{windowsFiltered.error.value ? `: ${windowsFiltered.error.value}` : ""}</p>}
      {project && (
        <button
          className="project-dispatch"
          disabled={busy}
          onClick={() => void setDispatch(!projectPaused, project)}
        >
          {t(projectPaused ? "开启此项目调度" : "暂停此项目调度")}
        </button>
      )}
      {project && (
        <label className="project-limit">
          {t("项目并发上限")}
          <select
            disabled={busy}
            value={
              projectLimit(snapshot, { cwd: project }, snapshot.platform) || ""
            }
            onChange={(e) =>
              void setLimit(e.target.value ? Number(e.target.value) : null)
            }
          >
            <option value="">{t("跟随全局上限")}</option>
            {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <small>
            {t("降低上限不会中断正在运行的任务；名额释放后自动继续排队任务。")}
          </small>
        </label>
      )}
      <div className="queue-actions" data-selection={selected.length} data-results={filtered.length}>
        {windows && <button disabled={!selected.length || busy} onClick={() => setSaveWorkingSet(true)}>{t("保存为工作集")}</button>}
        <button
          disabled={busy || (windows ? !displayed.length : !eligible.length)}
          onClick={() => windows ? addSelection(displayed.map(job => job.id)) : setSelected(eligible.slice(0, 100).map((j) => j.id))}
        >
          {t(windows ? "选择此页" : "选择当前列表")}
        </button>
        {windows && <button disabled={busy || !filtered.length || filtered.length > 100} title={t("全部匹配不超过 100 项时可一次选择")} onClick={() => { setSelected(filtered.map(job => job.id)); setError(""); }}>{t("选择全部匹配")}</button>}
        <button
          disabled={busy || !targets.length}
          onClick={() => void run("pause")}
        >
          {t("暂停所选")} ({targets.length})
        </button>
        <button
          disabled={
            busy ||
            !targets.length ||
            targets.some(
              (j) =>
                !["paused", "needs_attention"].includes(j.state) ||
                j.autoRecovery,
            )
          }
          onClick={() => void run("resume")}
        >
          {t("恢复所选")}
        </button>
        <button
          disabled={busy || !selected.length}
          onClick={() => setSelected([])}
        >
          {t("清除选择")}
        </button>
      </div>
      {windows && selected.length > 0 && <p className="wt-selection-summary" role="status">{t("已选 {count} 个会话，当前筛选中 {actionable} 个可批量操作", { count: selected.length, actionable: targets.length })}<small>{t("跨页保留选择；被筛选隐藏的会话不参与批量操作。")}</small></p>}
      {error && <p role="alert">{error}</p>}
      {report && (
        <div role="status" className="task-report">
          <p>
            {t("已完成 {ok} 项，失败 {failed} 项", {
              ok: report.filter((r) => r.ok).length,
              failed: report.filter((r) => !r.ok).length,
            })}
          </p>
          {report
            .filter((r) => !r.ok)
            .map((r) => (
              <p key={r.id}>
                {jobs.find((j) => j.id === r.id)?.title || r.id}:{" "}
                {errorText(r.error)}
              </p>
            ))}
        </div>
      )}
      {workflowReport && (
        <WorkflowReport
          id={workflowReport}
          call={call}
          close={() => setWorkflowReport(undefined)}
        />
      )}
      {saveWorkingSet && <WorkspaceSetEditor jobs={snapshot.jobs} seedIds={selected} close={() => setSaveWorkingSet(false)}/>}
      {windows && notebookJob && <WindowsTaskNotebook key={notebookJob.id} job={notebookJob} close={() => setNotebookId("")}/>}
      {building && (
        <WorkflowBuilder
          jobs={snapshot.jobs}
          cwd={project}
          call={call}
          close={() => setBuilding(false)}
        />
      )}
      {editing && (
        <TaskDependencies
          job={snapshot.jobs.find((j) => j.id === editing.id) || editing}
          jobs={snapshot.jobs}
          call={call}
          close={() => setEditing(undefined)}
        />
      )}
      {windows && <WindowsTaskPager page={pagination} changePage={setListPage} changeSize={size => { setPageSize(size); setListPage(0); }} sort={taskView.sort} changeSort={sort => setTaskView({ ...taskView, sort })}/>}
      <div className="task-list" data-testid={windows ? "windows-task-list" : undefined}>
        {displayed.map((job) => (
          <article key={job.id} data-job-id={job.id}>
            <div className="task-card-title">
              <input
                type="checkbox"
                aria-label={job.title}
                disabled={busy || (!windows && !eligible.includes(job))}
                checked={selected.includes(job.id)}
                onChange={(e) =>
                  e.target.checked ? addSelection([job.id]) : setSelected(ids => ids.filter(id => id !== job.id))
                }
              />
              <button onClick={() => open(job)}>{job.title}</button>
              <small>
                {job.autoRecovery ? t("正在自动恢复") : t(labels[job.state])}
                {job.archived && ` · ${t("已归档")}`}
              </small>
            </div>
            {job.workflow && (
              <div className="workflow-label">
                {job.workflow.title} · {job.workflow.step}/{job.workflow.total}{" "}
                <button
                  className="workflow-report-trigger"
                  onClick={() => setWorkflowReport(job.workflow!.id)}
                >
                  {t("工作流交付报告")}
                </button>
              </div>
            )}
            <p className="task-cwd">{job.projectCwd || job.cwd}</p>
            {windows && <div className="wt-task-annotation"><div>{workspaceData.value.annotations[job.id]?.labels.map(label => <button className="ww-tag" key={label} onClick={() => setTaskView({ ...taskView, group: "all", label })}>{label}</button>)}</div><button aria-label={t("编辑 {name} 的标签与备注", { name: job.title })} onClick={() => setNotebookId(job.id)}>{t(workspaceData.value.annotations[job.id]?.notes ? "查看个人备注" : "标签与备注")}</button>{workspaceData.value.annotations[job.id]?.notes && <p>{workspaceData.value.annotations[job.id].notes.slice(0, 140)}{workspaceData.value.annotations[job.id].notes.length > 140 ? "…" : ""}</p>}</div>}
            <small>
              {t("待发送队列")} · {job.queuedMessages?.length || 0} ·{" "}
              {t(
                job.priority === "high"
                  ? "优先执行"
                  : job.priority === "low"
                    ? "空闲时执行"
                    : "普通优先级",
              )}
            </small>
            {dispatchHeld(snapshot, job, snapshot.platform) &&
              ["queued", "waiting"].includes(job.state) && (
                <p>{t("调度已暂停")}</p>
              )}
            {!!job.dependsOn?.length && (
              <p className="task-dependencies">
                {t("前置任务")} ·{" "}
                {job.dependsOn
                  .map(
                    (id) =>
                      snapshot.jobs.find((j) => j.id === id)?.title ||
                      t("已删除的任务"),
                  )
                  .join(" → ")}{" "}
                ·{" "}
                {t("等待 {count} 项完成", {
                  count: dependencyBlockers(job, snapshot.jobs).length,
                })}
              </p>
            )}
            {["queued", "waiting", "paused"].includes(job.state) && (
              <button
                className="dependencies-trigger"
                onClick={() => setEditing(job)}
              >
                {t("设置前置任务")}
              </button>
            )}
            {job.autoRecovery && <RecoveryNotice job={job} />}
            {job.lastError && !job.autoRecovery && (
              <p className="task-error">{job.lastError}</p>
            )}
          </article>
        ))}
      </div>
      {!filtered.length && <section className="task-no-results">
        <ListChecks size={26}/>
        <p>{t("没有符合条件的任务")}</p>
        {filter !== "all" && <button type="button" onClick={() => setFilter("all")}>{t("全部任务")}</button>}
      </section>}
    </main>
  );
}
