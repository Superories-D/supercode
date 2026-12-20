import React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { t, useI18n } from "./i18n";
import type { TaskSort } from "./windows-task-query";

export function WindowsTaskPager({ page, changePage, changeSize, sort, changeSort }: { page: { index: number; size: number; pages: number; total: number; from: number; to: number }; changePage: (page: number) => void; changeSize: (size: number) => void; sort: TaskSort; changeSort: (sort: TaskSort) => void }) {
  useI18n();
  return <nav className="wt-task-pager" data-testid="windows-task-pager" aria-label={t("任务分页")}>
    <span role="status">{t("第 {from}–{to} 项，共 {total} 项", { from: page.from, to: page.to, total: page.total })}</span>
    <label>{t("排序")}<select aria-label={t("任务排序")} value={sort} onChange={event => changeSort(event.target.value as TaskSort)}><option value="queue">{t("调度优先顺序")}</option><option value="updated">{t("最近更新")}</option><option value="created">{t("最近创建")}</option><option value="title">{t("标题名称")}</option></select></label>
    <label>{t("每页")}<select aria-label={t("每页任务数量")} value={page.size} onChange={event => changeSize(Number(event.target.value))}>{[25, 50, 100].map(size => <option key={size} value={size}>{size}</option>)}</select></label>
    <div><button disabled={page.index === 0} aria-label={t("上一页任务")} onClick={() => changePage(page.index - 1)}><ChevronLeft size={16}/></button><span>{page.index + 1}/{page.pages}</span><button disabled={page.index >= page.pages - 1} aria-label={t("下一页任务")} onClick={() => changePage(page.index + 1)}><ChevronRight size={16}/></button></div>
  </nav>;
}
