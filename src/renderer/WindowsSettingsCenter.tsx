import React, { useEffect, useRef, useState } from "react";
import { Bell, Check, Clock3, LoaderCircle, Monitor, RefreshCw, ShieldCheck } from "lucide-react";
import type { WindowsPreferenceStatus } from "../shared/windows-preferences";
import type { WindowsSettingsView, WindowsStartupView, WindowsSystemPreferences, WindowsSystemView } from "../shared/windows-system";
import { errorText, formatDate, t, useI18n } from "./i18n";
import "./windows-settings.css";

type Call = (name: string, args?: unknown) => Promise<any>;
type SettingsPatch = { taskbarProgress?: boolean; notifications?: Partial<WindowsSystemPreferences["notifications"]> };

export function WindowsSettingSwitch({ label, value, disabled, onChange }: {
  label: string; value: boolean; disabled?: boolean; onChange: (value: boolean) => void;
}) {
  return <button type="button" role="switch" className={`settings-toggle ${value ? "on" : ""}`}
    aria-label={label} aria-checked={value} disabled={disabled} onClick={() => onChange(!value)}><i /></button>;
}

function ControlRow({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return <div className="windows-control-row"><div><strong>{title}</strong>{description && <p>{description}</p>}</div><div>{children}</div></div>;
}

export function validQuietHours(value: WindowsSystemPreferences["notifications"]["quietHours"]): boolean {
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  return clock.test(value.start) && clock.test(value.end) && (!value.enabled || value.start !== value.end);
}

function QuietHours({ value, busy, save }: {
  value: WindowsSystemPreferences["notifications"]["quietHours"];
  busy: boolean;
  save: (patch: SettingsPatch) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState({ ...value });
  const dirty = useRef(false);
  useEffect(() => { if (!dirty.current) setDraft({ ...value }); }, [value.enabled, value.start, value.end]);
  const change = (patch: Partial<typeof draft>) => { dirty.current = true; setDraft((current) => ({ ...current, ...patch })); };
  const changed = draft.enabled !== value.enabled || draft.start !== value.start || draft.end !== value.end;
  const valid = validQuietHours(draft);
  return <form className="windows-quiet-hours" onSubmit={(event) => {
    event.preventDefault();
    if (!valid || busy || !changed) return;
    void save({ notifications: { quietHours: draft } }).then((saved) => { if (saved) dirty.current = false; });
  }}>
    <ControlRow title={t("安静时段")} description={t("按这台电脑的本地时间暂停通知，支持跨午夜时段。") }>
      <WindowsSettingSwitch label={t("启用安静时段")} value={draft.enabled} disabled={busy} onChange={(enabled) => change({ enabled })} />
    </ControlRow>
    <div className="windows-time-range">
      <label><span>{t("开始时间")}</span><input type="time" value={draft.start} required disabled={busy}
        aria-describedby={!valid ? "windows-quiet-error" : undefined} onChange={(event) => change({ start: event.target.value })} /></label>
      <span aria-hidden="true">—</span>
      <label><span>{t("结束时间")}</span><input type="time" value={draft.end} required disabled={busy}
        aria-describedby={!valid ? "windows-quiet-error" : undefined} onChange={(event) => change({ end: event.target.value })} /></label>
    </div>
    {!valid && <p id="windows-quiet-error" role="alert" className="windows-settings-error">{t("请选择有效时间；启用时开始和结束时间必须不同。")}</p>}
    <div className="windows-settings-actions">
      <button className="windows-settings-primary" type="submit" disabled={busy || !changed || !valid}><Clock3 size={14} />{t("保存安静时段")}</button>
      {changed && <button type="button" disabled={busy} onClick={() => { dirty.current = false; setDraft({ ...value }); }}>{t("撤销未保存的时间修改")}</button>}
    </div>
  </form>;
}

export function WindowsSettingsPanel({ view, storage, notificationsEnabled, busy, save, startup, testNotification }: {
  view: WindowsSystemView;
  storage?: WindowsPreferenceStatus;
  notificationsEnabled: boolean;
  busy: boolean;
  save: (patch: SettingsPatch) => Promise<boolean>;
  startup: (value: { enabled: boolean; launchHidden: boolean }) => Promise<boolean>;
  testNotification: () => Promise<boolean>;
}) {
  useI18n();
  if (!view.available) return <p className="windows-settings-error" role="status">{t("Windows 集成功能需要 Windows 桌面客户端。")}</p>;
  const settings = view.settings.preferences;
  const snoozed = settings.notifications.snoozeUntil > Date.now();
  return <>
    {storage?.recovered && <div className="windows-settings-recovery" role="status"><ShieldCheck size={18} /><div>
      <strong>{t("桌面设置已恢复")}</strong><p>{t("已载入有效的偏好设置，异常原文件已保留；项目和计划任务未回退。")}</p>
    </div></div>}
    {view.settings.issue && <p className="windows-settings-error" role="alert">{t(view.settings.issue)}</p>}
    <section className="windows-settings-card" aria-labelledby="windows-startup-heading">
      <header><h2 id="windows-startup-heading"><Monitor size={17} />{t("启动与任务栏")}</h2></header>
      <ControlRow title={t("登录 Windows 后启动")} description={t("使用这台电脑当前的启动注册状态，保存后会再次核实。") }>
        <WindowsSettingSwitch label={t("登录 Windows 后启动")} value={view.startup.enabled} disabled={busy || !view.startup.supported}
          onChange={(enabled) => void startup({ enabled, launchHidden: view.startup.launchHidden })} />
      </ControlRow>
      {!view.startup.supported && <p className="windows-settings-caption" role="status">{view.startup.reason ? t(view.startup.reason) : t("此运行方式不支持登录自启动，请使用安装版。")}</p>}
      {view.startup.blockedBySystem && <p className="windows-settings-error" role="status">{t("Windows 已禁用此启动项，请在系统的启动应用设置中检查。")}</p>}
      <ControlRow title={t("登录启动时保持后台")} description={t("登录 Windows 自动启动时先显示托盘图标。") }>
        <WindowsSettingSwitch label={t("登录启动时保持后台")} value={view.startup.launchHidden} disabled={busy || !view.startup.supported || !view.startup.enabled}
          onChange={(launchHidden) => void startup({ enabled: view.startup.enabled, launchHidden })} />
      </ControlRow>
      <ControlRow title={t("在 Windows 任务栏显示工作状态")} description={t("用任务栏状态提示正在工作、已暂停或需要处理；执行时不估算完成百分比。") }>
        <WindowsSettingSwitch label={t("在 Windows 任务栏显示工作状态")} value={settings.taskbarProgress} disabled={busy}
          onChange={(taskbarProgress) => void save({ taskbarProgress })} />
      </ControlRow>
      <dl className="windows-state-counts">
        <div><dt>{t("活动任务")}</dt><dd>{view.presence.active}</dd></div>
        <div><dt>{t("等待调度")}</dt><dd>{view.presence.queued}</dd></div>
        <div><dt>{t("需要处理")}</dt><dd>{view.presence.attention}</dd></div>
      </dl>
    </section>
    <section className="windows-settings-card" aria-labelledby="windows-notification-policy-heading">
      <header><h2 id="windows-notification-policy-heading"><Bell size={17} />{t("通知策略")}</h2></header>
      {!notificationsEnabled && <p role="status" className="windows-settings-caption">{t("任务通知总开关已关闭。你仍可调整策略，在通知页面开启后生效。")}</p>}
      <ControlRow title={t("任务完成提醒")}>
        <WindowsSettingSwitch label={t("任务完成提醒")} value={settings.notifications.completed} disabled={busy}
          onChange={(completed) => void save({ notifications: { completed } })} />
      </ControlRow>
      <ControlRow title={t("需要处理提醒")} description={t("包括等待审批、运行异常和需要你处理的任务。") }>
        <WindowsSettingSwitch label={t("需要处理提醒")} value={settings.notifications.attention} disabled={busy}
          onChange={(attention) => void save({ notifications: { attention } })} />
      </ControlRow>
      <QuietHours value={settings.notifications.quietHours} busy={busy} save={save} />
      <div className="windows-notification-snooze">
        <h3>{t("临时暂停通知")}</h3>
        {snoozed && <p role="status">{t("通知暂停至 {time}", { time: formatDate(settings.notifications.snoozeUntil) })}</p>}
        <div className="windows-settings-actions">
          {[30, 60, 240].map((minutes) => <button key={minutes} disabled={busy}
            onClick={() => void save({ notifications: { snoozeUntil: Date.now() + minutes * 60_000 } })}>
            {minutes < 60 ? t("{count} 分钟", { count: minutes }) : t("{count} 小时", { count: minutes / 60 })}
          </button>)}
          {snoozed && <button disabled={busy} onClick={() => void save({ notifications: { snoozeUntil: 0 } })}>{t("恢复通知")}</button>}
        </div>
      </div>
      <div className="windows-settings-actions"><button disabled={busy} onClick={() => void testNotification()}><Bell size={14} />{t("发送本机测试通知")}</button></div>
    </section>
  </>;
}

export function WindowsSettingsCenter({ call, notificationsEnabled }: { call: Call; notificationsEnabled: boolean }) {
  useI18n();
  const caller = useRef(call); caller.current = call;
  const active = useRef(false);
  const mounted = useRef(true);
  const [view, setView] = useState<WindowsSystemView>();
  const [storage, setStorage] = useState<WindowsPreferenceStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const run = async (work: () => Promise<string | void>): Promise<boolean> => {
    if (active.current) return false;
    active.current = true; setBusy(true); setError(""); setNotice("");
    try {
      const message = await work();
      if (mounted.current && message) setNotice(message);
      return true;
    } catch (failure) { if (mounted.current) setError(errorText(failure)); return false; }
    finally { active.current = false; if (mounted.current) setBusy(false); }
  };
  const read = () => run(async () => {
    const [next, status] = await Promise.all([caller.current("windows.system.read"), caller.current("windows.preferences.status")]);
    if (mounted.current) { setView(next); setStorage(status); }
  });
  useEffect(() => {
    mounted.current = true;
    void read();
    return () => { mounted.current = false; };
  }, []);
  return <section className="windows-settings-center" data-testid="windows-system-settings" aria-busy={busy}>
    <div className="windows-settings-section-heading"><h1>{t("Windows 集成")}</h1>
      <button className="windows-settings-refresh" disabled={busy} aria-label={t("刷新 Windows 设置")} onClick={() => void read()}><RefreshCw size={16} /></button></div>
    <p className="settings-intro">{t("管理启动方式、任务栏状态和通知节奏，让桌面工作保持可控。")}</p>
    {busy && <p className="windows-settings-inline-status" role="status"><LoaderCircle size={14} className="spin" />{t("正在处理设置…")}</p>}
    {error && <p className="windows-settings-error" role="alert">{error}</p>}
    {notice && <p className="windows-settings-inline-status" role="status"><Check size={14} />{notice}</p>}
    {view && <WindowsSettingsPanel view={view} storage={storage} notificationsEnabled={notificationsEnabled} busy={busy}
      save={(patch) => run(async () => {
        const settings: WindowsSettingsView = await caller.current("windows.settings.save", { revision: view.settings.revision, patch });
        if (mounted.current) setView((current) => current && ({ ...current, settings }));
        return t("Windows 设置已保存");
      })}
      startup={(value) => run(async () => {
        const startup: WindowsStartupView = await caller.current("windows.startup.set", value);
        if (mounted.current) setView((current) => current && ({ ...current, startup }));
        return t("Windows 启动设置已核实");
      })}
      testNotification={() => run(async () => {
        const result = await caller.current("windows.notifications.test");
        return result.delivered ? t("测试通知已交给 Windows，请检查通知中心。") : t(result.reason || "Windows 未接受测试通知");
      })} />}
  </section>;
}
