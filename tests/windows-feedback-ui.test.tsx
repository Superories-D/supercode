import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { afterEach, expect, it, vi } from "vitest";
import { WindowsFeedback } from "../src/renderer/WindowsFeedback";
import { FeedbackDocumentContents, FeedbackRawResponse, FeedbackRequestSummary, FeedbackSourceState, feedbackTargetText } from "../src/renderer/WindowsFeedbackReview";
import { feedbackMessage, feedbackError } from "../src/renderer/windows-feedback-messages";
import { feedbackPayloadSchema, feedbackDocumentSchema, type FeedbackResponse } from "../src/shared/windows-feedback";
import { windowsProjectProfileSchema } from "../src/shared/windows-workbench";
import { feedbackReviewDocument } from "../src/main/windows-feedback-document";
import { setLanguage } from "../src/renderer/i18n";
import { windowsFeedbackEnglish as en, windowsFeedbackJapanese as ja } from "../src/renderer/locales/windows-feedback";
import { english } from "../src/renderer/locales/en";
import { japanese } from "../src/renderer/locales/ja";

const hash = "a".repeat(64), project = windowsProjectProfileSchema.parse({ id: randomUUID(), revision: 1, name: "A project", cwd: "C:\\Project", createdAt: 1, updatedAt: 1 });
const payload = feedbackPayloadSchema.parse({ format: "codex-relay-external-review", version: 1, id: randomUUID(), fingerprint: hash, createdAt: 1, language: "en", title: "Review a fixed result", brief: "User-authored review scope",
  delivery: { id: randomUUID(), manifestSha256: hash, projectId: project.id, projectName: project.name, workId: randomUUID(), workTitle: "A durable result", runId: randomUUID(), runFingerprint: hash, acceptedAt: 1 },
  criteria: [{ id: randomUUID(), text: "The global outcome is verified", kind: "manual", required: true }, { id: randomUUID(), text: "Stage evidence remains readable", kind: "delivery", required: true, stepId: randomUUID(), stepTitle: "Verify stage" }],
  artifacts: [{ path: "files/result.txt", relative: "reports/result.txt", bytes: 17, sha256: hash }], questions: [{ id: randomUUID(), text: "What needs clarification?" }],
});
const document = feedbackDocumentSchema.parse({ format: "codex-relay-review-feedback", version: 1, id: randomUUID(), reviewId: payload.id, requestFingerprint: payload.fingerprint, deliveryId: payload.delivery.id, deliveryManifestSha256: hash, reviewer: "Declared reviewer <img src=x onerror=alert(1)>", submittedAt: 2,
  entries: [{ id: randomUUID(), target: { kind: "overall" }, verdict: "request-changes", comment: "<script>alert('feedback')</script> Keep this exact original comment." }, { id: randomUUID(), target: { kind: "criterion", id: payload.criteria[1].id }, verdict: "question", comment: "Please explain the stage result" }, { id: randomUUID(), target: { kind: "artifact", path: payload.artifacts[0].path }, verdict: "accept", comment: "The report is clear" }, { id: randomUUID(), target: { kind: "question", id: payload.questions[0].id }, verdict: "question", comment: "How is the source retained?" }],
});
const response: FeedbackResponse = { id: document.id, packageId: randomUUID(), manifestSha256: hash, projectId: project.id, workId: payload.delivery.workId, runId: payload.delivery.runId, receivedAt: 3, document, rawText: JSON.stringify(document, null, 2), rawSha256: hash, fingerprint: hash };
afterEach(() => setLanguage("zh-CN"));

it("offers an explicit project review entry without loading, importing, exporting or changing state during render", () => {
  const call = vi.fn(), changed = vi.fn(), open = vi.fn(), rework = vi.fn();
  const html = renderToStaticMarkup(<WindowsFeedback project={project} call={call} onChanged={changed} onOpenItem={open} onRework={rework}/>);
  expect(html).toContain('data-testid="windows-feedback"'); expect(html).toContain('data-testid="feedback-create"'); expect(html).toContain("采纳反馈只记录本次处理决定");
  for (const action of [call, changed, open, rework]) expect(action).not.toHaveBeenCalled();
});

it("shows every fixed criterion, file identity and question without opening artifacts or executing authored markup", () => {
  const unsafe = { ...payload, title: "<img src=x onerror=alert(1)>", brief: "<script>scope</script>" }, html = renderToStaticMarkup(<FeedbackRequestSummary payload={unsafe}/>);
  for (const value of [...payload.criteria.flatMap(row => [row.id, row.text]), payload.artifacts[0].path, payload.artifacts[0].relative, payload.artifacts[0].sha256, payload.questions[0].text, payload.delivery.runId]) expect(html).toContain(value);
  expect(html).toContain("&lt;img"); expect(html).toContain("&lt;script&gt;scope&lt;/script&gt;"); expect(html).not.toContain("<img"); expect(html).not.toContain("<script>"); expect(html).not.toContain("href=");
});

