import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { WindowsTraceability } from "../src/renderer/WindowsTraceability";
import { WindowsEvidenceSearch } from "../src/renderer/WindowsEvidenceSearch";
import { WindowsWorkEvidence } from "../src/renderer/WindowsWorkEvidence";
import { windowsEvidenceReviewEnglish as en, windowsEvidenceReviewJapanese as ja } from "../src/renderer/locales/windows-evidence-review";
import { english } from "../src/renderer/locales/en";
import { japanese } from "../src/renderer/locales/ja";
import { itemContent, projectContent } from "./windows-workbench-fixture";
import { randomUUID } from "node:crypto";
it("renders explicit evidence entry and search controls without reading files or submitting mutations during render", () => {
  const project = { ...projectContent("C:\\Project"), id: randomUUID(), revision: 1, createdAt: 1, updatedAt: 1 }, item = { ...itemContent(project.id), id: randomUUID(), revision: 1, createdAt: 1, updatedAt: 1, runs: [], reviews: [], decisions: [] }, call = vi.fn();
  expect(renderToStaticMarkup(<WindowsWorkEvidence item={item} project={project} call={call}/>)).toContain('data-testid="work-evidence-open"');
  expect(renderToStaticMarkup(<WindowsTraceability item={item} call={call} setBusy={() => {}}/>)).toContain('data-testid="trace-inspect"');
  expect(renderToStaticMarkup(<WindowsEvidenceSearch call={call} back={() => {}} onOpen={async () => {}}/>)).toContain('data-testid="evidence-search-query"'); expect(call).not.toHaveBeenCalled();
});
it("covers evidence, baseline and traceability interfaces and domain errors in English and Japanese", () => {
  const paths = ["src/renderer/WindowsWorkEvidence.tsx", "src/renderer/WindowsTraceability.tsx", "src/renderer/WindowsEvidenceSearch.tsx", "src/renderer/windows-evidence-drafts.ts", "src/renderer/windows-traceability-draft.ts", "src/renderer/windows-evidence-search-draft.ts", "src/main/windows-baselines.ts", "src/main/windows-traceability.ts", "src/main/windows-evidence-search.ts", "src/main/windows-evidence-sources.ts", "src/main/windows-project-files.ts", "src/shared/windows-baselines.ts", "src/shared/windows-traceability.ts", "src/shared/windows-evidence-search.ts"];
  const messages = new Set(paths.flatMap(path => [...readFileSync(path, "utf8").matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g)].map(match => match[1])));
  expect([...messages].filter(message => !(en[message] || english[message]) || !(ja[message] || japanese[message]))).toEqual([]);
  const parameters = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const [source, value] of [...Object.entries(en), ...Object.entries(ja)]) expect(parameters(value)).toEqual(parameters(source));
});
