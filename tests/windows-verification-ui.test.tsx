import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { randomUUID } from "node:crypto";
import { WindowsVerification, VerificationCommandPreview, VerificationEvidence, defaultVerificationRecipe } from "../src/renderer/WindowsVerification";
import { windowsVerificationEnglish, windowsVerificationJapanese } from "../src/renderer/locales/windows-verification";
import { setLanguage } from "../src/renderer/i18n";
import type { VerificationRecord, VerificationPreview } from "../src/shared/windows-verification";
const hash = "a".repeat(64), emptyHash = createHash("sha256").digest("hex");
const recipe = {...defaultVerificationRecipe("C:\\Project"), name: "Unit tests", executable: "C:\\node.exe", args: ["test.cjs", "a & b", "", "<script>alert(1)</script>"]};
const preview: VerificationPreview = {id: randomUUID(), createdAt: 1000, expiresAt: 61000, fingerprint: hash, recipe,
  executableSha256: hash, executableBytes: 100, source: {observedAt: 1000, files: [], fingerprint: hash}};
const record: VerificationRecord = {version: 1, id: randomUUID(), previewId: preview.id, requestFingerprint: hash,
  recipe, executableSha256: hash, executableBytes: 100, source: preview.source, sourceAfter: {status: "untracked"},
  status: "passed", createdAt: 1000, startedAt: 1100, finishedAt: 1600, exitCode: 0, signal: null,
  timedOut: false, cancelled: false, outputComplete: true, stdout: {bytes: 0, sha256: emptyHash, head: "", tail: "", truncated: false},
  stderr: {bytes: 0, sha256: emptyHash, head: "", tail: "", truncated: false}, evidenceSha256: hash};
afterEach(() => setLanguage("zh-CN"));
it("renders literal structured arguments and escaping without interpreting output as HTML", () => {
  const html = renderToStaticMarkup(<VerificationCommandPreview preview={preview}/>);
  expect(html).toContain("a &amp; b"); expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(html).not.toContain("<script>"); expect(html).toContain("C:\\Project");
  expect(html).toContain("未指定源文件，无法判断证据是否过期");
});
it("distinguishes matching exit code from human acceptance and incomplete source coverage", () => {
  const html = renderToStaticMarkup(<VerificationEvidence record={record}/>);
  expect(html).toContain("退出码符合预期"); expect(html).toContain("仍需在工作目标中进行人工审阅与接受");
  expect(html).toContain("未指定源文件，无法判断证据是否过期"); expect(html).not.toContain("验收通过并接受");
});
it("shows timeout, cancellation, output truncation and current source issues independently", () => {
  const html = renderToStaticMarkup(<VerificationEvidence record={{...record, status: "timedOut", timedOut: true,
    outputComplete: false, stdout: {...record.stdout, head: "first", tail: "last", bytes: 999999, truncated: true}}}
    comparison={{id: record.id, checkedAt: 2000, status: "changed", before: hash, changedPaths: ["src/main.ts"]}}/>);
  expect(html).toContain("验收已超时"); expect(html).toContain("源文件或目标已变化"); expect(html).toContain("src/main.ts");
  expect(html).toContain("first"); expect(html).toContain("last"); expect(html).toContain("999999 bytes observed");
});
it("shows semantic controls and keeps program startup behind the preview step", () => {
  const html = renderToStaticMarkup(<WindowsVerification cwd="C:\\Project" call={async () => {throw Error("SSR must not run IPC");}}/>);
  expect(html).toContain('data-testid="windows-verification"'); expect(html).toContain('data-testid="verification-preview"');
  expect(html).not.toContain('data-testid="verification-start"'); expect(html).toContain("每行是一个独立参数");
});
it("provides matching English and Japanese keys with intact interpolation fields", () => {
  expect(Object.keys(windowsVerificationEnglish).sort()).toEqual(Object.keys(windowsVerificationJapanese).sort());
  for (const [key, value] of Object.entries(windowsVerificationEnglish)) {
    expect(value.trim()).toBeTruthy(); expect(windowsVerificationJapanese[key].trim()).toBeTruthy();
    expect((value.match(/\{\w+\}/g)||[]).sort()).toEqual((key.match(/\{\w+\}/g)||[]).sort());
    expect((windowsVerificationJapanese[key].match(/\{\w+\}/g)||[]).sort()).toEqual((key.match(/\{\w+\}/g)||[]).sort());
  }
});
