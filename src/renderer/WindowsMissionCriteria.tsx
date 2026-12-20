import React, { useId } from "react";
import { CheckCheck, FileCheck2, Plus, Trash2 } from "lucide-react";
import type { DeliveryCheck } from "../shared/delivery";
import type { WindowsCriterion } from "../shared/windows-workbench";
import { t, useI18n } from "./i18n";

type CriterionKind = "manual" | DeliveryCheck["kind"];
export function missionCriterionKind(criterion: WindowsCriterion): CriterionKind { return criterion.kind === "manual" ? "manual" : criterion.deliveryCheck.kind; }
export const missionCriterionLabels: Record<CriterionKind, string> = { manual: "人工审阅", file: "文件存在与大小", contains: "文件包含内容", sha256: "文件指纹一致", json: "JSON 字段值" };

function changeKind(criterion: WindowsCriterion, kind: CriterionKind): WindowsCriterion {
  if (kind === "manual") return { id: criterion.id, kind, text: criterion.text, required: criterion.required };
  const base = { path: criterion.kind === "delivery" ? criterion.deliveryCheck.path : "", label: criterion.text.slice(0, 200) };
  const deliveryCheck: DeliveryCheck = kind === "file" ? { ...base, kind, minBytes: 1 }
    : kind === "contains" ? { ...base, kind, text: "" }
    : kind === "sha256" ? { ...base, kind, sha256: "" }
    : { ...base, kind, pointer: "", equals: "" };
  return { id: criterion.id, kind: "delivery", text: criterion.text, required: criterion.required, deliveryCheck };
}

export function WindowsMissionCriteria({ value, change, disabled = false, compact = false }: { value: WindowsCriterion[]; change: (value: WindowsCriterion[]) => void; disabled?: boolean; compact?: boolean }) {
  useI18n();
  const prefix = useId();
  const update = (id: string, next: WindowsCriterion) => change(value.map(item => item.id === id ? next : item));
  const add = (kind: "manual" | "file") => {
    const next: WindowsCriterion = { id: crypto.randomUUID(), kind: "manual", text: "", required: true };
    change([...value, kind === "file" ? changeKind(next, kind) : next]);
  };
  return <div className={`wmc-criteria ${compact ? "compact" : ""}`}>
    {!value.length && <p className="wmc-caption">{t("写下可以判断工作是否完成的标准；文件检查和人工审阅会分别保留证据。")}</p>}
    {value.map((criterion, index) => {
      const check = criterion.kind === "delivery" ? criterion.deliveryCheck : undefined;
      const patchCheck = (patch: Partial<DeliveryCheck>) => { if (criterion.kind === "delivery") update(criterion.id, { ...criterion, deliveryCheck: { ...criterion.deliveryCheck, ...patch } as DeliveryCheck }); };
      return <fieldset key={criterion.id} disabled={disabled} className="wmc-criterion" data-criterion-id={criterion.id}>
        <legend>{t("标准 {index}", { index: index + 1 })}</legend>
        <div className="wmc-criterion-main">
          <label className="wmc-grow" htmlFor={`${prefix}-${criterion.id}-text`}><span>{t("期望结果")}</span><input id={`${prefix}-${criterion.id}-text`} value={criterion.text} maxLength={2000} placeholder={t("例如：导出的报告包含已核对的结果")}
            onChange={event => update(criterion.id, { ...criterion, text: event.target.value, ...(criterion.kind === "delivery" ? { deliveryCheck: { ...criterion.deliveryCheck, label: event.target.value.slice(0, 200) } } : {}) })}/></label>
          <label><span>{t("核对方式")}</span><select value={missionCriterionKind(criterion)} onChange={event => update(criterion.id, changeKind(criterion, event.target.value as CriterionKind))}>{Object.entries(missionCriterionLabels).map(([kind, label]) => <option key={kind} value={kind}>{t(label)}</option>)}</select></label>
          <button type="button" className="wmc-icon-button wmc-danger-text" title={t("移除这项标准")} aria-label={t("移除标准 {index}", { index: index + 1 })} onClick={() => change(value.filter(item => item.id !== criterion.id))}><Trash2 size={15}/></button>
        </div>
        {check && <div className="wmc-criterion-details">
          <label className="wmc-grow"><span>{t("项目内的产物路径")}</span><input className="wmc-mono" value={check.path} maxLength={2000} placeholder="dist/report.json" onChange={event => patchCheck({ path: event.target.value })}/></label>
          {check.kind === "file" && <label><span>{t("最小字节数")}</span><input type="number" min={0} step={1} value={check.minBytes} onChange={event => patchCheck({ minBytes: Math.max(0, Number(event.target.value) || 0) })}/></label>}
          {check.kind === "contains" && <label className="wmc-grow"><span>{t("必须包含的文本")}</span><textarea rows={2} value={check.text} maxLength={4000} onChange={event => patchCheck({ text: event.target.value })}/></label>}
          {check.kind === "sha256" && <label className="wmc-grow"><span>SHA-256</span><input className="wmc-mono" value={check.sha256} maxLength={64} placeholder={t("64 位十六进制指纹")} onChange={event => patchCheck({ sha256: event.target.value })}/></label>}
          {check.kind === "json" && <>
            <label><span>JSON Pointer</span><input className="wmc-mono" value={check.pointer} maxLength={2000} placeholder="/status" onChange={event => patchCheck({ pointer: event.target.value })}/></label>
            <label><span>{t("值类型")}</span><select value={check.equals === null ? "null" : typeof check.equals} onChange={event => patchCheck({ equals: event.target.value === "number" ? 0 : event.target.value === "boolean" ? true : event.target.value === "null" ? null : "" })}><option value="string">{t("文本")}</option><option value="number">{t("数字")}</option><option value="boolean">{t("布尔值")}</option><option value="null">null</option></select></label>
            {check.equals !== null && <label className="wmc-grow"><span>{t("预期值")}</span>{typeof check.equals === "boolean" ? <select value={String(check.equals)} onChange={event => patchCheck({ equals: event.target.value === "true" })}><option value="true">true</option><option value="false">false</option></select> : <input type={typeof check.equals === "number" ? "number" : "text"} step="any" value={check.equals} maxLength={4000} onChange={event => patchCheck({ equals: typeof check.equals === "number" ? Number(event.target.value) || 0 : event.target.value })}/>}</label>}
          </>}
        </div>}
        <label className="wmc-check"><input type="checkbox" checked={criterion.required} onChange={event => update(criterion.id, { ...criterion, required: event.target.checked })}/>{t("接受成果前必须满足")}</label>
      </fieldset>;
    })}
    <div className="wmc-inline-actions"><button type="button" disabled={disabled || value.length >= 30} onClick={() => add("manual")}><Plus size={14}/><CheckCheck size={14}/>{t("添加审阅标准")}</button><button type="button" disabled={disabled || value.length >= 30} onClick={() => add("file")}><Plus size={14}/><FileCheck2 size={14}/>{t("添加文件检查")}</button><small>{value.length}/30</small></div>
  </div>;
}
