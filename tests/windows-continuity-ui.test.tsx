import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { windowsProjectProfileSchema } from "../src/shared/windows-workbench";
import { decisionRecordSchema } from "../src/shared/windows-continuity";
import { WindowsContinuityPanel } from "../src/renderer/WindowsContinuityPanel";
import { WindowsDecisionEditor } from "../src/renderer/WindowsDecisionEditor";
import { blankDecision, decisionDraftSchema, mergeDecisionDraft, decisionChanges, filterDecisions, parseLocalDecisionDate, localDateInput } from "../src/renderer/windows-continuity-model";
import { readContinuityRequest } from "../src/renderer/useWindowsContinuity";
const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const project = windowsProjectProfileSchema.parse({ id: uuid(1), revision: 1, name: "Product delivery", cwd: "C:\\Product", createdAt: 1, updatedAt: 1 });
let values: Map<string, string>;
beforeEach(() => { values = new Map(); vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) }); });
afterEach(() => vi.unstubAllGlobals());

it("renders unknown continuity loading honestly and has no static IPC side effects", () => {
  const call = vi.fn(), props = { project, call, onOpenWork: async () => {} };
  const handoff = renderToStaticMarkup(<WindowsContinuityPanel {...props}/>), decision = renderToStaticMarkup(<WindowsContinuityPanel {...props} mode="decisions"/>);
  expect(handoff).toContain('data-testid="windows-handoffs"'); expect(decision).toContain('data-testid="windows-decisions"');
  expect(handoff).toContain("正在读取交接与决策记录…"); expect(decision).toContain("正在读取交接与决策记录…");
  expect(handoff).not.toContain("已有接回核对"); expect(decision).not.toContain("决策复核与当前影响已保存"); expect(call).not.toHaveBeenCalled();
});

it("restores incomplete decision drafts including empty required text without treating them as saved decisions", () => {
  const content = blankDecision(project.id), draft = { version: 1 as const, baseRevision: 0, base: content, draft: { ...content, question: "<script>preserved draft</script>" } };
  expect(decisionDraftSchema.parse(draft).draft.title).toBe(""); values.set(`relay.windows.decision.draft.v1.${project.id}.new`, JSON.stringify(draft));
  const controller = { view: { schemaVersion: 1 as const, revision: 0, handoffs: [], decisions: [], publications: [] }, error: "", busy: false, pending: undefined, invalidPending: false, invalidRaw: "", preserveInvalid: async () => {}, load: async () => undefined, mutate: vi.fn(), retry: async () => undefined };
  const html = renderToStaticMarkup(<WindowsDecisionEditor project={project} controller={controller} call={vi.fn()} onOpenWork={async () => {}} refresh={async () => {}} close={vi.fn()} complete={vi.fn()}/>);
  expect(html).toContain("已恢复尚未保存的决策草稿。"); expect(html).toContain("&lt;script&gt;"); expect(html).not.toContain("<script>preserved"); expect(controller.mutate).not.toHaveBeenCalled();
});

it("merges independent edits, identifies atomic option conflicts and handles removed optional dates", () => {
  const content = { ...blankDecision(project.id), title: "Format", question: "Choose format", options: [{ id: uuid(2), title: "PDF", benefits: "", risks: "" }, { id: uuid(3), title: "CSV", benefits: "", risks: "" }], reviewDueAt: 100 };
  const remote = decisionRecordSchema.parse({ id: uuid(4), revision: 2, content: { ...content, context: "New remote context", reviewDueAt: undefined, options: [...content.options].reverse() }, createdAt: 1, updatedAt: 2, baseline: [], reviews: [] });
  const draft = { version: 1 as const, baseRevision: 1, base: content, draft: { ...content, title: "Local title", options: [{ ...content.options[0], title: "Signed PDF" }, content.options[1]] } };
  const merge = mergeDecisionDraft(draft, remote); expect(merge.value.draft.title).toBe("Local title"); expect(merge.value.draft.context).toBe("New remote context"); expect(merge.value.draft.reviewDueAt).toBeUndefined(); expect(merge.conflicts).toEqual(["options"]);
  expect(decisionChanges(content, merge.value.draft)).toContain("决策名称");
});

it("combines deterministic decision filtering and local-calendar review dates", () => {
  const content = { ...blankDecision(project.id), title: "Format", question: "Choose format", options: [{ id: uuid(2), title: "PDF", benefits: "", risks: "" }, { id: uuid(3), title: "CSV", benefits: "", risks: "" }], reviewDueAt: 10 };
  const record = decisionRecordSchema.parse({ id: uuid(4), revision: 1, content, createdAt: 1, updatedAt: 2, baseline: [], reviews: [] });
  expect(filterDecisions([record], project.id, "ＦＯＲＭＡＴ", "review-due", false, 20)).toHaveLength(1);
  expect(filterDecisions([{ ...record, content: { ...content, status: "retired" } }], project.id, "", "review-due", true, 20)).toHaveLength(0);
  expect(localDateInput(parseLocalDecisionDate("2026-11-05"))).toBe("2026-11-05"); expect(parseLocalDecisionDate("2026-02-30")).toBeUndefined();
});

it("limits recoverable mutations to known continuity commands and preserves invalid pending state visibly", () => {
  expect(readContinuityRequest(JSON.stringify({ command: "job.start", input: { id: uuid(1) } }))).toBeUndefined(); expect(readContinuityRequest("x".repeat(600001))).toBeUndefined();
  values.set(`relay.windows.continuity.pending.v1.${project.id}`, '{"command":"job.start"}');
  const html = renderToStaticMarkup(<WindowsContinuityPanel project={project} call={vi.fn()} onOpenWork={async () => {}}/>);
  expect(html).toContain("原待确认请求无法验证"); expect(html).toContain("保留异常副本并核对已保存记录");
});

it("covers continuity UI and draft recovery in English and Japanese without parameter loss", async () => {
  const { readFileSync } = await import("node:fs");
  const { windowsContinuityEnglish: en, windowsContinuityJapanese: ja } = await import("../src/renderer/locales/windows-continuity");
  const { english } = await import("../src/renderer/locales/en"); const { japanese } = await import("../src/renderer/locales/ja");
  const files = ["WindowsContinuityPanel.tsx", "WindowsHandoffs.tsx", "WindowsDecisionRegistry.tsx", "WindowsDecisionEditor.tsx", "useWindowsContinuity.ts", "useContinuityDraft.ts", "windows-continuity-model.ts", "useContinuityRecordNavigation.ts"];
  const messages = new Set(files.flatMap(file => [...readFileSync(`src/renderer/${file}`, "utf8").matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g)].map(match => match[1])));
  expect([...messages].filter(message => !(en[message] || english[message]) || !(ja[message] || japanese[message]))).toEqual([]);
  const parameters = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const [source, value] of [...Object.entries(en), ...Object.entries(ja)]) expect(parameters(value)).toEqual(parameters(source));
});
