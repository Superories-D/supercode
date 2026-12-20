import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { WindowsAppearanceProfiles, appearanceFieldLabel, appearanceValue } from "../src/renderer/WindowsAppearanceProfiles";
import { setLanguage } from "../src/renderer/i18n";
import { WindowsSettingsPanel, WindowsSettingsCenter, validQuietHours } from "../src/renderer/WindowsSettingsCenter";
import type { WindowsSystemView } from "../src/shared/windows-system";
import { WindowsAboutFacts, WindowsHealthFacts, WindowsLocalHelp, WindowsSupportCenter, WindowsSupportReportPreview, windowsByteSize, windowsVersionText } from "../src/renderer/WindowsSupportCenter";
import { SettingsPage, settingsPageTab } from "../src/renderer/SettingsPage";
import type { Account, Snapshot } from "../src/shared/types";
import { buildWindowsSupportReport, type WindowsSupportPreview } from "../src/main/windows-support";
import { defaults } from "../src/core/store";

afterEach(() => setLanguage("zh-CN"));

function cockpitAccount(id: string, current = false): Account {
  const email = id + "@example.test";
  return {
    id, identity: "cockpit:" + id, email, label: id, plan: "plus", enabled: true,
    status: "ready", quotas: {}, blockedUntil: null, failureCount: 0,
    cockpitCodex: { owner: "private-owner-" + id, email, managed: true, current },
  };
}

function renderAccounts(accounts: Account[], jobs: Snapshot["jobs"] = []) {
  const call = vi.fn();
  const html = renderToStaticMarkup(<SettingsPage initial="accounts"
    desktop={{ projects: [], schedules: [], preferences: { theme: "dark", notifications: true } }}
    snapshot={{ ...structuredClone(defaults), accounts, jobs, platform: "win32", approvals: [] }}
    call={call} refresh={() => {}} close={() => {}} advanced={() => {}} />);
  expect(call).not.toHaveBeenCalled();
  return html;
}

it("explains automatic Cockpit sync and Supercode-only account priority", () => {
  const html = renderAccounts([cockpitAccount("first")]);
  expect(html).toContain("同步全部 Codex 账户");
  expect(html).toContain("安装本机会话组件后，Supercode 会自动同步 Cockpit Tools");
  expect(html).toContain("所有启用的账户都参与接力");
  expect(html).toContain("仅在 Supercode 内生效，不会切换系统登录或影响正在运行的任务");
  expect(html).toContain("可在下方选择优先使用的账户");
  expect(html).toContain("连接本机 Antigravity CLI 登录");
  expect(html).toMatch(/<details[^>]*>[\s\S]*共用 Cockpit 当前 Codex 登录[\s\S]*<\/details>/);
});

it("offers models, quotas, Fast and rotation for every available Cockpit account", () => {
  const missing = cockpitAccount("removed");
  missing.cockpitCodex!.missing = true;
  missing.enabled = false;
  const html = renderAccounts([cockpitAccount("first", true), cockpitAccount("second"), missing]);
  const cards = html.match(/<section class="studio-account-card"[^>]*>[\s\S]*?<\/section>/g)!;
  expect(cards).toHaveLength(3);
  expect(cards[0]).toContain("Cockpit · Supercode 优先使用");
  expect(cards[0]).not.toContain("cockpit-prefer");
  expect(cards[1]).toContain('aria-label="优先使用 second@example.test"');
  expect(cards[1]).toContain("在 Supercode 中将此账户移至首位");
  for (const card of cards.slice(0, 2)) {
    expect(card).toContain("读取可用模型");
    expect(card).toContain("刷新账户额度");
    expect(card).toContain("默认使用 Fast 模式");
    expect(card).toContain("参与接力");
    expect(card).not.toContain("移除账户");
  }
  expect(cards[2]).toContain("已从 Cockpit 移除");
  expect(cards[2]).toContain("移除账户");
  expect(cards[2]).not.toMatch(/读取可用模型|刷新账户额度|cockpit-prefer/);
  expect(html).not.toMatch(/private-owner-|确认切换|关闭或重启|可在下方选择优先使用的账户/);
});

