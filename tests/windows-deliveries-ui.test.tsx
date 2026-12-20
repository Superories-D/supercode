import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { WindowsDeliveries, DeliveryManifestReview, DeliveryComparisonView } from "../src/renderer/WindowsDeliveries";
import { windowsDeliveriesEnglish, windowsDeliveriesJapanese } from "../src/renderer/locales/windows-deliveries";
import { windowsDeliveryManifestSchema } from "../src/shared/windows-deliveries";
import { windowsProjectProfileSchema } from "../src/shared/windows-workbench";
import { setLanguage } from "../src/renderer/i18n";
const hash = "a".repeat(64), projectId = randomUUID(), workId = randomUUID(), runId = randomUUID(), criterionId = randomUUID();
const manifest = windowsDeliveryManifestSchema.parse({format: "codex-relay-accepted-delivery", version: 1, id: randomUUID(), title: "Version 1", sealedAt: 2000,
  project: {id: projectId, name: "Application"}, work: {id: workId, title: "Accepted goal", brief: "Reviewed work", scope: [], exclusions: [], criteria: [{id: criterionId, kind: "manual", text: "Actual use accepted", required: true}], steps: [{id: randomUUID(), title: "Implementation", prompt: "Create reviewed artifacts", dependsOn: [], criteria: [], gate: "automatic", access: "workspaceWrite"}]},
  run: {id: runId, fingerprint: hash, workItemRevision: 2, projectRevision: 1, createdAt: 1000, acceptedAt: 1900, evidenceFingerprint: hash},
  acceptance: {id: randomUUID(), runId, outcome: "accept", note: "<script>must remain text</script>", criteria: [{criterionId, outcome: "accepted"}], evidenceFingerprint: hash, verificationEvidence: [], createdAt: 1900}, stageAcceptance: [],
  criteriaEvidence: [{scope: "goal", report: {id: randomUUID(), revision: 2, source: "manual", startedAt: 1800, finishedAt: 1801, status: "passed", findings: [{check: {kind: "file", path: "result.txt", label: "Result", minBytes: 1}, status: "passed", code: "verified", bytes: 12, sha256: hash}]}}],
  context: {fingerprint: hash, packs: []}, verification: [], totalBytes: 12, artifacts: [{key: "goal:result.txt", scope: "goal", relative: "result.txt", path: "artifacts/goal/result.txt", bytes: 12, sha256: hash, checkIndices: [0]}]});
afterEach(() => setLanguage("zh-CN"));
it("renders the actual human decision, whole-file digests and escaped authored material", () => {
  const html = renderToStaticMarkup(<DeliveryManifestReview manifest={manifest}/>); expect(html).toContain("人工接受记录"); expect(html).toContain(manifest.acceptance.id); expect(html).toContain(hash); expect(html).toContain("result.txt"); expect(html).toContain("&lt;script&gt;"); expect(html).not.toContain("<script>");
});
it("keeps sealing behind a fresh preview and offers a useful no-accepted-goals state", () => {
  const project = windowsProjectProfileSchema.parse({id: projectId, revision: 1, createdAt: 1, updatedAt: 1, name: "Project", cwd: "C:\\Project"});
  const html = renderToStaticMarkup(<WindowsDeliveries project={project} items={[]} call={async () => {throw Error("no IPC in render");}} onOpenItem={() => {}}/>);
  expect(html).toContain('data-testid="windows-deliveries"'); expect(html).toContain('data-testid="delivery-capture-preview"'); expect(html).not.toContain('data-testid="delivery-capture-confirm"'); expect(html).toContain("此项目还没有人工接受的目标"); expect(html).toContain("不会启动模型任务");
});
it("shows added/removed/changed/same and bounds diff disclosure without interpreting text", () => {
  const html = renderToStaticMarkup(<DeliveryComparisonView comparison={{leftId: randomUUID(), rightId: randomUUID(), counts: {added: 1, removed: 1, changed: 1, same: 1}, rows: [{key: "file", relative: "result.txt", scope: "goal", status: "changed", before: manifest.artifacts[0], after: manifest.artifacts[0]}]}}
    diff={{key: "file", kind: "text", truncated: true, lines: [{kind: "remove", text: "<old>"}, {kind: "add", text: "<new>"}]}} onDiff={() => {}}/>);
  for (const text of ["新增", "移除", "内容变化", "内容相同", "前 400 行", "&lt;new&gt;"]) expect(html).toContain(text);
});
it("covers every fixed delivery UI phrase in both dedicated locales", () => {
  const source = readFileSync("src/renderer/WindowsDeliveries.tsx", "utf8"); const phrases = [...source.matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g)].map(match => match[1]);
  for (const phrase of phrases) { expect(windowsDeliveriesEnglish[phrase], phrase).toBeTruthy(); expect(windowsDeliveriesJapanese[phrase], phrase).toBeTruthy(); }
  expect(Object.keys(windowsDeliveriesEnglish).sort()).toEqual(Object.keys(windowsDeliveriesJapanese).sort());
  for (const [key, value] of Object.entries(windowsDeliveriesEnglish)) { expect((value.match(/\{\w+\}/g)||[]).sort()).toEqual((key.match(/\{\w+\}/g)||[]).sort()); expect((windowsDeliveriesJapanese[key].match(/\{\w+\}/g)||[]).sort()).toEqual((key.match(/\{\w+\}/g)||[]).sort()); }
});
it("uses project theme tokens, scoped light colors and high contrast controls", () => {
  const css = readFileSync("src/renderer/windows-deliveries.css", "utf8"), verification = readFileSync("src/renderer/windows-verification.css", "utf8");
  for (const text of [css, verification]) { expect(text).not.toMatch(/var\(--(?:bg-input|bg-elevated|border|text-muted)/); expect(text).toContain("forced-colors"); expect(text).toContain("data-color-scheme"); expect(text).toContain(":focus-visible"); }
});
