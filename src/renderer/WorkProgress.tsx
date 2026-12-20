import React, { useId, useState } from "react";
import { Check, ChevronDown, CircleAlert, CircleDashed, LoaderCircle, ListChecks } from "lucide-react";
import type { Approval, ChatItem, Job } from "../shared/types";
import { activityStatus, isToolActivity } from "./activity-workspace";
import { t, useI18n } from "./i18n";
import "./work-progress.css";

type Props = { job: Job; items: ChatItem[]; approvals: Approval[]; fallback: string };
type Step = { text: string; state: "done" | "active" | "pending" };
const concise = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 240);

function steps(item?: ChatItem): Step[] {
  if (!item) return [];
  let raw: unknown = item.data?.plan;
  if (!Array.isArray(raw) && item.detail && item.detail.length <= 65536) {
    try { raw = JSON.parse(item.detail); } catch { return []; }
  }
  if (!Array.isArray(raw)) return [];
  return raw.filter(p => typeof p?.step === "string" && p.step.trim()).map(p => ({
    text: concise(p.step),
    state: p.status === "completed" ? "done" :
      ["inProgress", "in_progress", "running"].includes(p.status) ? "active" : "pending",
  }));
}

// Activity text may include command output. Show only the operation category,
// never the raw invocation, tool arguments, response body or reasoning stream.
function describe(item: ChatItem) {
  const kind = item.kind === "mcpToolCall" ? item.data?.kind : item.kind;
  if (kind === "commandExecution" || kind === "execute") {
    const command = item.text.split("\n", 1)[0].slice(0, 300);
    if (/\b(vitest|jest|pytest|go test|cargo test|(?:npm|pnpm|yarn)(?:\.cmd)? (?:run )?test)\b/i.test(command)) return t("运行测试");
    if (/\b(?:build|tsc|electron-builder|make|cmake)\b/i.test(command)) return t("构建项目");
    if (/\b(?:rg|grep|findstr|Select-String|Get-Content|cat|Get-ChildItem)\b/i.test(command)) return t("查阅项目文件");
    if (/\bgit (status|diff|log|show)\b/i.test(command)) return t("检查代码变更");
    return t("运行命令");
  }
  if (["fileChange", "edit", "delete", "move"].includes(kind)) return t("修改文件");
  if (kind === "read" || kind === "search") return t("查阅项目文件");
  if (kind === "webSearch" || kind === "fetch") return t("查找网络资料");
  if (kind === "subAgentActivity" || kind === "collabAgentToolCall") return t("协调子代理");
  if (kind === "imageGeneration") return t("生成图像");
  return t("调用工具");
}

export function summarizeWork({ job, items, approvals, fallback }: Props) {
  const request = approvals.find(a => a.jobId === job.id && !a.responsePending);
  const waiting = request && (request.kind === "input" ? t("等待你回答问题") : t("等待你审批"));
  // Before the new turn is acknowledged, never replay the last turn's plan.
  const running = job.state === "running" && !job.autoRecovery;
  const current: ChatItem[] = [];
  if (running) {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item.role === "user" && (!job.turnId || item.turnId !== job.turnId)) break;
      if (job.turnId && item.turnId && item.turnId !== job.turnId) continue;
      if (!item.turnId && job.turnId && item.kind === "plan" && item.id !== job.turnId + ":plan") continue;
      current.push(item);
    }
  }
  const plan = steps(current.find(item => item.kind === "plan"));
  const activeStep = plan.find(step => step.state === "active");
  const progress = current.find(item => item.role === "assistant" && item.kind === "agentMessage" &&
    item.data?.phase === "commentary" && item.status !== "running" && item.text.trim());
  const tools = current.filter(item => isToolActivity(item) && !["diff", "relayAutoApproval"].includes(item.kind));
  const active = tools.filter(item => activityStatus(item) === "running");
  const done = tools.filter(item => activityStatus(item) === "finished").length;
  const failed = tools.length - done - active.length;
  const permitted = current.filter(item => item.kind === "relayAutoApproval").length;
  const note = progress ? concise(progress.text) : "";
  const action = active.length ? describe(active[0]) : "";
  const headline = waiting || activeStep?.text || action || note ||
    (job.autoRecovery || job.provider === "gemini" ? fallback : t(job.stage || fallback));
  const agents = running ? job.agents?.filter(a => a.threadId !== job.threadId && a.status === "running").length : 0;
  return { headline, waiting, action, note, plan, tools, active, done, failed, permitted, agents };
}

export function WorkProgress(props: Props) {
  useI18n();
  const [open, setOpen] = useState(false);
  const id = useId();
  const { headline, waiting, plan, tools, note, action, done, failed, permitted, agents, active } = summarizeWork(props);
  const recent = [...active, ...tools.filter(item => activityStatus(item) !== "running")].slice(0, 5);
  const completed = plan.filter(s => s.state === "done").length;
  const summary = [
    action && headline !== action && action,
    active.length > 1 && t("{count} 项进行中", { count: active.length }),
    done > 0 && t("已完成 {count} 项操作", { count: done }),
    failed > 0 && t("{p0} 项失败", { p0: failed }),
    !!agents && t("{count} 个子代理正在工作", { count: agents }),
    permitted > 0 && t("已选择自动允许 {count} 次", { count: permitted }),
  ].filter(Boolean).join(" · ");
  const canOpen = !!(plan.length || recent.length || note && note !== headline);
  return <section data-work-progress="" className="work-progress" aria-label={t("执行概述")}>
    <button className="work-progress-toggle" type="button" disabled={!canOpen}
      aria-expanded={canOpen ? open : undefined} aria-controls={canOpen ? id : undefined}
      onClick={() => setOpen(v => !v)}>
      {waiting ? <CircleAlert size={16}/> : <ListChecks size={17}/>}
      <span className="work-progress-label">{t("执行概述")}</span>
      <span role="status" aria-atomic="true" className="work-progress-title" title={headline}>{headline}</span>
      {!!plan.length && <span className="work-progress-count">{completed}/{plan.length}</span>}
      {canOpen && <ChevronDown size={14} className="work-progress-arrow"/>}
    </button>
    {!!summary && <div className="work-progress-summary">{summary}</div>}
    {canOpen && <div id={id} hidden={!open} className="work-progress-detail">
      {note && note !== headline && <p>{note}</p>}
      {!!plan.length && <ol aria-label={t("执行计划")}>{plan.map((step, i) =>
        <li key={i} data-step={step.state} aria-current={step.state === "active" ? "step" : undefined}>
          {step.state === "done" ? <Check size={14}/> : step.state === "active" ?
            <LoaderCircle className="spin" size={14}/> : <CircleDashed size={14}/>}
          <span>{step.text}</span>
        </li>)}</ol>}
      {!!recent.length && <ul aria-label={t("最近操作")}>{recent.map(item => {
        const status = activityStatus(item);
        return <li key={item.id} data-step={status}><span>{describe(item)}</span>
          <small>{status === "running" ? t("进行中") : status === "failed" ? t("未完成") : t("已完成")}</small>
        </li>;
      })}</ul>}
    </div>}
  </section>;
}