it("allows choosing the next preferred account while tasks run but respects disabled accounts", () => {
  const account = cockpitAccount("second");
  const button = (html: string) => html.match(/<button class="cockpit-prefer"[^>]*>/)?.[0];
  const disabled = button(renderAccounts([{ ...account, enabled: false }]));
  expect(disabled).toContain("disabled");
  expect(disabled).toContain("请先开启此账户");
  const running = button(renderAccounts([account], [{ state: "running", accountId: account.id } as Snapshot["jobs"][number]]));
  expect(running).toContain("优先使用");
  expect(running).not.toMatch(/disabled|aria-haspopup/);
});

it("localizes the Supercode-only priority action and account status", () => {
  const accounts = [cockpitAccount("first", true), cockpitAccount("second")];
  setLanguage("en");
  const english = renderAccounts(accounts);
  expect(english).toContain("Sync all Codex accounts");
  expect(english).toContain("Connect local Antigravity CLI sign-in");
  expect(english).toContain("Preferred in Supercode");
  expect(english).toContain("Use first");
  expect(english).toContain("leave your system sign-in and running tasks unchanged");
  setLanguage("ja");
  const japanese = renderAccounts(accounts);
  expect(japanese).toContain("すべての Codex アカウントを同期");
  expect(japanese).toContain("この端末の Antigravity CLI のログインに接続");
  expect(japanese).toContain("Supercode で優先");
  expect(japanese).toContain("優先する");
  expect(japanese).toContain("システムのログインや実行中のタスクには影響しません");
});

it("renders appearance transfer as explicit preview/apply controls without performing a file action", () => {
  const call = vi.fn();
  const html = renderToStaticMarkup(<WindowsAppearanceProfiles call={call} changed={() => {}} />);
  expect(html).toContain('aria-labelledby="windows-appearance-heading"');
  expect(html).toContain("选择方案并预览");
  expect(html).toContain("导出外观方案");
  expect(html).not.toContain("应用已预览的更改");
  expect(call).not.toHaveBeenCalled();
});

it("renders meaningful appearance differences including false and default values", () => {
  expect(appearanceFieldLabel("reduceMotion")).toBe("减少动态效果");
  expect(appearanceValue(null)).toBe("使用默认值");
  expect(appearanceValue(false)).toBe("关闭");
  expect(appearanceValue(15)).toBe("15");
  expect(appearanceValue("system")).toBe("跟随系统");
  expect(appearanceValue('"Cascadia Code", monospace')).toBe('"Cascadia Code", monospace');
});

const systemView = (): WindowsSystemView => ({
  available: true,
  settings: { revision: 4, preferences: { taskbarProgress: true, notifications: { completed: true, attention: false,
    quietHours: { enabled: false, start: "22:00", end: "08:00" }, snoozeUntil: 0 } } },
  startup: { supported: true, enabled: false, launchHidden: true },
  presence: { active: 2, queued: 3, paused: 1, attention: 1, dispatchPaused: false, kind: "active" },
  recovery: { state: "healthy", reloads: 0, updatedAt: 0 },
  shutdown: { state: "idle", completed: [] },
  about: { appVersion: "0.7.0-beta.1", sourceVersion: "0.7.0-beta.1-source", platform: "win32", arch: "x64", osRelease: "10.0.test", electron: "test", chromium: "test", node: "test", mode: "installed" },
  health: { checkedAt: 0, checks: [], memory: { processBytes: 1, freeSystemBytes: 2, totalSystemBytes: 3 } },
});
const panel = (view: WindowsSystemView, busy = false) => renderToStaticMarkup(<WindowsSettingsPanel view={view}
  notificationsEnabled={false} busy={busy} save={async () => true} startup={async () => true} testNotification={async () => true} />);

it("shows verified startup values and disables unsupported or system-blocked controls", () => {
  const view = systemView();
  view.startup = { supported: false, enabled: false, launchHidden: false, reason: "便携版不能注册启动项", blockedBySystem: true };
  const html = panel(view);
  const control = html.match(/<button[^>]+aria-label="登录 Windows 后启动"[^>]*>/)?.[0];
  expect(control).toContain('aria-checked="false"');
  expect(control).toContain("disabled");
  expect(html).toContain("便携版不能注册启动项");
  expect(html).toContain("Windows 已禁用此启动项");
  expect(html).toContain("任务通知总开关已关闭");
});

