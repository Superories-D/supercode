import React, { useEffect, useState } from "react";
import { ListOrdered, SlidersHorizontal } from "lucide-react";
import type { Account, Snapshot } from "../shared/types";
import { quotaWindows } from "../shared/quota-windows";
import { eligible } from "../core/quota";
import { t, useI18n, formatDate } from "./i18n";
import { Dialog } from "./Dialog";
import { ModalPresence } from "./MotionRegion";
import {providerOf} from "../shared/providers";
type Call = (name: string, args?: unknown) => Promise<any>;
export function AccountSelection({
  snapshot,
  call,
}: {
  snapshot: Snapshot;
  call: Call;
}) {
  useI18n();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [warmupEnabled, setWarmupEnabled] = useState(
    snapshot.settings.resetWarmupEnabled !== false,
  );
  useEffect(
    () => setWarmupEnabled(snapshot.settings.resetWarmupEnabled !== false),
    [snapshot.settings.resetWarmupEnabled],
  );
  return (
    <div className="account-selection studio-account-selection" aria-busy={busy}>
      <div className="account-policy-heading">
        <span><ListOrdered size={17} />{t("账户选择方式")}</span>
        <strong>{t("固定优先级（按账户顺序）")}</strong>
      </div>
      <p>
        {t(
          "跨平台统一按已配置的账户列表顺序从前到后固定优先选择：优先使用排在前面、支持所选模型且对应模型或平台额度可用的账户；可通过账户列表中的移动按钮调整优先级顺序。",
        )}
      </p>
      <label className="warmup-setting">
        <input
          type="checkbox"
          className="studio-switch-input"
          role="switch"
          checked={warmupEnabled}
          disabled={busy}
          onChange={async (e) => {
            const enabled = e.target.checked;
            setWarmupEnabled(enabled);
            setBusy(true);
            setError("");
            try {
              await call("accounts.policy", { resetWarmupEnabled: enabled });
            } catch (e) {
              setWarmupEnabled(snapshot.settings.resetWarmupEnabled !== false);
              setError(String(e));
            } finally {
              setBusy(false);
            }
          }}
        />
        <span>{t("额度重置后自动开始计时")}</span>
      </label>
      <p>
        {t(
          "服务器确认 5 小时额度重置后，在独立后台会话发送一次 hi。优先让路给任务；发送结果不确定时不会重试。会消耗少量额度。",
        )}
      </p>
      {error && (
        <p className="panel-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
export function AccountValueControl({
  account,
  call,
}: {
  account: Account;
  call: Call;
}) {
  useI18n();
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [expiry, setExpiry] = useState(""),
    [mode, setMode] = useState<Account["limitMode"]>("auto");
  const google=providerOf(account)==="gemini";
  const now = Date.now();
  const unavailable = !eligible(account, "codex", now);
  const warmup = google || quotaWindows(account, account.quotas.codex)[0].absent ? undefined : account.warmups?.codex;
  const clockKnown = !!(
    warmup?.nextResetAt &&
    warmup.nextResetAt > now &&
    account.resetWindows?.codex?.resetAt === warmup.nextResetAt
  );
  const warmupLabel =
    warmup &&
    {
      queued: t("等待空闲时开始计时"),
      running: t("正在后台开始计时…"),
      confirmed: clockKnown
        ? t("已确认下一次重置时间")
        : t("等待重新核实计时状态"),
      sent: t("已发送 hi，等待计时确认"),
      failed: t("后台开窗未完成，不自动重试"),
      uncertain: t("后台开窗结果待核实，不重复发送"),
      covered: clockKnown ? t("已有活动启动计时") : t("由当前任务接手开窗"),
      yielded: t("已让路给任务，不重复发送"),
    }[warmup.status];
  return (
    <>
      <div className="account-value-row studio-account-value">
        <div>
          <span>
            {t("按任务模型的权限与额度选择账户")}
            {!google && unavailable && (
              <>
                {" · "}
                <strong>{t("暂不可选")}</strong>
              </>
            )}
          </span>
          <small>
            {account.expiresAt
              ? t("套餐到期：{date}", { date: formatDate(account.expiresAt) })
              : t("套餐到期时间未设置")}
          </small>
          {warmup && (
            <small
              className={`warmup-status ${warmup.status}`}
              title={warmup.error}
            >
              {warmupLabel}
              {warmup.nextResetAt ? ` · ${formatDate(warmup.nextResetAt)}` : ""}
            </small>
          )}
        </div>
        <button
          title={t("账户使用策略")}
          aria-label={t("账户使用策略")}
          onClick={() => {
            const date = account.expiresAt ? new Date(account.expiresAt) : null;
            setExpiry(
              date
                ? new Date(date.getTime() - date.getTimezoneOffset() * 60000)
                    .toISOString()
                    .slice(0, 16)
                : "",
            );
            setMode(account.limitMode || "auto");
            setError("");
            setOpen(true);
          }}
        >
          <SlidersHorizontal size={15} />
        </button>
      </div>
      <ModalPresence>
        {open && (
          <Dialog
            title={t("账户使用策略")}
            busy={busy}
            onClose={() => setOpen(false)}
          >
            <div className="studio-dialog studio-account-policy">
            <h2>{t("账户使用策略")}</h2>
            <p>{account.label}</p>
            <label>
              {t("套餐到期时间（手动）")}
              <input
                type="datetime-local"
                aria-label={t("套餐到期时间（手动）")}
                value={expiry}
                onChange={(e) => setExpiry(e.target.value)}
              />
            </label>
            <p>
              {t("留空表示未知；登录 Token 的过期时间不会用于判断套餐到期。")}
            </p>
            {!google && <><label>
              {t("额度窗口类型")}
              <select
                aria-label={t("额度窗口类型")}
                value={mode}
                onChange={(e) =>
                  setMode(e.target.value as Account["limitMode"])
                }
              >
                <option value="auto">
                  {t("自动识别，未提供的窗口保持未知")}
                </option>
                <option value="fiveHour">{t("有 5 小时限额")}</option>
                <option value="weeklyOnly">{t("无 5 小时限额")}</option>
              </select>
            </label>
            <p>
              {t("服务器实际返回的额度限制始终有效，手动设置不会绕过限额。")}
            </p>
            </>}
            {error && (
              <p className="panel-error" role="alert">
                {error}
              </p>
            )}
            <div className="modal-actions">
              <button disabled={busy} onClick={() => setOpen(false)}>
                {t("取消")}
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={async () => {
                  const expiresAt = expiry ? new Date(expiry).getTime() : null;
                  if (expiresAt !== null && !Number.isFinite(expiresAt)) {
                    setError(t("请输入有效的套餐到期时间"));
                    return;
                  }
                  setBusy(true);
                  setError("");
                  try {
                    await call("account.update", {
                      id: account.id,
                      expiresAt,
                      limitMode: google ? "auto" : mode,
                    });
                    setOpen(false);
                  } catch (e) {
                    setError(String(e));
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy ? t("正在保存…") : t("保存")}
              </button>
            </div>
            </div>
          </Dialog>
        )}
      </ModalPresence>
    </>
  );
}
