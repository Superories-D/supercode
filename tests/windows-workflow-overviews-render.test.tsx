import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaults } from "../src/core/store";
import type { Snapshot } from "../src/shared/types";
import { WindowsPortfolio } from "../src/renderer/WindowsPortfolio";
import { WindowsAttentionCenter } from "../src/renderer/WindowsAttentionCenter";

// Static markup checks protect truthful initial state and Windows-only surfaces.
// They do not claim native interaction, focus behavior or Electron IPC execution.
const snapshot = (platform = "win32"): Snapshot => ({ ...structuredClone(defaults), platform, approvals: [] });
beforeEach(() => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) };
  vi.stubGlobal("localStorage", storage); vi.stubGlobal("sessionStorage", storage);
});
afterEach(() => vi.unstubAllGlobals());

it("waits for real portfolio data and preferences without claiming an empty workspace", () => {
  const call = vi.fn();
  const html = renderToStaticMarkup(<WindowsPortfolio platform="win32" call={call} onOpenWork={async () => {}} back={vi.fn()}/>);
  expect(html).toContain('data-testid="windows-portfolio"');
  expect(html).toContain("正在读取项目与目标…");
  expect(html).toContain('data-testid="portfolio-query"');
  expect(html).not.toContain("当前筛选下没有工作目标");
  expect(call).not.toHaveBeenCalled();
});

it("keeps source completeness unknown before attention reads finish", () => {
  const call = vi.fn();
  const html = renderToStaticMarkup(<WindowsAttentionCenter snapshot={snapshot()} call={call} open={vi.fn()} onOpenWork={async () => {}} settings={vi.fn()} back={vi.fn()}/>);
  expect(html).toContain('data-testid="windows-attention"');
  expect(html).toContain("正在核实事项数量");
  expect(html).toContain("正在读取实际工作事项");
  expect(html).not.toContain("当前没有需要处理的事项");
  expect(html).not.toContain("显示 0 条当前事项");
  expect(html).toContain('data-testid="attention-query"');
  expect(call).not.toHaveBeenCalled();
});

it("does not add portfolio or attention surfaces outside Windows", () => {
  const call = vi.fn();
  expect(renderToStaticMarkup(<WindowsPortfolio platform="darwin" call={call} onOpenWork={async () => {}} back={vi.fn()}/>)).toBe("");
  expect(renderToStaticMarkup(<WindowsAttentionCenter snapshot={snapshot("linux")} call={call} open={vi.fn()} onOpenWork={async () => {}} settings={vi.fn()} back={vi.fn()}/>)).toBe("");
  expect(call).not.toHaveBeenCalled();
});

it("covers overview UI, recovery and navigation language without losing parameters", async () => {
  const { readFileSync } = await import("node:fs");
  const { windowsWorkflowOverviewsEnglish: en, windowsWorkflowOverviewsJapanese: ja } = await import("../src/renderer/locales/windows-workflow-overviews");
  const { windowsMissionControlEnglish: missionEn, windowsMissionControlJapanese: missionJa } = await import("../src/renderer/locales/windows-mission-control");
  const { english } = await import("../src/renderer/locales/en"); const { japanese } = await import("../src/renderer/locales/ja");
  const files = ["WindowsPortfolio.tsx", "WindowsAttentionCenter.tsx", "useWindowsWorkviews.ts", "windows-portfolio-model.ts", "windows-attention-model.ts"];
  const messages = new Set(files.flatMap(file => [...readFileSync(`src/renderer/${file}`, "utf8").matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g)].map(match => match[1])));
  expect([...messages].filter(message => !(en[message] || missionEn[message] || english[message]) || !(ja[message] || missionJa[message] || japanese[message]))).toEqual([]);
  const parameters = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const [source, value] of [...Object.entries(en), ...Object.entries(ja)]) expect(parameters(value)).toEqual(parameters(source));
});
