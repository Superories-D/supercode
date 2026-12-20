import { expect, it } from "vitest";
import { buildWindowsSupportReport, WindowsSupportReports, assertSupportDestination, type WindowsSupportInput } from "../src/main/windows-support";
const secret = "PRIVATE_WORKSPACE_CREDENTIAL_CONTENT";
function fixture(): WindowsSupportInput {
  return {
    snapshot: {
      jobs: [{ id: secret, title: secret, prompt: secret, cwd: secret, state: "needs_attention", queuedMessages: [{ text: secret }], goal: { objective: secret }, attachments: [{ path: secret }], lastError: secret }],
      accounts: [{ email: secret, identity: secret, enabled: true, status: "ready", token: secret }], approvals: [{ params: { access_token: secret } }],
      logs: [{ level: "error", message: secret }], dispatch: { paused: true, projects: [secret], updatedAt: 1 },
    } as any,
    about: { appVersion: "0.7.0-beta.1", sourceVersion: "0.7.0-beta.1-source", platform: "win32", arch: "x64", osRelease: "10.0.26100", electron: "44.7.0", chromium: "138.0.0", node: "24.0.0", mode: "installed" },
    health: { checkedAt: 1, checks: [{ id: "encryption", status: "ok", title: secret, detail: secret }, { id: secret, status: "warning", title: secret, detail: secret }], memory: { processBytes: 1, freeSystemBytes: 2, totalSystemBytes: 3 } },
    recovery: { state: "attention", reloads: 2, updatedAt: 1, lastReason: secret },
    shutdown: { state: "failed", completed: ["sessions", secret], failed: secret, issue: secret },
  };
}
it("exports only aggregate support facts and excludes nested user data and raw errors", () => {
  const result = buildWindowsSupportReport(fixture(), 1000), serialized = JSON.stringify(result);
  expect(serialized).not.toContain(secret);
  expect(result.tasks).toMatchObject({ total: 1, queuedMessages: 1, pendingApprovals: 1 });
  expect(result.accounts).toMatchObject({ total: 1, enabled: 1 });
  expect(result.health).toEqual([{ id: "encryption", status: "ok" }]);
  expect(result.shutdown.completed).toEqual(["sessions"]);
  expect(result.privacy.rawLogs).toBe(false);
});
it("rejects arbitrary values injected into environment and runtime summaries", () => {
  const input = fixture();
  input.about.appVersion = secret; input.about.arch = secret; input.about.osRelease = secret;
  input.health.memory.processBytes = Number.NaN;
  expect(JSON.stringify(buildWindowsSupportReport(input))).not.toContain(secret);
  expect(buildWindowsSupportReport(input).memory.processBytes).toBe(0);
});
it("saves exactly a cloned preview even when source data or the renderer copy changes", () => {
  const reports = new WindowsSupportReports(() => 1000), input = fixture(), preview = reports.preview(input);
  input.snapshot.jobs = []; preview.report.tasks.total = 900;
  const exact = reports.read(preview.id);
  expect(exact.tasks.total).toBe(1);
  exact.tasks.total = 800;
  expect(reports.read(preview.id).tasks.total).toBe(1);
});
it("expires previews and bounds retained reports", () => {
  let now = 1000;
  const reports = new WindowsSupportReports(() => now), oldest = reports.preview(fixture());
  for (let i = 0; i < 4; i++) reports.preview(fixture());
  expect(() => reports.read(oldest.id)).toThrow("过期");
  const current = reports.preview(fixture()); now += 15 * 60_000;
  expect(() => reports.read(current.id)).toThrow("过期");
});
it("does not let a support save overwrite managed application state", () => {
  expect(() => assertSupportDestination("/app/data", "/app/data/state.json")).toThrow("应用数据目录之外");
  expect(() => assertSupportDestination("/app/data", "/app/data/sub/report.json")).toThrow();
  expect(() => assertSupportDestination("/app/data", "/app/data-other/report.json")).not.toThrow();
});
