import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { SettingsPage } from "../src/renderer/SettingsPage";
import { defaults } from "../src/core/store";
import type { Snapshot } from "../src/shared/types";
import type { Account } from "../src/shared/types";
import { geminiModelReadiness, providerReadyAccountCount, supportsCodexNativeOperations } from "../src/renderer/AgentApp";
import { ModelPicker, canSubmitAntigravityJob, modelCatalogRequest, reasoningEffortMode, reasoningEffortSelection } from "../src/renderer/ModelPicker";
import { providerLabel } from "../src/shared/providers";
import {AccountValueControl} from "../src/renderer/AccountValue";
import { GeminiModelAccess } from "../src/renderer/GeminiModelAccess";
import type { ProviderModel } from "../src/shared/providers";

const desktop = {
  projects: [],
  schedules: [],
  preferences: { theme: "dark" as const, notifications: true },
};

it("does not mark a Google account unavailable by scoring its missing Codex quota",()=>{
  const account:Account={id:"google",provider:"gemini",identity:"google:test",email:"test@example.test",label:"Google",plan:"Google Antigravity",enabled:true,status:"ready",blockedUntil:null,failureCount:0,
    quotas:{"gemini:gemini-4-argon-high":{limitId:"gemini:gemini-4-argon-high",observedAt:Date.now(),primary:{usedPercent:10,windowDurationMins:null,resetsAt:null},secondary:null,reached:false}}};
  const html=renderToStaticMarkup(React.createElement(AccountValueControl,{account,call:vi.fn()}));
  expect(html).toContain("按任务模型的权限与额度选择账户");
  expect(html).not.toContain("暂不可选");
});

function render(initial: string, call = vi.fn()) {
  const snapshot = {
    ...structuredClone(defaults),
    platform: "win32",
    approvals: [],
    accounts: [
      {
        id: "google-1",
        provider: "gemini" as const,
        identity: "google-1",
        label: "Workspace",
        email: "person@example.test",
        plan: "unknown",
        enabled: true,
        status: "ready" as const,
        quotas: {},
        gemini: {
          authSource: "cockpit",
          models: [
            {
              id: "gemini-4-hydrogen-medium",
              model: "gemini-4-hydrogen-medium",
              displayName: "Mock fixture · Gemini 4 Hydrogen medium",
              description: "",
              defaultReasoningEffort: "medium",
              supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "medium" }],
              remainingFraction: 0.4,
              resetsAt: null,
            },
          ],
        },
      },
    ],
  };
  return {
    html: renderToStaticMarkup(
      React.createElement(SettingsPage, {
        initial,
        snapshot: snapshot as unknown as Snapshot,
        desktop,
        call,
        refresh: () => {},
        close: () => {},
        advanced: () => {},
      }),
    ),
    call,
  };
}

it("offers only the native Antigravity sign-in and shows ACP model details", () => {
  const { html, call } = render("accounts");
  expect(html).toContain("Antigravity CLI (Gemini)");
  expect(html).toContain("连接本机 Antigravity CLI 登录");
  expect(html).not.toContain("使用 Google 登录");
  expect(html).toContain("Antigravity CLI 账户");
  expect(html).not.toContain("Google 项目 ID");
  expect(html).not.toContain("导入本机 Antigravity CLI 登录");
  expect(html).not.toContain("导入 Antigravity CLI 凭据");
  expect(html).toContain("Gemini 4 Hydrogen");
  expect(html).toContain("思考强度");
  expect(html).toContain("中");
  expect(html).toContain("40% 剩余");
  expect(html).not.toContain("oauth_creds.json");
  expect(call).not.toHaveBeenCalled();
});

it("exposes Antigravity CLI as the primary Google CLI and retains no legacy install controls", () => {
  const { html, call } = render("developer");
  expect(html).toContain("Google 免费、Pro 和 Ultra 账户使用的新 CLI");
  expect(html).toContain("Antigravity CLI 路径");
  expect(html).toContain('value="agy"');
  expect(html).toContain("检查 Antigravity CLI");
  expect(html).toContain("安装 Antigravity CLI");
  expect(html).not.toContain("Legacy Gemini CLI");
  expect(html).not.toContain("Gemini CLI path");
  expect(call).not.toHaveBeenCalled();
});

it("counts ready accounts by the selected provider and gates Gemini sends on verified models", () => {
  const accounts = [
    { provider: "codex", enabled: true, status: "ready" },
    { provider: "gemini", enabled: true, status: "ready", gemini: { models: [{ id: "gemini-4-hydrogen-medium", model: "gemini-4-hydrogen-medium" }] } },
    { provider: "gemini", enabled: false, status: "ready", gemini: { models: [] } },
    { provider: "gemini", enabled: true, status: "offline", gemini: { models: [] } },
  ] as unknown as Account[];
  expect(providerReadyAccountCount(accounts, "codex")).toBe(1);
  expect(providerReadyAccountCount(accounts, "gemini")).toBe(1);
  expect(geminiModelReadiness(accounts[1], "")).toBe("choose");
  expect(geminiModelReadiness(accounts[1], "codex-default")).toBe("refresh");
  expect(geminiModelReadiness(accounts[1], "gemini-4-hydrogen-medium")).toBe("ready");
  expect(geminiModelReadiness(accounts[2], "gemini-4-hydrogen-medium")).toBe("account");
  expect(geminiModelReadiness(undefined, "")).toBe("account");
});

