import { errorText, t, useI18n } from "./i18n";
import React, { useEffect, useRef, useState } from "react";
import { usePresence } from "./MotionRegion";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { useComposerPopover } from "./useComposerPopover";
import type { Provider } from "../shared/providers";
import { findModelGroup, groupProviderModels, resolveModelVariant, type ModelGroup } from "../shared/model-groups";
import "./model-picker.css";

export type ModelOption = {
  provider?: Provider;
  id: string;
  model: string;
  displayName: string;
  description: string;
  hidden?: boolean;
  isDefault?: boolean;
  defaultReasoningEffort: string;
  supportedReasoningEfforts: { reasoningEffort: string; description: string }[];
  remainingFraction?: number;
  resetsAt?: number | null;
  availability?: "available" | "limited" | "unknown";
};
export function modelCatalogRequest(provider: Provider, accountId?: string) {
  return provider === "gemini"
    ? { command: "provider.models", args: { provider: "gemini" } }
    : accountId
      ? { command: "account.models", args: accountId }
      : undefined;
}
export function canSubmitAntigravityJob(provider: Provider, model: string, models: { model: string; id: string }[]) {
  return provider !== "gemini" || (!!model.trim() && models.some((candidate) => candidate.model === model || candidate.id === model));
}
export function reasoningEffortMode(provider: Provider, options: { reasoningEffort: string }[]) {
  if (provider === "codex") return options.length ? "codex" : "none";
  return options.length > 1 ? "choose" : options.length === 1 ? "readonly" : "none";
}
export function reasoningEffortSelection(
  option: Pick<ModelOption, "supportedReasoningEfforts" | "defaultReasoningEffort">,
  currentEffort: string,
) {
  return option.supportedReasoningEfforts.some((supported) => supported.reasoningEffort === currentEffort)
    ? currentEffort
    : option.defaultReasoningEffort;
}
const labels: Record<string, string> = {
  none: "无",
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "极高",
  ultra: "最高",
};
const label = (value: string) => t(labels[value] ?? value);

