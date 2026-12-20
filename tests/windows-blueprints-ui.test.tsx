import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { WindowsBlueprints } from "../src/renderer/WindowsBlueprints";
import { blueprintLocalDraftSchema, blueprintPendingRecord, blueprintPendingSchema } from "../src/renderer/windows-blueprints-draft";
import { generateBlueprintPlan } from "../src/main/windows-blueprints";
import { blueprintInputSchema, blueprintSourceSchema, type BlueprintPreview, type BlueprintsView } from "../src/shared/windows-blueprints";
import { windowsProjectProfileSchema } from "../src/shared/windows-workbench";
import { windowsBlueprintsEnglish as en, windowsBlueprintsJapanese as ja } from "../src/renderer/locales/windows-blueprints";
import { english } from "../src/renderer/locales/en";
import { japanese } from "../src/renderer/locales/ja";

const project = windowsProjectProfileSchema.parse({ id: "00000000-0000-4000-8000-000000000001", revision: 1, name: "Project", cwd: "C:\\Project", createdAt: 1, updatedAt: 1 });
const source = blueprintSourceSchema.parse({ project, facts: { directory: project.cwd, directoryReady: true, writeReady: true, manifests: [], scripts: [] }, observed: { checkedAt: 1, cliReady: false, enabledAccounts: 0, eligibleAccounts: 0 } });
const input = blueprintInputSchema.parse({ projectId: project.id, kind: "feature", title: "A user outcome", outcome: "User-authored target remains intact", paths: ["reports/result.txt"] });
const preview: BlueprintPreview = { id: "00000000-0000-4000-8000-000000000002", createdAt: 1, expiresAt: 1000, input, source, sourceFingerprint: "a".repeat(64), item: generateBlueprintPlan(input, source), fingerprint: "b".repeat(64), notes: [] };
const requestId = "00000000-0000-4000-8000-000000000003";
const state = (): BlueprintsView => ({ version: 1, revision: 9, intents: [{ id: preview.id, requestId, createdAt: 1, updatedAt: 2, preview, command: { requestId: "00000000-0000-4000-8000-000000000004", expectedRevision: 7, item: preview.item }, state: "attention", issue: "Creation has not been acknowledged" }], receipts: [{ kind: "apply", requestId, fingerprint: "c".repeat(64), intentId: preview.id }] });

it("offers an explicit project entry without inspecting, creating or executing during render", () => {
  const call = vi.fn(), html = renderToStaticMarkup(<WindowsBlueprints project={project} call={call} onChanged={async () => {}} onOpenItem={async () => {}}/>);
  expect(html).toContain('data-testid="blueprints-open"'); expect(html).toContain("项目起步方案"); expect(call).not.toHaveBeenCalled();
  expect(renderToStaticMarkup(<WindowsBlueprints project={project} dirty call={call} onChanged={async () => {}} onOpenItem={async () => {}}/>)).toContain('disabled=""');
});

it("retains unfinished author input and the identical original submission across local persistence", () => {
  const draft = { version: 1 as const, projectId: project.id, kind: "feature" as const, title: "", outcome: "Incomplete\nuser input", constraints: "keep A\nkeep B", paths: "reports/result.txt\n", language: "en" as const };
  expect(blueprintLocalDraftSchema.parse(JSON.parse(JSON.stringify(draft)))).toEqual(draft);
  const pending = blueprintPendingSchema.parse({ projectId: project.id, kind: "apply", input: { previewId: preview.id, requestId, expectedRevision: 0 } });
  const restored = blueprintPendingSchema.parse(JSON.parse(JSON.stringify(pending)));
  expect(restored).toEqual(pending); expect(blueprintPendingRecord(restored, state())?.state).toBe("attention");
  expect(restored.input).toEqual({ previewId: preview.id, requestId, expectedRevision: 0 });
});

it("requires a matching durable receipt for apply and never treats another project's intent as recovery", () => {
  const pending = blueprintPendingSchema.parse({ projectId: project.id, kind: "apply", input: { previewId: preview.id, requestId, expectedRevision: 0 } });
  const missing = state(); missing.receipts = []; expect(blueprintPendingRecord(pending, missing)).toBeUndefined();
  const mismatch = state(); mismatch.receipts[0].kind = "discard"; expect(() => blueprintPendingRecord(pending, mismatch)).toThrow("不一致");
  const other = structuredClone(state()); other.intents[0].preview.input.projectId = "00000000-0000-4000-8000-000000000005"; expect(() => blueprintPendingRecord(pending, other)).toThrow("其他项目");
  expect(blueprintPendingRecord(blueprintPendingSchema.parse({ projectId: project.id, kind: "retry", input: { intentId: preview.id, expectedRevision: 0 } }), state())?.state).toBe("attention");
});

it("covers UI, persistence errors and generated instructions in English and Japanese without losing parameters", () => {
  const files = ["src/renderer/WindowsBlueprints.tsx", "src/renderer/windows-blueprints-draft.ts", "src/shared/windows-blueprints.ts", "src/main/windows-blueprints.ts"];
  const messages = new Set(files.flatMap(file => [...readFileSync(file, "utf8").matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g)].map(match => match[1])));
  expect([...messages].filter(message => !(en[message] || english[message]) || !(ja[message] || japanese[message]))).toEqual([]);
  const parameters = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const [key, value] of [...Object.entries(en), ...Object.entries(ja)]) expect(parameters(value)).toEqual(parameters(key));
});

it("generates English and Japanese DAGs through the actual locale registry while preserving user text and manual gates", () => {
  for (const language of ["en", "ja"] as const) for (const kind of ["feature", "stabilize", "release", "inspect"] as const) {
    const plan = generateBlueprintPlan({ ...input, language, kind, paths: kind === "inspect" ? [] : input.paths }, source);
    expect(plan.brief).toBe(input.outcome); expect(plan.steps.every(step => step.gate === "approval-before-start")).toBe(true);
    expect(plan.steps.map(step => step.title)).not.toContain("读取项目事实");
    if (language === "en") expect(JSON.stringify(plan)).not.toMatch(/[\u4e00-\u9fff]/);
    else expect(plan.steps[0].prompt).toMatch(/[\u3040-\u30ff]/);
  }
});
