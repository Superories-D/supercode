import React from "react";
import type { ProviderModel } from "../shared/providers";
import { groupProviderModels } from "../shared/model-groups";
import { formatDate, t, useI18n } from "./i18n";

const effortLabels: Record<string, string> = {
  none: "无", minimal: "最低", low: "低", medium: "中", high: "高", xhigh: "超高", max: "极高", ultra: "最高",
};
export const modelEffortLabel = (effort: string) => t(effortLabels[effort] || effort);
const remaining = (model: ProviderModel) => model.remainingFraction == null
  ? t("未核实") : `${Math.round(model.remainingFraction * 100)}% ${t("剩余")}`;
const reset = (model: ProviderModel) => model.resetsAt
  ? `${t("重置")} ${formatDate(model.resetsAt)}` : t("重置时间未核实");
function ModelQuotaMeter({ model }: { model: ProviderModel }) {
  const value = model.remainingFraction == null ? undefined : Math.min(100, Math.max(0, model.remainingFraction * 100));
  return <div className="account-quota-track studio-model-meter" role="meter" aria-label={t("剩余")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={value == null ? t("未核实") : undefined} data-low={value != null && value < 15}>
    <i style={{ width: `${value ?? 0}%` }} />
  </div>;
}

export function GeminiModelAccess({ models }: { models: ProviderModel[] }) {
  useI18n();
  if (!models.length) return <p className="studio-model-empty">{t("模型权限尚未核实")}</p>;
  return <div className="gemini-model-groups studio-model-groups">
    {groupProviderModels(models, "gemini").map((group) => {
      const sameQuota = group.variants.every((variant) =>
        variant.remainingFraction === group.variants[0].remainingFraction && variant.resetsAt === group.variants[0].resetsAt);
      return <div className="account-quota gemini-model-group" key={group.id}>
        <div><span>{group.displayName || group.model}</span><strong>{sameQuota ? remaining(group.variants[0]) : t("按思考强度查看额度")}</strong></div>
        {!!group.supportedReasoningEfforts.length && <small className="gemini-model-efforts">
          {t("思考强度")}: {group.supportedReasoningEfforts.map((option) => modelEffortLabel(option.reasoningEffort)).join(" · ")}
        </small>}
        {sameQuota ? <><ModelQuotaMeter model={group.variants[0]} /><small>{reset(group.variants[0])}</small></> : <details className="gemini-model-quota-details">
          <summary>{t("各思考强度额度")}</summary>
          {group.variants.map((variant) => <div key={variant.id}>
            <span>{variant.supportedReasoningEfforts.map((option) => modelEffortLabel(option.reasoningEffort)).join(" · ") || t("模型默认")}</span>
            <strong>{remaining(variant)}</strong><ModelQuotaMeter model={variant} /><small>{reset(variant)}</small>
          </div>)}
        </details>}
      </div>;
    })}
  </div>;
}
