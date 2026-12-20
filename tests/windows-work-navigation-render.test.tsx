import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaults } from "../src/core/store";
import { WindowsWorkNavigator } from "../src/renderer/WindowsWorkNavigator";
import type { Snapshot } from "../src/shared/types";
vi.mock("../src/renderer/Dialog", () => ({ Dialog: ({ title, children }: { title: string; children: React.ReactNode }) => <section role="dialog" aria-label={title}>{children}</section> }));
beforeEach(() => { vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() }); });
afterEach(() => vi.unstubAllGlobals());
const snapshot = (platform = "win32"): Snapshot => ({ ...structuredClone(defaults), platform, approvals: [] });
it("renders an accessible unknown-loading palette with no false empty result or read side effect", () => {
  const call = vi.fn(), html = renderToStaticMarkup(<WindowsWorkNavigator open snapshot={snapshot()} call={call} onClose={vi.fn()} onNavigate={async () => {}}/>);
  expect(html).toContain('role="combobox"'); expect(html).toContain('aria-controls="work-navigator-results"'); expect(html).toContain('role="listbox"'); expect(html).toContain('data-testid="windows-work-navigator"');
  expect(html).not.toContain("没有匹配的工作入口"); expect(html).toContain("导航来源尚未就绪"); expect(call).not.toHaveBeenCalled();
});
it("mounts no navigation surface when closed or on another platform", () => {
  const props = { call: vi.fn(), onClose: vi.fn(), onNavigate: async () => {} };
  expect(renderToStaticMarkup(<WindowsWorkNavigator {...props} open={false} snapshot={snapshot()}/>)).toBe("");
  expect(renderToStaticMarkup(<WindowsWorkNavigator {...props} open snapshot={snapshot("darwin")}/>)).toBe(""); expect(props.call).not.toHaveBeenCalled();
});
it("covers navigation, exact-source recovery and shared tool labels in both languages", async () => {
  const { readFileSync } = await import("node:fs"); const { windowsWorkNavigationEnglish: en, windowsWorkNavigationJapanese: ja } = await import("../src/renderer/locales/windows-work-navigation");
  const { english } = await import("../src/renderer/locales/en"); const { japanese } = await import("../src/renderer/locales/ja");
  const files = ["src/renderer/WindowsWorkNavigator.tsx", "src/renderer/windows-navigation-model.ts", "src/renderer/windows-context-navigation.ts", "src/shared/windows-navigation.ts", "src/renderer/useWindowsShellNavigation.ts", "src/renderer/WindowsMissionWorkspace.tsx"];
  const messages = new Set(files.flatMap(file => [...readFileSync(file, "utf8").matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g)].map(match => match[1])));
  expect([...messages].filter(source => !(en[source] || english[source]) || !(ja[source] || japanese[source]))).toEqual([]);
  const parameters = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort(); for (const [source, value] of [...Object.entries(en), ...Object.entries(ja)]) expect(parameters(value)).toEqual(parameters(source));
});