it("marks fork, rewind, history and goal controls as Codex-only", () => {
  expect(supportsCodexNativeOperations("codex")).toBe(true);
  expect(supportsCodexNativeOperations("gemini")).toBe(false);
});

it("shows only account-reported Gemini reasoning levels and never renders the Codex slider", () => {
  const html = renderToStaticMarkup(React.createElement(ModelPicker, {
    provider: "gemini",
    model: "",
    effort: "",
    open: true,
    setOpen: () => {},
    onChange: () => {},
  }));
  expect(html).not.toContain('class="agent-model-strength"');
  expect(html).not.toContain('type="range"');
  expect(html).not.toContain('class="agent-effort-control"');
  expect(reasoningEffortMode("gemini", [])).toBe("none");
  expect(reasoningEffortMode("gemini", [{ reasoningEffort: "medium" }])).toBe("readonly");
  expect(reasoningEffortMode("gemini", [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }])).toBe("choose");
  expect(reasoningEffortMode("codex", [{ reasoningEffort: "low" }, { reasoningEffort: "high" }])).toBe("codex");
  const reported = { defaultReasoningEffort: "medium", supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "medium" }] };
  expect(reasoningEffortSelection(reported, "")).toBe("medium");
  expect(reasoningEffortSelection(reported, "invented-codex-effort")).toBe("medium");
  expect(providerLabel("gemini")).toBe("Antigravity CLI (Gemini)");
});

it("uses the aggregated provider catalog for Gemini and per-account catalogs for Codex", () => {
  expect(modelCatalogRequest("gemini", "google-a")).toEqual({
    command: "provider.models",
    args: { provider: "gemini" },
  });
  expect(modelCatalogRequest("codex", "codex-a")).toEqual({
    command: "account.models",
    args: "codex-a",
  });
  expect(modelCatalogRequest("codex")).toBeUndefined();
});

it("blocks Antigravity task submission until a listed model is selected", () => {
  const models = [{ id: "gemini-a", model: "gemini-a" }, { id: "gemini-b", model: "gemini-b" }];
  expect(canSubmitAntigravityJob("gemini", "", models)).toBe(false);
  expect(canSubmitAntigravityJob("gemini", "codex-default", models)).toBe(false);
  expect(canSubmitAntigravityJob("gemini", "gemini-b", models)).toBe(true);
  expect(canSubmitAntigravityJob("codex", "", [])).toBe(true);
});

it("groups account model permissions while retaining differing per-effort quotas", () => {
  const models: ProviderModel[] = ["low", "medium", "high"].map((effort, index) => ({
    id: `gemini-4-argon-${effort}`, model: `gemini-4-argon-${effort}`,
    displayName: `Gemini 4 Argon (${effort})`, description: "Synthetic fixture", provider: "gemini",
    defaultReasoningEffort: effort, supportedReasoningEfforts: [{ reasoningEffort: effort, description: effort }],
    remainingFraction: [0, 0.5, 1][index], resetsAt: null,
  }));
  const html = renderToStaticMarkup(React.createElement(GeminiModelAccess, { models }));
  expect(html.match(/class="account-quota gemini-model-group"/g)).toHaveLength(1);
  expect(html.match(/Gemini 4 Argon/g)).toHaveLength(1);
  expect(html).toContain("低 · 中 · 高");
  expect(html).toContain("各思考强度额度");
  expect(html).toContain("0% 剩余");
  expect(html).toContain("50% 剩余");
  expect(html).toContain("100% 剩余");
  const shared = renderToStaticMarkup(React.createElement(GeminiModelAccess, {
    models: models.map((model) => ({ ...model, remainingFraction: 0.5 })),
  }));
  expect(shared.match(/50% 剩余/g)).toHaveLength(1);
  expect(shared).not.toContain("各思考强度额度");
});

it("exposes both platforms inside an existing conversation's model menu without creating a new conversation", () => {
  const html = renderToStaticMarkup(React.createElement(ModelPicker, {
    model: "gpt-6-luna", effort: "high", provider: "codex", accountId: "codex-1", existingConversation: true,
    open: true, setOpen: () => {}, onChange: () => {}, onSwitchProvider: () => {},
  }));
  expect(html).toContain('aria-label="模型供应商"');
  expect(html).toContain("Antigravity (Gemini)");
  expect(html).toContain("切换平台会保留当前对话与上下文");
  expect(html).not.toContain("新对话");
});

it("retains platform tabs and non-destructive footer when existing conversation is on Gemini", () => {
  const html = renderToStaticMarkup(React.createElement(ModelPicker, {
    model: "gemini-4-hydrogen-high", effort: "high", provider: "gemini", accountId: "google-1", existingConversation: true,
    open: true, setOpen: () => {}, onChange: () => {}, onSwitchProvider: () => {},
  }));
  expect(html).toContain('aria-label="Codex"');
  expect(html).toContain('aria-label="Antigravity (Gemini)"');
  expect(html).toContain("切换平台会保留当前对话与上下文");
});