export function ModelPicker({
  model,
  effort,
  accountId,
  provider = "codex",
  onProviderChange,
  onSwitchProvider,
  providerAccountIds,
  existingConversation = false,
  open,
  setOpen,
  onChange,
}: {
  model: string;
  effort: string;
  accountId?: string;
  provider?: Provider;
  onProviderChange?: (provider: Provider) => void;
  onSwitchProvider?: (provider: Provider, model: string, effort: string) => Promise<void> | void;
  providerAccountIds?: Partial<Record<Provider, string>>;
  existingConversation?: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  onChange: (model: string, effort: string) => void;
}) {
  useI18n();
  const present = usePresence(open);

  const root = useRef<HTMLDivElement>(null);
  const popoverStyle = useComposerPopover(root, open, 344);
  const modelButton = useRef<HTMLButtonElement>(null);
  const modelList = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const previousList = useRef(false);
  const previousOpen = useRef(false);
  const [stagedProvider, setStagedProvider] = useState<Provider>(provider);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState("");
  const [models, setModels] = useState<ModelOption[]>([]);
  const [loadedFor, setLoadedFor] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingFor, setLoadingFor] = useState("");
  const [error, setError] = useState("");
  const [errorFor, setErrorFor] = useState("");
  const [retry, setRetry] = useState(0);
  const [list, setList] = useState(false);
  const [query, setQuery] = useState("");
  const pickerProvider = existingConversation ? stagedProvider : provider;
  const isStagedSwitch = pickerProvider !== provider;
  const pickerAccountId =
    pickerProvider === provider
      ? (accountId ?? providerAccountIds?.[pickerProvider])
      : providerAccountIds?.[pickerProvider];
  const catalogKey = `${pickerProvider}:${pickerAccountId || ""}`;
  const availableModels = loadedFor === catalogKey ? models : [];
  const visibleLoading = loadingFor === catalogKey && loading;
  const visibleError = errorFor === catalogKey ? error : "";
  const groups = groupProviderModels(availableModels, pickerProvider);
  const activeModel = isStagedSwitch ? "" : model;
  const activeEffort = isStagedSwitch ? "" : effort;
  const defaultModel = pickerProvider === "codex" ? groups.find((m) => m.isDefault) : undefined;
  const current = findModelGroup(groups, activeModel) ?? (!activeModel && !isStagedSwitch ? defaultModel : undefined);
  const selectedVariant = current?.variants.find((m) => m.model === activeModel || m.id === activeModel);
  const options = current?.supportedReasoningEfforts ?? [];
  const effortMode = reasoningEffortMode(pickerProvider, options);
  const value = pickerProvider === "gemini" && selectedVariant
    ? reasoningEffortSelection(selectedVariant, activeEffort)
    : activeEffort || current?.defaultReasoningEffort || "";
  const index = options.findIndex((o) => o.reasoningEffort === value);
  const name = current?.displayName || activeModel || t(
    isStagedSwitch
      ? (pickerProvider === "gemini" ? "选择 Gemini 模型" : "选择 Codex 模型")
      : (pickerProvider === "gemini" ? "选择 Gemini 模型" : "默认模型"),
  );
  const strength = value ? label(value) : t("默认强度");
  const triggerDisplayRef = useRef({
    provider,
    model,
    name: "",
    strength: "",
    showStrength: false,
  });
  if (!isStagedSwitch && loadedFor === catalogKey) {
    triggerDisplayRef.current = {
      provider,
      model,
      name,
      strength,
      showStrength: provider === "codex" || options.some((option) => option.reasoningEffort === value),
    };
  }
  const canReuseTriggerDisplay =
    triggerDisplayRef.current.provider === provider &&
    triggerDisplayRef.current.model === model &&
    !!triggerDisplayRef.current.name;
  const useCachedTrigger = (isStagedSwitch || loadedFor !== catalogKey) && canReuseTriggerDisplay;
  const triggerName = useCachedTrigger
    ? triggerDisplayRef.current.name
    : !isStagedSwitch
      ? name
      : (model || t(provider === "gemini" ? "选择 Gemini 模型" : "默认模型"));
  const triggerStrength = useCachedTrigger
    ? triggerDisplayRef.current.strength
    : !isStagedSwitch
      ? strength
      : (effort ? label(effort) : t("默认强度"));
  const triggerShowStrength = useCachedTrigger
    ? triggerDisplayRef.current.showStrength
    : !isStagedSwitch
      ? (provider === "codex" || options.some((option) => option.reasoningEffort === value))
      : (provider === "codex" || !!effort);
  const terms = query
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const matches = (m: ModelGroup, extra = "") => {
    const text = `${m.displayName} ${m.model} ${m.id} ${m.variants.map((variant) => `${variant.displayName} ${variant.model} ${variant.id}`).join(" ")} ${extra}`
      .normalize("NFKC")
      .toLowerCase();
    return terms.every((term) => text.includes(term));
  };
  const filtered = groups.filter(
    (m) => (m.variants.some((variant) => !variant.hidden) || m === current) && matches(m),
  );
  const showDefault = defaultModel && matches(defaultModel, t("默认"));

  const choose = async (option: ModelGroup, useDefault = false) => {
    if (switching) return;
    const nextEffort = reasoningEffortSelection(option, isStagedSwitch ? "" : value);
    let nextModel: string;
    let resolvedEffort: string;
    if (pickerProvider === "gemini") {
      const selection = resolveModelVariant(option, nextEffort);
      nextModel = selection.model;
      resolvedEffort = selection.effort;
    } else {
      nextModel = useDefault && !(isStagedSwitch && existingConversation) ? "" : option.model;
      resolvedEffort = nextEffort;
    }
    if (isStagedSwitch && existingConversation) {
      if (onSwitchProvider) {
        setSwitching(true);
        setSwitchError("");
        try {
          await onSwitchProvider(pickerProvider, nextModel, resolvedEffort);
          setList(false);
        } catch (e) {
          setSwitchError(errorText(e));
        } finally {
          setSwitching(false);
        }
        return;
      }
      onProviderChange?.(pickerProvider);
    }
    onChange(nextModel, resolvedEffort);
    setList(false);
  };
  const chooseEffort = (nextEffort: string) => {
    if (switching || !current || !options.some((option) => option.reasoningEffort === nextEffort)) return;
    if (pickerProvider === "gemini") {
      const selection = resolveModelVariant(current, nextEffort);
      onChange(selection.model, selection.effort);
    } else {
      onChange(model, nextEffort);
    }
  };
  const quotaPct = (group: ModelGroup): number | null => {
    const fractions = group.variants
      .map((variant) => variant.remainingFraction)
      .filter((fraction): fraction is number => typeof fraction === "number" && Number.isFinite(fraction))
      .map((fraction) => Math.round(Math.max(0, Math.min(1, fraction)) * 100));
    if (!fractions.length) return null;
    return Math.min(...fractions);
  };

  const selectedQuotaPct =
    selectedVariant && typeof selectedVariant.remainingFraction === "number" && Number.isFinite(selectedVariant.remainingFraction)
      ? Math.round(Math.max(0, Math.min(1, selectedVariant.remainingFraction)) * 100)
      : null;

  const modelFamily = (group: ModelGroup): string => {
    const text = `${group.displayName || ""} ${group.model}`.toLowerCase();
    if (text.includes("claude")) return "Claude";
    if (text.includes("gemini")) return "Gemini";
    if (text.includes("codex")) return "Codex";
    if (text.includes("gpt") || /\bo[134]\b/.test(text)) return "GPT";
    return "";
  };
  const distinctFamilies = new Set(filtered.map(modelFamily).filter(Boolean)).size;

  // A family's effort variants may have different quotas. Only show their range
  // here; the effort view below reports the exact selected variant.
  const quota = (group: ModelGroup) => {
    const fractions = group.variants
      .map((variant) => variant.remainingFraction)
      .filter((fraction): fraction is number => typeof fraction === "number" && Number.isFinite(fraction))
      .map((fraction) => Math.round(Math.max(0, Math.min(1, fraction)) * 100));
    if (!fractions.length) return t("额度未核实");
    const min = Math.min(...fractions);
    const max = Math.max(...fractions);
    return `${min === max ? `${min}%` : `${min}–${max}%`} ${t("剩余")}${fractions.length < group.variants.length ? ` · ${t("额度未核实")}` : ""}`;
  };

  useEffect(() => {
    if (!open) {
      previousList.current = false;
      return;
    }
    const popup = root.current?.querySelector<HTMLElement>(
      ".agent-model-popover",
    );
    if (list) {
      const selected = modelList.current?.querySelector<HTMLButtonElement>(
        '[aria-pressed="true"]',
      );
      if (!previousList.current || !popup?.contains(document.activeElement)) {
        (
          searchInput.current ??
          selected ??
          modelList.current?.querySelector<HTMLButtonElement>("button")
        )?.focus();
      }
    } else if (previousList.current) {
      modelButton.current?.focus();
    } else if (!popup?.contains(document.activeElement)) {
      (
        popup?.querySelector<HTMLElement>("input:not(:disabled)") ??
        popup?.querySelector<HTMLElement>("button:not(:disabled)") ??
        popup
      )?.focus();
    }
    previousList.current = list;
  }, [open, list, loading, models, error]);

  useEffect(() => {
    setQuery("");
  }, [list, pickerAccountId, pickerProvider]);

  useEffect(() => {
    setStagedProvider(provider);
    setSwitchError("");
  }, [provider]);

  useEffect(() => {
    const opening = open && !previousOpen.current;
    previousOpen.current = open;
    // A catalog read may fail while startup is installing the CLI. Reopening
    // retries once; errors while open still require an explicit retry.
    if (opening && visibleError) setRetry((n) => n + 1);
  }, [open, visibleError]);

  useEffect(() => {
    let alive = true;
    setModels([]);
    setLoadedFor("");
    setError("");
    setErrorFor("");
    const request = modelCatalogRequest(pickerProvider, pickerAccountId);
    if (!request) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadingFor(catalogKey);
    void window.relay
      .command(request.command, request.args)
      .then((result) => {
        if (alive) {
          setModels((result as ModelOption[]).filter((m) => !m.provider || m.provider === pickerProvider));
          setLoadedFor(catalogKey);
        }
      })
      .catch((e) => {
        if (alive) {
          setError(String(e).replace(/^Error: /, ""));
          setErrorFor(catalogKey);
        }
      })
      .finally(() => {
        if (alive) {
          setLoading(false);
          setLoadingFor(catalogKey);
        }
      });
    return () => {
      alive = false;
    };
  }, [pickerAccountId, retry, pickerProvider]);

  const exitList = () => {
    setList(false);
    if (existingConversation && stagedProvider !== provider) {
      setStagedProvider(provider);
      setSwitchError("");
    }
  };

  useEffect(() => {
    if (!open) {
      setList(false);
      setStagedProvider(provider);
      setSwitchError("");
      return;
    }
    const outside = (e: PointerEvent) => {
      if (!switching && !root.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) {
        if (switching) return;
        if (list) {
          exitList();
          return;
        }
        setOpen(false);
        root.current
          ?.querySelector<HTMLButtonElement>(".agent-model-trigger")
          ?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, list, setOpen, switching, existingConversation, stagedProvider, provider]);

  return (
    <div className="agent-model-picker" ref={root}>
      <button
        className="agent-model-trigger"
        aria-label={provider === "gemini" ? `${t("选择 Gemini 模型")} · ${t("思考强度")}` : t("选择模型和思考强度")}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => { if (!switching) setOpen(!open); }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="agent-model-current">{triggerName}</span>
        {triggerShowStrength && <span className="agent-model-strength">{triggerStrength}</span>}
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {present && (
        <div
          className="agent-model-popover unified-model-popover"
          data-view={list ? "models" : "effort"}
          style={popoverStyle}
          data-open={open}
          inert={!open}
          aria-hidden={!open}
          role="dialog"
          tabIndex={-1}
          aria-label={t("模型和思考强度")}
        >
          <div className="model-provider-tabs" role="group" aria-label={t("模型供应商")}>
            {(["codex", "gemini"] as const).map((target) => {
              const canSwitch = existingConversation ? !!(onSwitchProvider || onProviderChange) : !!onProviderChange;
              return (
                <button
                  key={target}
                  type="button"
                  aria-pressed={pickerProvider === target}
                  aria-label={target === "codex" ? "Codex" : "Antigravity (Gemini)"}
                  disabled={switching || (pickerProvider !== target && !canSwitch)}
                  title={providerAccountIds && !(target === provider ? accountId : providerAccountIds[target]) ? t("请先在账户中添加并启用登录。") : undefined}
                  onClick={() => {
                    if (switching) return;
                    setSwitchError("");
                    if (target !== pickerProvider) {
                      if (existingConversation) setStagedProvider(target);
                      else onProviderChange?.(target);
                    }
                    setList(true);
                  }}
                >
                  {target === "codex" ? "Codex" : "Gemini"}
                </button>
              );
            })}
          </div>
          {list ? (
            <div className="agent-model-list-heading">
              <span>{t("选择模型")}</span>
              <button
                aria-label={t("返回思考强度")}
                disabled={switching}
                onClick={exitList}
              >
                <ChevronLeft size={16} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <div className="model-selection-row">
              <span className="model-section-title">{t("选择模型")}</span>
              <button
                className="agent-model-name"
                ref={modelButton}
                aria-expanded={list}
                disabled={switching || visibleLoading || !availableModels.length}
                onClick={() => setList(true)}
              >
                <span>{name}</span>
                <ChevronRight size={13} aria-hidden="true" />
              </button>
            </div>
          )}
          {visibleLoading ? (
            <p className="agent-model-note" role="status">
              {t("正在读取 CLI 模型…")}
            </p>
          ) : visibleError ? (
            <div className="agent-model-note" role="alert">
              {visibleError}
              <button onClick={() => setRetry((n) => n + 1)}>
                {t("重新读取")}
              </button>
            </div>
          ) : pickerProvider === "codex" && !pickerAccountId ? (
            <p className="agent-model-note">
              {t("请先在账户中添加并启用登录。")}
            </p>
          ) : pickerProvider === "gemini" && !availableModels.length ? (
            <div className="agent-model-note model-catalog-empty" role="status">
              <p>{t("Antigravity 尚未返回可用模型。请先在本机 agy 登录，再到「账户与接力」连接 Antigravity CLI。")}</p>
              <button type="button" onClick={() => setRetry((n) => n + 1)}>{t("重新读取")}</button>
            </div>
          ) : (
            <>
              {list ? (
                <>
                  <div className="agent-model-search">
                    <Search size={14} aria-hidden="true" />
                    <input
                      ref={searchInput}
                      type="search"
                      aria-label={t("搜索模型")}
                      placeholder={t("名称或模型 ID")}
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.nativeEvent.isComposing) return;
                        const buttons =
                          modelList.current?.querySelectorAll<HTMLButtonElement>(
                            "button",
                          );
                        if (
                          event.key === "ArrowDown" ||
                          event.key === "ArrowUp"
                        ) {
                          event.preventDefault();
                          const selected =
                            !terms.length &&
                            modelList.current?.querySelector<HTMLButtonElement>(
                              '[aria-pressed="true"]',
                            );
                          (event.key === "ArrowUp"
                            ? buttons?.[buttons.length - 1]
                            : selected || buttons?.[0]
                          )?.focus();
                        } else if (event.key === "Enter") {
                          event.preventDefault();
                          if (terms.length && buttons?.length === 1)
                            buttons[0].click();
                        }
                      }}
                    />
                    {query && (
                      <button
                        aria-label={t("清除模型搜索")}
                        onClick={() => {
                          setQuery("");
                          searchInput.current?.focus();
                        }}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <div
                    className="agent-model-list"
                    ref={modelList}
                    role="group"
                    aria-label={t("可用模型")}
                    onKeyDown={(event) => {
                      if (
                        !["ArrowDown", "ArrowUp", "Home", "End"].includes(
                          event.key,
                        )
                      )
                        return;
                      event.preventDefault();
                      const buttons = Array.from(
                        event.currentTarget.querySelectorAll<HTMLButtonElement>(
                          "button",
                        ),
                      );
                      const at = buttons.indexOf(
                        document.activeElement as HTMLButtonElement,
                      );
                      const next =
                        event.key === "Home"
                          ? 0
                          : event.key === "End"
                            ? buttons.length - 1
                            : (at +
                                (event.key === "ArrowDown" ? 1 : -1) +
                                buttons.length) %
                              buttons.length;
                      buttons[next]?.focus();
                    }}
                  >
                    {showDefault && (
                      <button
                        className="agent-model-default"
                        aria-pressed={!isStagedSwitch && !model}
                        disabled={switching}
                        onClick={() => void choose(defaultModel, true)}
                      >
                        <span>
                          {t("默认")}
                          <small>
                            {defaultModel.displayName || defaultModel.model}
                          </small>
                        </span>
                        {!isStagedSwitch && !model && <Check size={17} aria-hidden="true" />}
                      </button>
                    )}
                    {filtered.map((m, idx) => {
                      const family = modelFamily(m);
                      const prevFamily = idx > 0 ? modelFamily(filtered[idx - 1]) : "";
                      const showFamilyHeading = distinctFamilies > 1 && family && family !== prevFamily;
                      const pct = pickerProvider === "gemini" ? quotaPct(m) : null;
                      return (
                        <React.Fragment key={m.id}>
                          {showFamilyHeading && (
                            <div className="agent-model-family-heading" aria-hidden="true">
                              {family}
                            </div>
                          )}
                          <button
                            className={activeModel && m === current ? "selected" : ""}
                            aria-pressed={!!activeModel && m === current}
                            disabled={switching}
                            title={m.description || undefined}
                            onClick={() => void choose(m)}
                          >
                            <span>
                              <strong>{m.displayName || m.model}</strong>
                              {pickerProvider === "gemini" && (
                                <small className="model-quota-note">
                                  <span>{quota(m)}</span>
                                  {pct != null && (
                                    <span
                                      className="model-quota-track"
                                      aria-hidden="true"
                                      data-level={pct <= 20 ? "low" : pct <= 50 ? "mid" : "high"}
                                    >
                                      <i style={{ width: `${pct}%` }} />
                                    </span>
                                  )}
                                </small>
                              )}
                            </span>
                            {!!activeModel && m === current && (
                              <Check size={16} aria-hidden="true" />
                            )}
                          </button>
                        </React.Fragment>
                      );
                    })}
                    {!filtered.length && !showDefault && (
                      <p className="agent-model-note" role="status">
                        {t(
                          availableModels.length
                            ? "没有匹配的模型"
                            : "CLI 未返回可用模型。",
                        )}
                      </p>
                    )}
                  </div>
                </>
              ) : (
                <>
                  {effortMode !== "none" ? (
                    <div className="model-effort-section">
                      <div className="model-effort-heading">
                        <span className="model-section-title">{t("思考强度")}</span>
                        <button
                          type="button"
                          aria-label={t("重置思考强度")}
                          title={t("恢复此模型的默认思考强度")}
                          disabled={value === current?.defaultReasoningEffort}
                          onClick={() => current && chooseEffort(current.defaultReasoningEffort)}
                        >
                          <RotateCcw size={13} aria-hidden="true" />
                        </button>
                      </div>
                      <div
                        className="model-effort-options"
                        role="group"
                        aria-label={t("思考强度")}
                        onKeyDown={(event) => {
                          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                          event.preventDefault();
                          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
                          const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
                          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
                            : (at + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
                          buttons[next]?.focus();
                          buttons[next]?.click();
                        }}
                      >
                        {options.map((option) => (
                          <button
                            key={option.reasoningEffort}
                            type="button"
                            data-effort={option.reasoningEffort}
                            aria-pressed={value === option.reasoningEffort}
                            title={option.description || label(option.reasoningEffort)}
                            onClick={() => chooseEffort(option.reasoningEffort)}
                          >
                            {label(option.reasoningEffort)}
                          </button>
                        ))}
                      </div>
                      {index < 0 && (
                        <p className="agent-model-note">
                          {t("此模型不支持已保存的强度，请选择新档位。")}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="agent-model-note">
                      {current
                        ? t("此模型未提供可调思考强度。")
                        : t("选择模型以查看可用思考强度。")}
                    </p>
                  )}
                  {pickerProvider === "gemini" && selectedVariant && (
                    <p className="agent-model-note model-selected-quota">
                      <span className="model-selected-quota-row">
                        <span>
                          {selectedVariant.remainingFraction == null ? t("额度未核实") : `${t("此模型剩余额度")} ${Math.round(selectedVariant.remainingFraction * 100)}%`}
                        </span>
                        {selectedVariant.resetsAt && (
                          <span className="model-quota-reset">{new Date(selectedVariant.resetsAt).toLocaleString()}</span>
                        )}
                      </span>
                      {selectedQuotaPct != null && (
                        <span
                          className="model-quota-track model-quota-track-lg"
                          aria-hidden="true"
                          data-level={selectedQuotaPct <= 20 ? "low" : selectedQuotaPct <= 50 ? "mid" : "high"}
                        >
                          <i style={{ width: `${selectedQuotaPct}%` }} />
                        </span>
                      )}
                    </p>
                  )}
                </>
              )}
            </>
          )}
          {switching && (
            <p className="agent-model-note" role="status">
              {t("正在切换平台…")}
            </p>
          )}
          {switchError && (
            <p className="agent-model-note model-switch-error" role="alert">
              {switchError}
            </p>
          )}
          {existingConversation && (onSwitchProvider || onProviderChange) && (
            <p className="agent-model-note model-provider-hint">{t("切换平台会保留当前对话与上下文")}</p>
          )}
        </div>
      )}
    </div>
  );
}
