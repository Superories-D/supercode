import { t, useI18n } from "./i18n";
import React from "react";
import { CheckCheck, CirclePause, Play, RefreshCw, RotateCw, Terminal } from "lucide-react";
import type { Job } from "../shared/types";
export function RelayFlow({ job }: { job: Job }) {
  useI18n();

  const stage = job.stage ?? "";
  const current =
    job.state === "completed"
      ? 5
      : job.state === "waiting" || job.state === "rotating"
        ? 3
        : job.state === "pausing"
          ? 2
          : job.state === "preparing"
            ? job.turnId
              ? 4
              : 0
            : job.state === "running" || job.state === "watching"
              ? stage.includes("复查")
                ? 5
                : 1
              : -1;
  const labels = [
    t("准备会话"),
    t("执行任务"),
    t("确认停止"),
    t("轮换 / 等待"),
    t("接续原会话"),
    t("完成检查"),
  ];
  const icons = [Terminal, Play, CirclePause, RefreshCw, RotateCw, CheckCheck];
  return (
    <ol className="relay-flow" aria-label={t("任务接力流程")}>
      {labels.map((label, i) => (
        <li
          key={label}
          className={current === i ? "current" : job.state === "completed" ? "done" : ""}
          aria-current={current === i ? "step" : undefined}
        >
          <span className="relay-step-marker">{React.createElement(icons[i], { size: 16, "aria-hidden": true })}<small>{String(i + 1).padStart(2, "0")}</small></span>
          {label}
        </li>
      ))}
    </ol>
  );
}
