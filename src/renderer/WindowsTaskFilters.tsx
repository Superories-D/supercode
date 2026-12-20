import React from "react";
import { Filter, X } from "lucide-react";
import { t, useI18n } from "./i18n";
import { taskStates, type TaskView } from "./windows-task-query";
import { workspaceStates } from "./windows-workspace";

export function WindowsTaskFilters({ view, change, labels = [] }: { view: TaskView; change: (view: TaskView) => void; labels?: string[] }) {
  useI18n();
  const count = view.states.length + Number(view.pinned) + Number(view.archived) + Number(!!view.label);
  return <div className="wt-advanced-filters">
    <details><summary><Filter size={14}/>{t("组合筛选")}{count > 0 && <span className="ww-tag">{count}</span>}</summary><div className="wt-filter-content">
      <fieldset><legend>{t("任务状态，可多选")}</legend><div className="wt-state-options">{taskStates.map(state => <label key={state}><input type="checkbox" checked={view.states.includes(state)} onChange={event => change({ ...view, group: "all", states: event.target.checked ? [...view.states, state] : view.states.filter(item => item !== state) })}/>{t(workspaceStates[state])}</label>)}</div></fieldset>
      <div className="wt-filter-switches"><label><input type="checkbox" checked={view.pinned} onChange={event => change({ ...view, pinned: event.target.checked })}/>{t("仅置顶会话")}</label><label><input type="checkbox" checked={view.archived} onChange={event => change({ ...view, archived: event.target.checked })}/>{t("包含归档任务")}</label>{labels.length > 0 && <label>{t("本机标签")}<select aria-label={t("按本机标签筛选")} value={view.label} onChange={event => change({ ...view, label: event.target.value })}><option value="">{t("全部标签")}</option>{labels.map(label => <option key={label} value={label}>{label}</option>)}</select></label>}</div>
      <p className="wt-query-help">{t("搜索示例")}: <code>state:running,paused</code> <code>project:"C:\Work Demo"</code> <code>-title:test</code> <code>is:attention</code></p>
    </div></details>
    {count > 0 && <button onClick={() => change({ ...view, states: [], pinned: false, archived: false, label: "" })}><X size={13}/>{t("清除附加筛选")}</button>}
  </div>;
}