it("disables all Windows action controls while an update is pending", () => {
  const html = panel(systemView(), true);
  const controls = html.match(/<(?:button|input)[^>]*>/g) || [];
  expect(controls.length).toBeGreaterThan(8);
  for (const control of controls) expect(control, control).toContain("disabled");
  expect(html).toContain('role="switch"');
  expect(html).toContain('aria-checked="true"');
});

it("shows a local snooze deadline and recovery status without exposing file paths", () => {
  const view = systemView();
  view.settings.preferences.notifications.snoozeUntil = Date.now() + 1000000;
  const html = renderToStaticMarkup(<WindowsSettingsPanel view={view} storage={{ revision: 2, source: "previous", recovered: true, preserved: 1 }}
    notificationsEnabled busy={false} save={async () => true} startup={async () => true} testNotification={async () => true} />);
  expect(html).toContain("通知暂停至");
  expect(html).toContain("恢复通知");
  expect(html).toContain("桌面设置已恢复");
  expect(html).toContain("项目和计划任务未回退");
  expect(html).not.toContain("preferences.json");
});

it("keeps unsupported platforms out of the Windows control panel", () => {
  const view = systemView(); view.available = false;
  const html = panel(view);
  expect(html).toContain("Windows 集成功能需要 Windows 桌面客户端");
  expect(html).not.toContain('role="switch"');
});

it("validates overnight quiet windows and incomplete form input", () => {
  expect(validQuietHours({ enabled: true, start: "22:00", end: "08:00" })).toBe(true);
  expect(validQuietHours({ enabled: true, start: "09:00", end: "18:00" })).toBe(true);
  expect(validQuietHours({ enabled: true, start: "22:00", end: "22:00" })).toBe(false);
  expect(validQuietHours({ enabled: false, start: "22:00", end: "22:00" })).toBe(true);
  expect(validQuietHours({ enabled: true, start: "", end: "08:00" })).toBe(false);
  expect(validQuietHours({ enabled: true, start: "24:00", end: "08:00" })).toBe(false);
});

it("renders a named settings region with explicit refresh before any side effects", () => {
  const call = vi.fn();
  const html = renderToStaticMarkup(<WindowsSettingsCenter call={call} notificationsEnabled />);
  expect(html).toContain('data-testid="windows-system-settings"');
  expect(html).toContain('aria-label="刷新 Windows 设置"');
  expect(call).not.toHaveBeenCalled();
});

it("limits Windows-specific settings routes to the Windows desktop", () => {
  expect(settingsPageTab("support", "win32")).toBe("support");
  expect(settingsPageTab("windows", "win32")).toBe("windows");
  expect(settingsPageTab("windows", "linux")).toBe("general");
  expect(settingsPageTab("support", "linux")).toBe("general");
  expect(settingsPageTab("appearance", "linux")).toBe("appearance");
  expect(settingsPageTab("unexpected", "win32")).toBe("general");
});

it("shows the actual app/runtime/build facts and copies only defined version fields", () => {
  const about = { ...systemView().about, mode: "portable" as const, build: { version: "0.7.0-beta.1", source: "a".repeat(64), createdAt: "2026-11-05T00:00:00.000Z" },
    extraSecret: "do-not-copy", userPath: "C:\\Users\\private" };
  const html = renderToStaticMarkup(<WindowsAboutFacts about={about} />);
  expect(html).toContain("便携版");
  expect(html).toContain("a".repeat(64));
  expect(html).toContain("0.7.0-beta.1-source");
  expect(windowsVersionText(about)).toContain("Mode: portable");
  expect(windowsVersionText(about)).not.toMatch(/do-not-copy|private/);
  expect(html).not.toMatch(/do-not-copy|private/);
});

it("renders health states in text-accessible form and handles zero or unavailable resources", () => {
  const health = systemView().health;
  health.checks = [{ id: "cli", title: "Codex CLI", detail: "CLI 正在准备或尚未完成检查", status: "warning" }];
  const html = renderToStaticMarkup(<WindowsHealthFacts health={health} />);
  expect(html).toContain('aria-label="提示"');
  expect(html).toContain("CLI 正在准备");
  expect(html).toContain("未知");
  expect(windowsByteSize(0)).toBe("0 B");
  expect(windowsByteSize(1024 ** 3)).toBe("1.0 GiB");
  expect(windowsByteSize(NaN)).toBe("—");
  expect(windowsByteSize(-1)).toBe("—");
});

