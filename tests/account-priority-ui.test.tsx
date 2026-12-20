import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { AccountSelection, AccountValueControl } from "../src/renderer/AccountValue";
import { SettingsPage } from "../src/renderer/SettingsPage";
import { defaults } from "../src/core/store";
import type { Account, Snapshot } from "../src/shared/types";

const now = Date.now();

function codexAccount(id: string, usedPercent = 10): Account {
  return {
    id,
    identity: id,
    label: `Codex ${id}`,
    email: `${id}@example.test`,
    plan: "plus",
    enabled: true,
    status: usedPercent >= 100 ? "limited" : "ready",
    blockedUntil: null,
    failureCount: 0,
    quotas: {
      codex: {
        limitId: "codex",
        observedAt: now,
        reached: usedPercent >= 100,
        primary: {
          usedPercent,
          windowDurationMins: 300,
          resetsAt: now + 3600000,
        },
        secondary: null,
      },
    },
  };
}

function geminiAccount(id: string): Account {
  return {
    id,
    provider: "gemini",
    identity: `google:${id}`,
    label: `Gemini ${id}`,
    email: `${id}@example.test`,
    plan: "Google Antigravity",
    enabled: true,
    status: "ready",
    blockedUntil: null,
    failureCount: 0,
    quotas: {
      "gemini:gemini-4-hydrogen-medium": {
        limitId: "gemini:gemini-4-hydrogen-medium",
        observedAt: now,
        reached: false,
        primary: {
          usedPercent: 10,
          windowDurationMins: null,
          resetsAt: null,
        },
        secondary: null,
      },
    },
    gemini: {
      runtime: "antigravity",
      projectId: "proj-1",
      models: [
        {
          id: "gemini-4-hydrogen-medium",
          model: "gemini-4-hydrogen-medium",
          displayName: "Gemini 4 Hydrogen",
          description: "",
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [{ reasoningEffort: "medium", description: "medium" }],
          remainingFraction: 0.9,
          resetsAt: null,
        },
      ],
    },
  };
}

function makeSnapshot(accountSelection?: "smart" | "roundRobin"): Snapshot {
  return {
    ...structuredClone(defaults),
    platform: "win32",
    approvals: [],
    accounts: [codexAccount("c1"), geminiAccount("g1")],
    settings: {
      ...structuredClone(defaults.settings),
      accountSelection,
    },
  } as unknown as Snapshot;
}

it("replaces smart and roundRobin selector with truthful fixed-priority copy across legacy saved policies", () => {
  for (const legacyPolicy of [undefined, "smart", "roundRobin"] as const) {
    const html = renderToStaticMarkup(
      React.createElement(AccountSelection, {
        snapshot: makeSnapshot(legacyPolicy),
        call: vi.fn(),
      }),
    );
    expect(html).toContain("账户选择方式");
    expect(html).toContain("固定优先级（按账户顺序）");
    expect(html).toContain("跨平台统一按已配置的账户列表顺序从前到后固定优先选择");
    expect(html).not.toContain("<select");
    expect(html).not.toContain("智能选择");
    expect(html).not.toContain("按顺序轮换");
    expect(html).toContain('class="warmup-setting"');
    expect(html).toContain("额度重置后自动开始计时");
  }
});

it("displays unified model access and quota selection without Codex priority score factors", () => {
  const readyCodex = renderToStaticMarkup(
    React.createElement(AccountValueControl, {
      account: codexAccount("c1", 10),
      call: vi.fn(),
    }),
  );
  expect(readyCodex).toContain("按任务模型的权限与额度选择账户");
  expect(readyCodex).not.toContain("调度优先分");
  expect(readyCodex).not.toContain("暂不可选");

  const limitedCodex = renderToStaticMarkup(
    React.createElement(AccountValueControl, {
      account: codexAccount("c2", 100),
      call: vi.fn(),
    }),
  );
  expect(limitedCodex).toContain("按任务模型的权限与额度选择账户");
  expect(limitedCodex).toContain("暂不可选");
  expect(limitedCodex).not.toContain("调度优先分");

  const readyGemini = renderToStaticMarkup(
    React.createElement(AccountValueControl, {
      account: geminiAccount("g1"),
      call: vi.fn(),
    }),
  );
  expect(readyGemini).toContain("按任务模型的权限与额度选择账户");
  expect(readyGemini).not.toContain("调度优先分");
  expect(readyGemini).not.toContain("暂不可选");
});

it("retains account order controls in SettingsPage alongside fixed-priority policy explanation", () => {
  const call = vi.fn();
  const html = renderToStaticMarkup(
    React.createElement(SettingsPage, {
      initial: "accounts",
      snapshot: makeSnapshot("roundRobin"),
      desktop: {
        projects: [],
        schedules: [],
        preferences: { theme: "dark", notifications: true },
      },
      call,
      refresh: () => {},
      close: () => {},
      advanced: () => {},
    }),
  );
  expect(html).toContain("固定优先级（按账户顺序）");
  expect(html).not.toContain("智能选择");
  expect(html).not.toContain("按顺序轮换");
  expect(html).not.toContain("调度优先分");
  expect(html).toContain('title="上移账户"');
  expect(html).toContain('title="下移账户"');
  expect(call).not.toHaveBeenCalled();
});
