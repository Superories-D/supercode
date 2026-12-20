import React, { useEffect, useState } from "react";
import { ArrowDown, ArrowUp, ChevronRight, GitBranch, Plus, ShieldCheck, Trash2 } from "lucide-react";
import type { WindowsPlanStep } from "../shared/windows-workbench";
import { WindowsMissionCriteria } from "./WindowsMissionCriteria";
import { canMissionStepDependOn, moveMissionStep, removeMissionStep } from "./windows-mission-model";
import { errorText, t, useI18n } from "./i18n";

export function WindowsMissionPlan({ steps, change, disabled = false }: { steps: WindowsPlanStep[]; change: (steps: WindowsPlanStep[]) => void; disabled?: boolean }) {
  useI18n();
  const [selected, setSelected] = useState(steps[0]?.id ?? ""), [error, setError] = useState("");
  const active = steps.find(step => step.id === selected) ?? steps[0];
  useEffect(() => { if (!steps.some(step => step.id === selected)) setSelected(steps[0]?.id ?? ""); }, [steps, selected]);
  const update = (patch: Partial<WindowsPlanStep>) => { if (active) change(steps.map(step => step.id === active.id ? { ...step, ...patch } : step)); };
  const add = () => {
    const next: WindowsPlanStep = { id: crypto.randomUUID(), title: "", prompt: "", dependsOn: steps.length ? [steps.at(-1)!.id] : [], criteria: [], gate: "automatic", access: "workspaceWrite" };
    change([...steps, next]); setSelected(next.id); setError("");
  };
  return <section className="wmc-plan" data-testid="mission-plan-editor" aria-label={t("执行计划编辑器")}>
    <header className="wmc-section-heading"><div><h2>{t("把目标拆成可交接的阶段")}</h2><p>{t("阶段按依赖关系推进；每一步都有自己的指令、权限和完成证据。")}</p></div><button type="button" disabled={disabled || steps.length >= 12} onClick={add}><Plus size={15}/>{t("添加阶段")}<span>{steps.length}/12</span></button></header>
    <div className="wmc-plan-layout">
      <nav className="wmc-step-list" aria-label={t("计划阶段")}>{steps.map((step, index) => <button type="button" key={step.id} aria-current={active?.id === step.id ? "step" : undefined} onClick={() => { setSelected(step.id); setError(""); }}>
        <span className="wmc-step-number">{index + 1}</span><span><strong>{step.title || t("未命名阶段")}</strong><small>{step.dependsOn.length ? t("等待 {count} 个前置阶段", { count: step.dependsOn.length }) : t("可以独立开始")}{step.gate === "approval-before-start" && ` · ${t("需要确认")}`}</small></span><ChevronRight size={14}/>
      </button>)}</nav>
      {active && <div className="wmc-step-editor" key={active.id}>
        <fieldset disabled={disabled}>
          <div className="wmc-section-heading"><span className="wmc-eyebrow">{t("阶段 {index}", { index: steps.findIndex(step => step.id === active.id) + 1 })}</span><div className="wmc-inline-actions">
            <button type="button" className="wmc-icon-button" aria-label={t("上移这个阶段")} disabled={disabled || steps[0]?.id === active.id} onClick={() => change(moveMissionStep(steps, active.id, -1))}><ArrowUp size={15}/></button>
            <button type="button" className="wmc-icon-button" aria-label={t("下移这个阶段")} disabled={disabled || steps.at(-1)?.id === active.id} onClick={() => change(moveMissionStep(steps, active.id, 1))}><ArrowDown size={15}/></button>
            <button type="button" className="wmc-icon-button wmc-danger-text" aria-label={t("移除这个阶段")} disabled={disabled || steps.length <= 1} onClick={() => { try { change(removeMissionStep(steps, active.id)); setError(""); } catch (cause) { setError(errorText(cause)); } }}><Trash2 size={15}/></button>
          </div></div>
          {error && <p role="alert" className="wmc-alert">{error}</p>}
          <label><span>{t("阶段名称")}</span><input value={active.title} maxLength={120} placeholder={t("例如：实现功能并补充验证")} onChange={event => update({ title: event.target.value })}/></label>
          <label><span>{t("这一阶段要完成什么")}</span><textarea rows={7} value={active.prompt} maxLength={48000} placeholder={t("说明输入、要做的工作，以及需要留下的成果。")}
            onChange={event => update({ prompt: event.target.value })}/></label>
          <div className="wmc-field-grid"><label><span>{t("工作区权限")}</span><select value={active.access} onChange={event => update({ access: event.target.value as WindowsPlanStep["access"] })}><option value="readOnly">{t("只读检查")}</option><option value="workspaceWrite">{t("允许修改工作区")}</option></select></label><label><span>{t("开始前的确认")}</span><select value={active.gate} onChange={event => update({ gate: event.target.value as WindowsPlanStep["gate"] })}><option value="automatic">{t("依赖满足后自动开始")}</option><option value="approval-before-start">{t("由我确认后开始")}</option></select></label></div>
          {steps.length > 1 && <fieldset className="wmc-dependencies"><legend><GitBranch size={15}/>{t("依赖哪些阶段")}</legend><div>{steps.filter(step => step.id !== active.id).map((step) => <label className="wmc-check" key={step.id}><input type="checkbox" checked={active.dependsOn.includes(step.id)} disabled={!active.dependsOn.includes(step.id) && !canMissionStepDependOn(steps, active.id, step.id)} onChange={event => update({ dependsOn: event.target.checked ? [...active.dependsOn, step.id] : active.dependsOn.filter(id => id !== step.id) })}/><span>{steps.indexOf(step) + 1}. {step.title || t("未命名阶段")}</span></label>)}</div><p className="wmc-caption">{t("会形成循环的依赖不可选择；移除阶段前需要先解除引用。")}</p></fieldset>}
          <details className="wmc-advanced"><summary>{t("此阶段的模型选项")}</summary><div className="wmc-field-grid"><label><span>{t("模型覆盖")}</span><input value={active.model ?? ""} maxLength={200} placeholder={t("跟随项目默认值")} onChange={event => update({ model: event.target.value || undefined })}/></label><label><span>{t("推理强度覆盖")}</span><select value={active.effort ?? ""} onChange={event => update({ effort: event.target.value || undefined })}><option value="">{t("跟随项目默认值")}</option>{["low", "medium", "high", "xhigh"].map(value => <option value={value} key={value}>{value}</option>)}</select></label></div></details>
          <div className="wmc-subsection"><h3><ShieldCheck size={16}/>{t("阶段交接标准")}</h3><p className="wmc-caption">{t("文件检查绑定到这一阶段的运行；人工标准会在审阅时逐项核对。")}</p><WindowsMissionCriteria compact value={active.criteria} disabled={disabled} change={criteria => update({ criteria })}/></div>
        </fieldset>
      </div>}
    </div>
  </section>;
}
