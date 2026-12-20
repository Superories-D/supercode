import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { WindowsWorkActions, validateInitialRework } from "../src/renderer/WindowsWorkActions";
import { windowsProjectProfileSchema } from "../src/shared/windows-workbench";
import { workPlanDifferences } from "../src/shared/windows-work-actions";
import { windowsWorkActionsEnglish as en, windowsWorkActionsJapanese as ja } from "../src/renderer/locales/windows-work-actions";
import { english } from "../src/renderer/locales/en";
import { japanese } from "../src/renderer/locales/ja";

it("opens from a non-submitting accessible action and does not invoke any native command before interaction", () => {
  const project = windowsProjectProfileSchema.parse({ id: "00000000-0000-4000-8000-000000000001", revision: 1, name: "Project", cwd: "C:\\Project", createdAt: 1, updatedAt: 1 });
  const call = vi.fn(); const html = renderToStaticMarkup(<WindowsWorkActions project={project} jobs={[]} call={call} onChanged={async () => {}} onOpenItem={async () => {}}/>);
  expect(html).toContain('type="button"'); expect(html).toContain('aria-label="工作承接与项目交接"'); expect(html).toContain("承接与结项"); expect(call).not.toHaveBeenCalled();
});

it("makes stage ordering and actual field changes independently visible in restoration previews", () => {
  const a = { id: "a", prompt: "Keep this instruction", dependsOn: [] }, b = { id: "b", prompt: "Fix this output", dependsOn: ["a"] };
  const differences = workPlanDifferences({ steps: [a, b] }, { steps: [{ ...b, prompt: "A different output", dependsOn: [] }, a] });
  expect(differences.map(value => value.path)).toEqual(["steps/order", "steps/b/prompt", "steps/b/dependsOn"]);
  expect(differences.find(value => value.path === "steps/b/prompt")).toEqual({ path: "steps/b/prompt", kind: "changed", before: "Fix this output", after: "A different output" });
});

it("binds a comparison-to-rework suggestion to its exact goal, historical run and selected stages", () => {
  const item = { id: "goal", runs: [{ id: "run", frozen: { item: { steps: [{ id: "stage" }] } } }] } as any;
  const initial = { requestId: "suggestion", workId: "goal", runId: "run", stepIds: ["stage"], reason: "Fix the observed regression" };
  expect(validateInitialRework(item, initial)).toEqual(initial);
  expect(() => validateInitialRework(item, { ...initial, workId: "other-goal" })).toThrow("当前工作目标不一致");
  expect(() => validateInitialRework(item, { ...initial, runId: "another-run" })).toThrow("尚未载入");
  expect(() => validateInitialRework(item, { ...initial, stepIds: ["unrelated-stage"] })).toThrow("无法关联");
});

it("covers every user-visible action message in English and Japanese without dropping interpolation parameters", () => {
  const messages = new Set([...readFileSync("src/renderer/WindowsWorkActions.tsx", "utf8").matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g)].map(match => match[1]));
  expect([...messages].filter(message => !(en[message] || english[message]) || !(ja[message] || japanese[message]))).toEqual([]);
  const parameters = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const [source, value] of [...Object.entries(en), ...Object.entries(ja)]) expect(parameters(value)).toEqual(parameters(source));
});

it("preserves each exact authoritative review reference through the rework bridge and rejects ambiguous or malformed sources", () => {
  const item = { id: "goal", runs: [{ id: "run", frozen: { item: { steps: [{ id: "stage" }] } } }] } as any;
  const initial = { requestId: "suggestion", workId: "goal", runId: "run", stepIds: ["stage"], reason: "Review before starting any change" };
  const externalReview = { responseId: randomUUID(), responseFingerprint: "a".repeat(64), entryIds: [randomUUID()], decisionIds: [randomUUID()] };
  const comparisonReview = { conclusionId: randomUUID(), comparisonFingerprint: "b".repeat(64) };
  const deliveryReview = { deliveryId: randomUUID(), manifestSha256: "c".repeat(64) };
  for (const source of [{ externalReview }, { comparisonReview }, { deliveryReview }]) expect(validateInitialRework(item, { ...initial, ...source })).toEqual({ ...initial, ...source });
  expect(() => validateInitialRework(item, { ...initial, externalReview, comparisonReview })).toThrow("只能选择一种");
  expect(() => validateInitialRework(item, { ...initial, deliveryReview: { ...deliveryReview, manifestSha256: "unverified" } })).toThrow("无法校验");
  expect(() => validateInitialRework(item, { ...initial, externalReview: { ...externalReview, entryIds: [] } })).toThrow("无法校验");
});