it("keeps external identity self-declared and presents all original comments with exact goal, stage, file and question targets", () => {
  const html = renderToStaticMarkup(<FeedbackDocumentContents document={document} payload={payload} rawSha256={hash}/>);
  expect(html).toContain("未经身份认证"); expect(html).toContain(document.id); expect(html).toContain(payload.fingerprint); expect(html).toContain("&lt;script&gt;"); expect(html).not.toContain("<script>"); expect(html).not.toContain("<img");
  for (const entry of document.entries) expect(html).toContain(`data-feedback-entry="${entry.id}"`);
  expect(feedbackTargetText(document.entries[0].target, payload)).toBe(payload.delivery.workTitle);
  expect(feedbackTargetText(document.entries[1].target, payload)).toBe("Verify stage · Stage evidence remains readable");
  expect(feedbackTargetText(document.entries[2].target, payload)).toBe(payload.artifacts[0].relative); expect(feedbackTargetText(document.entries[3].target, payload)).toBe(payload.questions[0].text);
});

it("retains readable and copyable original JSON when the fixed package can no longer be loaded", () => {
  const html = renderToStaticMarkup(<FeedbackRawResponse response={response}><button type="button">Retry package read</button></FeedbackRawResponse>);
  expect(html).toContain('data-testid="feedback-original-recovery"'); expect(html).toContain("复制原始反馈文件"); expect(html).toContain("查看原始反馈 JSON"); expect(html).toContain(response.id); expect(html).toContain(response.rawSha256); expect(html).toContain("Retry package read");
  expect(html).toContain("Keep this exact original comment."); expect(html).toContain("&lt;script&gt;"); expect(html).not.toContain("<script>"); expect(html).not.toContain('data-testid="feedback-decide-open"'); expect(html).not.toContain('data-testid="feedback-rework-open"');
});

it("labels local plan comparison separately from live file equivalence for matching, changed and unavailable sources", () => {
  for (const state of ["matching-plan", "changed-plan", "unavailable"] as const) {
    const html = renderToStaticMarkup(<FeedbackSourceState source={{ state, checkedAt: 1 }}/>);
    expect(html).toContain(`data-source-state="${state}"`); expect(html).toContain("这里只比较目标计划"); expect(html).toContain("需要另外读取并核对");
  }
});

it("generates English and Japanese offline review pages through the production registry and preserves authored scope", () => {
  for (const language of ["en", "ja"] as const) {
    const result = feedbackReviewDocument({ ...payload, language }); const dictionary = language === "en" ? english : japanese;
    expect(result.html).toContain(dictionary["离线交付审阅"]); expect(result.html).toContain(dictionary["审阅人姓名由填写者自行声明，并非经过身份认证的签名。"]); expect(result.html).toContain(dictionary["反馈正文超过 2 MiB，请减少条目或精简意见后再下载。"]); expect(result.html).toContain(payload.brief);
    expect(result.html).toContain("Content-Security-Policy"); expect(result.html).toContain("form-action");
    if (language === "en") expect(result.html).not.toMatch(/[\u4e00-\u9fff]/); else expect(result.html).toMatch(/[\u3040-\u30ff]/);
    const template = JSON.parse(result.template); expect(template.reviewId).toBe(payload.id); expect(template.id).not.toBe(payload.id); expect(template.reviewer).toBe("");
  }
});

it("translates dynamic main-process recovery reasons after stripping Electron's invocation wrapper", () => {
  for (const [language, dictionary] of [["en", english], ["ja", japanese]] as const) {
    setLanguage(language); const reason = "原始反馈不存在", source = `外部审阅记录无法读取，原文件已保留：${reason}`;
    const translated = feedbackMessage(source); expect(translated).toContain(dictionary[reason]); expect(translated).not.toContain("外部审阅记录无法读取");
    expect(feedbackError(new Error(`Error invoking remote method 'relay:command': Error: ${source}`))).toBe(translated);
  }
});

it("covers renderer, persistence, shared validation, native service and offline form messages in both languages", () => {
  const files = ["src/renderer/WindowsFeedback.tsx", "src/renderer/WindowsFeedbackReview.tsx", "src/renderer/windows-feedback-draft.ts", "src/renderer/windows-feedback-messages.ts", "src/shared/windows-feedback.ts", "src/main/windows-feedback.ts", "src/main/windows-feedback-document.ts"], messages = new Set<string>();
  for (const file of files) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const collect = (node: ts.Node) => { if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && /[\u4e00-\u9fff]/.test(node.text)) messages.add(node.text); ts.forEachChild(node, collect); }; collect(source);
  }
  expect([...messages].filter(message => !(en[message] || english[message]) || !(ja[message] || japanese[message]))).toEqual([]);
  const parameters = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const [source, value] of [...Object.entries(en), ...Object.entries(ja)]) expect(parameters(value)).toEqual(parameters(source));
});