function supportPreview(): WindowsSupportPreview {
  const view = systemView();
  return { id: "opaque-preview-identifier", createdAt: 1000, expiresAt: 91000,
    report: buildWindowsSupportReport({ snapshot: { ...structuredClone(defaults), approvals: [], platform: "win32" },
      about: view.about, health: view.health, recovery: view.recovery, shutdown: view.shutdown }, 1000) };
}

it("shows exactly the support report for explicit export without exporting during render", () => {
  const exportReport = vi.fn();
  const html = renderToStaticMarkup(<WindowsSupportReportPreview preview={supportPreview()} now={2000} busy={false} exportReport={exportReport} />);
  expect(html).toContain('data-testid="windows-support-report"');
  expect(html).toContain('aria-label="诊断报告预览"');
  expect(html).toContain("schemaVersion");
  expect(html).toContain("accountIdentities");
  expect(html).not.toContain("opaque-preview-identifier");
  expect(html.match(/<button[^>]*>/)?.[0]).not.toContain("disabled");
  expect(exportReport).not.toHaveBeenCalled();
});

it("blocks expired or pending preview exports and explains how to refresh them", () => {
  const expired = renderToStaticMarkup(<WindowsSupportReportPreview preview={supportPreview()} now={91000} busy={false} exportReport={() => {}} />);
  expect(expired).toContain("预览已过期");
  expect(expired.match(/<button[^>]*>/)?.[0]).toContain("disabled");
  const pending = renderToStaticMarkup(<WindowsSupportReportPreview preview={supportPreview()} now={2000} busy exportReport={() => {}} />);
  expect(pending.match(/<button[^>]*>/)?.[0]).toContain("disabled");
});

it("provides local product help and a manual report-preview entry", () => {
  const call = vi.fn();
  const html = renderToStaticMarkup(<WindowsSupportCenter call={call} />);
  expect(html).toContain('data-testid="windows-support-center"');
  expect(html).toContain('data-testid="windows-support-preview"');
  expect(html).toContain("生成诊断预览");
  expect(html).not.toContain("导出这份报告");
  expect(call).not.toHaveBeenCalled();
  const help = renderToStaticMarkup(<WindowsLocalHelp navigate={() => {}} />);
  expect(help).toContain("第一次开始任务");
  expect(help).toContain("安装版与便携版的数据");
  expect(help).not.toContain("learn.chatgpt.com");
});

it("localizes the Windows controls, local help and runtime explanations in English and Japanese", () => {
  const view = systemView();
  view.health.checks = [{ id: "encryption", title: "系统凭据保护", detail: "系统加密存储可用", status: "ok" }];
  setLanguage("en");
  const english = panel(view) + renderToStaticMarkup(<WindowsLocalHelp />) + renderToStaticMarkup(<WindowsHealthFacts health={view.health} />);
  expect(english).toContain("Start when signing in to Windows");
  expect(english).toContain("System encrypted storage is available");
  expect(english).not.toMatch(/[\u3400-\u9fff]/);
  setLanguage("ja");
  const japanese = panel(view) + renderToStaticMarkup(<WindowsHealthFacts health={view.health} />);
  expect(japanese).toContain("Windows へのサインイン時に起動");
  expect(japanese).toContain("システムの暗号化ストレージを利用できます");
});

it("documents Windows command/navigation shortcuts and keeps Windows settings entries out of other platforms", () => {
  const desktop = { projects: [], schedules: [], preferences: { theme: "dark" as const, notifications: true } };
  const render = (platform: string) => renderToStaticMarkup(<SettingsPage initial="shortcuts" snapshot={{ ...structuredClone(defaults), platform, approvals: [] }}
    desktop={desktop} call={async () => undefined} refresh={() => {}} close={() => {}} advanced={() => {}} />);
  const windows = render("win32");
  expect(windows).toContain("Ctrl + Shift + P");
  expect(windows).toContain("Alt + ← / →");
  expect(windows).toContain("保留终端行为");
  expect(windows).toContain('data-testid="windows-system-tab"');
  expect(windows).toContain('data-testid="windows-support-tab"');
  const other = render("linux");
  expect(other).not.toContain('data-testid="windows-system-tab"');
  expect(other).not.toContain('data-testid="windows-support-tab"');
  expect(other).not.toContain("Ctrl + Shift + P");
});
