import { expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { RunComparison } from "../src/shared/windows-run-comparisons";
import { comparisonDraft, comparisonDraftKey, comparisonPendingKey, readComparisonDraft, readComparisonPending, saveComparisonPending } from "../src/renderer/windows-comparison-drafts";
const itemId = randomUUID(), leftRunId = randomUUID(), rightRunId = randomUUID();
const source = (fingerprint = "a".repeat(64)) => ({ itemId, fingerprint, left: { runId: leftRunId }, right: { runId: rightRunId } }) as RunComparison;
const command = () => ({ requestId: randomUUID(), expectedRevision: 4, comparisonId: randomUUID(), decision: "investigate" as const, note: "The two sources show different results." });
it("binds review text and decision to the precise pair and evidence fingerprint", () => {
  const comparison = source(), draft = comparisonDraft(comparison, "rework", "Fix the regression in the later result");
  expect(readComparisonDraft(JSON.stringify(draft), comparison)).toEqual(draft);
  expect(comparisonDraftKey(source("b".repeat(64)))).not.toBe(comparisonDraftKey(comparison));
  expect(() => readComparisonDraft(JSON.stringify(draft), source("b".repeat(64)))).toThrow("两侧证据");
  expect(() => readComparisonDraft(JSON.stringify(draft), { ...comparison, left: comparison.right, right: comparison.left })).toThrow("两侧证据");
});
it("does not recover another goal's pending command or a truncated draft", () => {
  const raw = JSON.stringify({ version: 1, itemId: randomUUID(), command: command() });
  expect(() => readComparisonPending(raw, itemId)).toThrow("当前目标");
  expect(() => readComparisonDraft('{"version":1', source())).toThrow();
  expect(readComparisonDraft(null, source())).toBeUndefined();
});
it("retains the exact pending request, including its old revision, for receipt lookup after reload", () => {
  const data = new Map<string, string>(), storage = { setItem: (key: string, value: string) => { data.set(key, value); }, getItem: (key: string) => data.get(key) ?? null }, original = command();
  saveComparisonPending(storage, itemId, original);
  expect(readComparisonPending(storage.getItem(comparisonPendingKey(itemId)), itemId)).toEqual(original);
});
it("does not treat a silent local persistence failure as a recoverable submitted request", () => {
  expect(() => saveComparisonPending({ setItem: () => {}, getItem: () => null }, itemId, command())).toThrow("尚未持久保存");
});
it("rejects oversized, incomplete, or executable-shaped pending commands", () => {
  expect(() => readComparisonPending("x".repeat(17000), itemId)).toThrow("过大");
  expect(() => readComparisonPending(JSON.stringify({ version: 1, itemId, command: { ...command(), name: "windows.workbench.run.start" } }), itemId)).toThrow();
});
