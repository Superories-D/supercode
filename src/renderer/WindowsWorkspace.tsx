import React, { useState } from "react";
import { Activity, ArrowRight, CheckCircle2, CircleAlert, FolderOpen, Layers, MessageSquare, Plus, RefreshCw, Sparkles } from "lucide-react";
import type { DesktopData } from "../core/desktop";
import type { Job, Snapshot } from "../shared/types";
import { formatDate, t, useI18n } from "./i18n";
import { recentWorkspaceJobs, workspaceAttention, workspaceProjects, workspaceStates, workspaceSummary } from "./windows-workspace";
import "./windows-workspace.css";
import { WindowsReadiness } from "./WindowsReadiness";
import { WindowsWorkingSets } from "./WindowsWorkingSets";

export interface WindowsWorkspaceProps {
  snapshot: Snapshot;
  desktop: DesktopData;
  call: (name: string, args?: unknown) => Promise<any>;
  open: (job: Job) => void;
  newChat: (cwd?: string) => void;
  addProject: () => void;
  tasks: (filter?: string, project?: string) => void;
  settings: (section: string) => void;
  commands?: () => void;
}

export function WindowsWorkspace({ snapshot, desktop, call, open, newChat, addProject, tasks, settings, commands }: WindowsWorkspaceProps) {
  useI18n();
  const [projectLimit, setProjectLimit] = useState(6);
  const summary = workspaceSummary(snapshot);
  const projects = workspaceProjects(snapshot, desktop.projects);
  const attention = workspaceAttention(snapshot);
  const recent = recentWorkspaceJobs(snapshot.jobs);
  return <main className="windows-workspace" data-testid="windows-workspace" aria-label={t("Windows 工作台")} tabIndex={-1}>
    <header className="ww-header">
      <div><p className="ww-eyebrow">WINDOWS WORKSPACE</p><h1>{t("从这里继续工作")}</h1><p>{t("项目、会话与需要你处理的事项，都在眼前。")}</p></div>
      <div className="ww-actions">
        {commands && <button onClick={commands}><Sparkles size={16}/>{t("命令面板")}<kbd>Ctrl ⇧ P</kbd></button>}
        <button className="ww-primary" onClick={() => newChat()}><Plus size={16}/>{t("新聊天")}</button>
      </div>
    </header>
    <WindowsReadiness snapshot={snapshot} projects={desktop.projects} call={call} settings={settings} addProject={addProject} newChat={() => newChat()}/>
    <section className="ww-metrics" aria-label={t("工作状态概览")}>
      {([
        ["active", "进行中", summary.active, Activity],
        ["attention", "需要你处理", summary.attention, CircleAlert],
        ["recovering", "自动恢复", summary.recovering, RefreshCw],
        ["completed", "已完成的轮次", summary.completed, CheckCircle2],
      ] as const).map(([filter, label, count, Icon]) => <button key={filter} onClick={() => tasks(filter)} className={filter === "attention" && count ? "ww-attention-metric" : ""}>
        <span><Icon size={17}/>{t(label)}</span><strong>{count}</strong><small>{t("查看任务")}<ArrowRight size={12}/></small>
      </button>)}
    </section>
    {snapshot.dispatch?.paused && <div className="ww-notice" role="status"><CircleAlert size={17}/><span>{t("全局调度已暂停，正在运行的任务会继续完成。")}</span><button onClick={() => tasks("active")}>{t("管理调度")}</button></div>}
    <WindowsWorkingSets jobs={snapshot.jobs} open={open}/>
    <div className="ww-columns">
      <section className="ww-projects" aria-labelledby="ww-projects-title">
        <div className="ww-section-heading"><h2 id="ww-projects-title"><FolderOpen size={19}/>{t("我的项目")}</h2><button onClick={addProject}><Plus size={15}/>{t("添加项目")}</button></div>
        {!projects.length && <div className="ww-empty"><Layers size={30}/><h3>{t("给工作一个起点")}</h3><p>{t("选择项目目录，聊天、文件审阅和任务进展就会聚合到这里。")}</p><button className="ww-primary" onClick={addProject}>{t("选择项目目录")}</button></div>}
        <div className="ww-project-grid">{projects.slice(0, projectLimit).map(project => <article className="ww-project-card" key={project.key}>
          <div className="ww-project-title"><FolderOpen size={19}/><h3 title={project.cwd}>{project.title || t("未关联项目")}</h3>{project.pinned && <span className="ww-tag">{t("置顶")}</span>}</div>
          <p className="ww-path" title={project.cwd}>{project.cwd || t("未关联项目")}</p>
          <div className="ww-project-stats"><span>{t("{count} 个会话", { count: project.jobs.length })}</span><span>{t("{count} 项进行中", { count: project.active })}</span></div>
          {project.attention > 0 && <button className="ww-needs-action" onClick={() => tasks("attention", project.cwd)}><CircleAlert size={14}/>{t("{count} 项需要处理", { count: project.attention })}<ArrowRight size={13}/></button>}
          <footer><button onClick={() => tasks("all", project.cwd)}>{t("浏览项目")}<ArrowRight size={13}/></button><button onClick={() => newChat(project.cwd)} aria-label={t("在项目 {name} 中新建聊天", { name: project.title })}><Plus size={15}/>{t("新聊天")}</button></footer>
        </article>)}</div>
        {projects.length > projectLimit && <button className="ww-load-more" onClick={() => setProjectLimit(value => value + 6)}>{t("更多项目")} · {projects.length - projectLimit}</button>}
      </section>
      <section className="ww-recent" aria-labelledby="ww-recent-title"><div className="ww-section-heading"><h2 id="ww-recent-title"><MessageSquare size={18}/>{t("最近的工作")}</h2><button onClick={() => tasks("all")}>{t("查看全部")}</button></div>
        {!recent.length && <div className="ww-empty ww-empty-compact"><MessageSquare size={27}/><h3>{t("第一段对话，从一个目标开始")}</h3><p>{t("描述你想完成的工作，发送前可以选择模型和权限。")}</p></div>}
        <div className="ww-recent-list">{recent.map(job => <button key={job.id} onClick={() => open(job)} className="ww-recent-item">
          <span className={`ww-state-dot ${attention.has(job.id) ? "attention" : job.state}`} aria-hidden="true"/>
          <span><strong>{job.title}</strong><small>{t(job.autoRecovery ? "正在自动恢复" : workspaceStates[job.state])} · {formatDate(job.updatedAt)}</small></span><ArrowRight size={14}/>
        </button>)}</div>
        <p className="ww-footnote">{t("此处展示本机记录，打开会话不会自动执行任务。")}</p>
      </section>
    </div>
  </main>;
}
