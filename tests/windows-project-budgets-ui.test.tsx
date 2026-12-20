import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { WindowsProjectBudgets } from "../src/renderer/WindowsProjectBudgets";
import { windowsProjectProfileSchema } from "../src/shared/windows-workbench";
import { windowsProjectBudgetsEnglish as en, windowsProjectBudgetsJapanese as ja } from "../src/renderer/locales/windows-project-budgets";
import { windowsWorkActionsEnglish as actionsEn, windowsWorkActionsJapanese as actionsJa } from "../src/renderer/locales/windows-work-actions";
import { english } from "../src/renderer/locales/en";
import { japanese } from "../src/renderer/locales/ja";
it("provides an explicit project entry without reserving, resetting or issuing an exception during render", () => {
  const project = windowsProjectProfileSchema.parse({ id: "00000000-0000-4000-8000-000000000001", revision: 1, name: "Project", cwd: "C:\\Project", createdAt: 1, updatedAt: 1 }), call = vi.fn();
  const html = renderToStaticMarkup(<WindowsProjectBudgets project={project} jobs={[]} call={call} onChanged={async () => {}}/>);
  expect(html).toContain('type="button"'); expect(html).toContain("项目预算与容量"); expect(call).not.toHaveBeenCalled();
});
it("translates measured, unmeasured and exception states with all interpolation parameters", () => {
  const messages = new Set([...readFileSync("src/renderer/WindowsProjectBudgets.tsx", "utf8").matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g)].map(match => match[1]));
  expect([...messages].filter(message => !(en[message] || actionsEn[message] || english[message]) || !(ja[message] || actionsJa[message] || japanese[message]))).toEqual([]);
  const parameters = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const [source, value] of [...Object.entries(en), ...Object.entries(ja)]) expect(parameters(value)).toEqual(parameters(source));
});
