import React from "react";
import { ArrowRight, Folder, History, MessageSquare, MessagesSquare, Plus, RotateCcw, Target } from "lucide-react";
import type { Snapshot, Job } from "../shared/types";
import type { WindowsProjectProfile, WindowsWorkItem } from "../shared/windows-workbench";
import { projectKey } from "../shared/dispatch";
import { ProjectArt } from "./RelayArt";
import { homeJobs, projectShortName } from "./workspace-home";
import { t, formatDate } from "./i18n";

interface OverviewProps {
  project?: WindowsProjectProfile;
  snapshot: Snapshot;
  latest?: WindowsWorkItem;
  resume: (item: WindowsWorkItem) => void;
  open: (job: Job) => void;
  chat: () => void;
  create: () => void;
  restore?: () => void;
  all: () => void;
}

export function ProjectOverview({project, snapshot, latest, resume, open, chat, create, restore, all}: OverviewProps) {
  const { recent } = homeJobs(snapshot.jobs, snapshot.approvals);
  const normalize = (path: string) => projectKey(path, snapshot.platform);
  const chats = recent.filter(job => !project || normalize(job.projectCwd || job.cwd) === normalize(project.cwd)).slice(0, 5);
  return <section className={project ? "wmc-work-empty" : "wmc-welcome"}>
    <div className="overview-page">
      <div className="overview-intro">
        <div>
          {project && <div className="overview-location" title={project.cwd}><Folder size={15}/><span>{project.cwd}</span></div>}
          <h2>{project ? project.name : t("从哪里开始？")}</h2>
          {project?.description ? <p>{project.description}</p> : !project && <p>{t("直接聊一个想法，或选择项目目录，把相关的对话和目标放在一起。")}</p>}
          <div className="overview-actions">
            <button type="button" className="wmc-primary" onClick={chat}><MessagesSquare size={17}/>{t("新聊天")}</button>
            <button type="button" className="overview-create" onClick={create}><Plus size={17}/>{project ? t("建立工作目标") : t("建立项目工作区")}</button>
          </div>
          {!project && restore && <button className="overview-restore" type="button" data-testid="mission-restore-project" onClick={restore}><RotateCcw size={14}/>{t("从离线备份恢复")}</button>}
        </div>
        <ProjectArt/>
      </div>
      {latest && <button type="button" className="overview-resume" onClick={() => resume(latest)}>
        <span className="resume-icon"><Target size={21}/></span>
        <span><small>{t("最近更新的目标")}</small><strong>{latest.title}</strong></span>
        <ArrowRight size={17}/>
      </button>}
      <div className="overview-recents">
        <header>
          <h3><History size={17}/>{t("最近的聊天")}</h3>
          <button type="button" onClick={all}>{t("查看全部")}<ArrowRight size={14}/></button>
        </header>
        {chats.map(job => <button type="button" key={job.id} title={job.title} onClick={() => open(job)}>
          <MessageSquare size={16}/><span>{job.title}</span>
          {!project && <small>{projectShortName(job.projectCwd || job.cwd)}</small>}
          <time>{formatDate(job.updatedAt)}</time>
        </button>)}
        {!chats.length && <p>{t("开始对话后，可以在这里接着聊。")}</p>}
      </div>
    </div>
  </section>;
}
