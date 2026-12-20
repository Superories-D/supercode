import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TeamRequestLedger, TeamResponseGuard, TeamTaskRow, TeamJsonView, prepareTeamClaimDraft, prepareTeamGoalDraft, isDefinitiveTeamVersionError, isAmbiguousTeamTransportError, isStaleTeamContext, parseTeamPlanDraft, teamSamplePlan, teamUsageLabel } from "../src/renderer/TeamExecutionPanel";
import type { TeamTaskSummary } from "../src/shared/team-execution";

describe("team UI request and selection state", () => {
  it("retains exact request identity and original version after an ambiguous failure and preview refresh", () => {
    let n = 0; const ledger = new TeamRequestLedger(() => `request-${++n}`), payload = { action: "retry", taskId: "frontend", revision: 3 };
    const first = ledger.request("team.control", payload, 7);
    expect(ledger.request("team.control", payload, 8)).toEqual(first);
    ledger.settle("team.control", payload);
    expect(ledger.request("team.control", payload, 7)).toEqual(first);
    expect(ledger.request("team.control", payload, 9)).not.toEqual(first);
    expect(ledger.request("team.control", { ...payload, revision: 4 }, 9).requestId).not.toBe(first.requestId);
  });
  it("rejects out-of-order reads and invalidates responses on selection/job disposal", () => {
    const guard = new TeamResponseGuard(), old = guard.begin(), current = guard.begin();
    expect(guard.accepts(old)).toBe(false); expect(guard.accepts(current)).toBe(true);
    guard.invalidate(); expect(guard.accepts(current)).toBe(false);
  });
  it("keeps editable JSON intact when validation fails and supports the sample diamond", () => {
    const invalid = '{"tasks":'; expect(() => parseTeamPlanDraft(invalid)).toThrow(); expect(invalid).toBe('{"tasks":');
    const plan = parseTeamPlanDraft(teamSamplePlan());
    expect(plan.tasks.map(t => t.id)).toEqual(["interface", "frontend", "backend", "review"]);
    expect(plan.tasks[3].dependsOn.map(d => d.taskId)).toEqual(["frontend", "backend"]);
    expect(plan.tasks[1].scope).toMatchObject({ mode: "write", paths: [{ path: "src/frontend", kind: "directory" }] });
    const duplicate = { tasks: [plan.tasks[0], plan.tasks[0]] }; expect(() => parseTeamPlanDraft(JSON.stringify(duplicate))).toThrow();
  });
  it("never displays unmeasured or unreliable zero as known usage", () => {
    expect(teamUsageLabel()).toBe("令牌用量未知");
    expect(teamUsageLabel({ reportedTokens: 0, reliable: false, measured: false, durationMs: 5 })).toBe("令牌用量未知");
    expect(teamUsageLabel({ reportedTokens: 0, reliable: true, measured: true, durationMs: 5 })).toBe("0 tokens");
  });
  it("renders produced separately from accepted and exposes exact scope/process blockers safely", () => {
    const task: TeamTaskSummary = { id: "frontend", revision: 3, objective: "<script>unsafe</script>", state: "produced", dependencies: [{ taskId: "interface", condition: "accepted" }], process: "exit_unknown", agentId: "agent-2", attemptId: "attempt-3", scope: { mode: "write", paths: [{ path: "src/frontend", kind: "directory" }] }, blockers: [{ code: "scope_conflict", message: "Writer still held", taskId: "backend", conflictingScope: "write:directory:src" }], hasReport: true, hasClaims: false };
    const html = renderToStaticMarkup(<TeamTaskRow task={task} selected select={() => {}}/>);
    expect(html).toContain("已产出"); expect(html).toContain("退出未确认"); expect(html).toContain("attempt-3"); expect(html).toContain("write:directory:src"); expect(html).toContain("令牌用量未知"); expect(html).not.toContain("<script>"); expect(html).toContain("&lt;script&gt;");
    expect(renderToStaticMarkup(<TeamTaskRow task={{ ...task, state: "accepted", process: "exited" }} selected={false} select={() => {}}/>)).toContain("已验收");
  });
});


describe("team UI evidence and pagination polish", () => {
  it("prefills only actual artifact references and preserves empty condition evidence", () => {
    const artifact = {kind: "file", id: "output", taskId: "task", revision: 2, attemptId: "attempt", path: "output.txt", fingerprint: "a".repeat(64)};
    const detail = {id: "task", revision: 2, attemptId: "attempt", contract: {goalRevision: 4, conditions: [{id: "test", kind: "verification"}]}, artifacts: [artifact]};
    const draft = prepareTeamClaimDraft(detail);
    expect(draft.artifacts).toEqual([artifact]); expect(draft.conditions).toEqual([{conditionId: "test", evidence: []}]);
    draft.artifacts[0].path = "edited"; expect(detail.artifacts[0].path).toBe("output.txt");
  });
  it("distinguishes definitive bilingual version rejections from ambiguous transport failures", () => {
    for (const error of ["Stale team version", "Stale or missing task revision", "Stale goal claim version", "Team budget state changed; refresh before changing policy", "团队预算状态已变化", "任务修订已变化"]) expect(isDefinitiveTeamVersionError(Error(error))).toBe(true);
    expect(isDefinitiveTeamVersionError(Error("connection timed out"))).toBe(false);
    expect(isAmbiguousTeamTransportError(Error("connection timed out"))).toBe(true);
    expect(isAmbiguousTeamTransportError(Error("Artifact fingerprint differs"))).toBe(false);
    let n = 0; const ledger = new TeamRequestLedger(() => String(++n)), payload = {action: "continue"};
    const failed = ledger.request("team.control", payload, 1); ledger.reject("team.control", payload);
    expect(ledger.request("team.control", payload, 1).requestId).not.toBe(failed.requestId);
  });
  it("recognizes stale context cursors without treating ordinary network failures as source changes", () => {
    expect(isStaleTeamContext(Error("Context source changed; restart paging"))).toBe(true);
    expect(isStaleTeamContext(Error("Invalid context cursor"))).toBe(true);
    expect(isStaleTeamContext(Error("network failure"))).toBe(false);
  });
  it("prefills goal objective and real acceptances without deriving native completion", () => {
    const reference = {taskId: "task", revision: 2, attemptId: "attempt", acceptanceId: "accepted"};
    const draft = prepareTeamGoalDraft({version: 8, goalRevision: 3, objective: "Exact native objective", acceptedReferences: [reference]}, "older objective");
    expect(draft).toEqual({goalRevision: 3, objective: "Exact native objective", acceptances: [reference]});
    expect(draft).not.toHaveProperty("status"); expect(draft).not.toHaveProperty("expectedVersion");
  });
  it("offers explicit access to full long JSON and marks shortened scope and blockers", () => {
    const html = renderToStaticMarkup(<TeamJsonView value={{text: "x".repeat(17000)}}/>);
    expect(html).toContain("展开完整内容"); expect(html).toContain('aria-expanded="false"');
    const task = {id: "task", revision: 1, objective: "task", state: "blocked", dependencies: [], scope: {mode: "read", paths: []}, scopeTruncated: true, blockerCount: 10, blockers: [], hasReport: false, hasClaims: false} as TeamTaskSummary;
    const row = renderToStaticMarkup(<TeamTaskRow task={task} selected={false} select={() => {}}/>);
    expect(row).toContain("范围摘要已截断"); expect(row).toContain("更多阻塞原因");
  });
});
