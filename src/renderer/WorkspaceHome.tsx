import React from "react";
import {
  ArrowRight,
  ArrowUpRight,
  CircleAlert,
  FolderOpen,
  GitCompareArrows,
  ListTodo,
  MessageSquare,
  Plus,
  Search,
  Sparkles,
} from "lucide-react";
import type { Job, Snapshot } from "../shared/types";
import { projectKey as dispatchProjectKey } from "../shared/dispatch";
import { RelayMark } from "./RelayArt";
import { t } from "./i18n";
import { homeJobs, homeProjects, projectShortName } from "./workspace-home";

export function WorkspaceHome({
  snapshot,
  cwd,
  projects,
  open,
  project,
  choose,
  tasks,
  attention: openAttention,
  prompt,
}: {
  snapshot?: Snapshot;
  cwd: string;
  projects: { cwd: string; name?: string }[];
  open: (job: Job) => void;
  project: (cwd: string) => void;
  choose: () => void;
  attention?: () => void;
  tasks: () => void;
  prompt: (value: string) => void;
}) {
  const { recent, attention, active } = homeJobs(
    snapshot?.jobs || [],
    snapshot?.approvals || [],
  );
  const [query, setQuery] = React.useState("");
  const [limit, setLimit] = React.useState(6);
  const [onlyHere, setOnlyHere] = React.useState(true);
  const platform = snapshot?.platform ?? "";
  const projectKey = (path: string) => dispatchProjectKey(path, platform);
  const matches = homeProjects(recent, projects, cwd, platform, query);
  const here = !!cwd && onlyHere;
  const visibleChats = recent.filter(job => !here || projectKey(job.projectCwd || job.cwd) === projectKey(cwd));
  const currentName = projects.find(p => projectKey(p.cwd) === projectKey(cwd))?.name || projectShortName(cwd);

  return (
    <section className="workspace-home" aria-label={t("工作台首页")}>
      <header className="workspace-home-heading">
        <RelayMark/>
        <div>
          <h1>{t("今天想做什么？")}</h1>
          {cwd && <button type="button" className="home-directory" onClick={choose} title={cwd}>
            <FolderOpen size={14}/><span>{currentName}</span><ArrowUpRight size={13}/>
          </button>}
        </div>
      </header>

      <section className="workspace-starters">
        <div>
          {[
            {
              icon: FolderOpen,
              title: t("理解项目"),
              text: t("了解这个项目的结构"),
            },
            {
              icon: GitCompareArrows,
              title: t("检查改动"),
              text: t("审查当前项目中尚未提交的修改"),
            },
            {
              icon: Sparkles,
              title: t("完善测试"),
              text: t("为项目补充测试"),
            },
          ].map((item) => (
            <button
              type="button"
              key={item.title}
              onClick={() => prompt(item.text)}
            >
              <item.icon size={18} />
              <span>
                <strong>{item.title}</strong>
                <small>{item.text}</small>
              </span>
              <ArrowUpRight size={15} />
            </button>
          ))}
        </div>
      </section>
      <div className="workspace-status-strip">
        {active.length > 0 && <button type="button" onClick={tasks}>
          <span className="workspace-live-dot" />
          <strong>{active.length}</strong>
          <span>{t("进行中")}</span>
          <ArrowUpRight size={14} />
        </button>}
        {attention.length > 0 && <button
          type="button"
          onClick={openAttention || tasks}
          className="has-attention"
        >
          <CircleAlert size={15} />
          <strong>{attention.length}</strong>
          <span>{t("等待你处理")}</span>
          <ArrowUpRight size={14} />
        </button>}
        <button type="button" onClick={tasks}>
          <ListTodo size={15} />
          <span>{t("任务队列")}</span>
          <ArrowRight size={14} />
        </button>
      </div>

      {!!attention.length && (
        <section className="workspace-attention">
          <div className="workspace-section-heading">
            <h2>{t("先处理这些")}</h2>
            <span>{t("审批、问题与异常任务")}</span>
          </div>
          {attention.slice(0, 3).map((job) => (
            <button type="button" key={job.id} onClick={() => open(job)}>
              <CircleAlert size={16} />
              <span>
                <strong>{job.title}</strong>
                <small>{projectShortName(job.projectCwd || job.cwd)}</small>
              </span>
              <ArrowRight size={16} />
            </button>
          ))}
        </section>
      )}

      <div className="workspace-home-columns">
        <section>
          <div className="workspace-section-heading">
            <h2>{t("最近的聊天")}</h2>
            {cwd && <button className="recent-scope" type="button" aria-pressed={onlyHere}
              onClick={() => setOnlyHere(value => !value)}>{t("仅此项目")}</button>}
          </div>
          <div className="workspace-recent">
            {visibleChats.slice(0, 5).map((job) => (
              <button type="button" key={job.id} onClick={() => open(job)}>
                <MessageSquare size={16} />
                <span>
                  <strong>{job.title}</strong>
                  <small>{projectShortName(job.projectCwd || job.cwd)}</small>
                </span>
                <span className={`workspace-state state-${job.state}`}>
                  {t(
                    job.state === "completed"
                      ? "本轮完成"
                      : job.state === "paused"
                        ? "已暂停"
                        : job.state === "needs_attention"
                          ? "需要处理"
                          : active.some((j) => j.id === job.id)
                            ? "进行中"
                            : "已取消",
                  )}
                </span>
              </button>
            ))}
            {!visibleChats.length && (
              <div className="workspace-empty">
                <MessageSquare size={22} />
                <p>{t(here ? "这里还没有对话，可以直接在下方输入。" : "你的下一段工作，从下方输入框开始。")}</p>
              </div>
            )}
          </div>
        </section>

        <section>
          <div className="workspace-section-heading">
            <h2>{t("选择项目")}</h2>
            <button
              type="button"
              onClick={choose}
              title={t("选择项目目录")}
              aria-label={t("选择项目目录")}
            >
              <Plus size={16} />
            </button>
          </div>
          {(query || matches.length > 6) && <label className="home-project-search">
            <Search size={14}/>
            <input type="search" aria-label={t("筛选项目名称或目录")} placeholder={t("查找项目")}
              value={query} onChange={event => { setQuery(event.target.value); setLimit(6); }}/>
          </label>}
          <div className="workspace-projects">
            {matches.slice(0, limit).map((p) => (
              <button
                type="button"
                key={p.cwd}
                title={p.cwd}
                aria-pressed={projectKey(cwd) === projectKey(p.cwd)}
                onClick={() => { setQuery(""); setLimit(6); setOnlyHere(true); project(p.cwd); }}
              >
                <FolderOpen size={17} />
                <span>
                  <strong>{p.name || projectShortName(p.cwd)}</strong>
                  <small>{p.cwd}</small>
                </span>
                {projectKey(cwd) === projectKey(p.cwd) && <span className="workspace-project-dot" />}
              </button>
            ))}
            {matches.length > limit && <button type="button" className="home-more"
              onClick={() => setLimit(value => value + 12)}>
              {t("显示更多项目（{count}）", {count: matches.length - limit})}
            </button>}
            {!matches.length && query && <p className="workspace-empty">{t("没有匹配的项目")}</p>}
            {!matches.length && (
              <button type="button" onClick={choose}>
                <FolderOpen size={18} />
                <span>
                  <strong>{t("选择项目目录")}</strong>
                </span>
              </button>
            )}
          </div>
        </section>
      </div>

    </section>
  );
}
