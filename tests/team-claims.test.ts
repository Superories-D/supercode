import { describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Job } from "../src/shared/types";
import type { TeamReference, TeamDependency } from "../src/shared/team-execution";
import type { verifyDelivery } from "../src/core/delivery";
import type { DeliveryReport } from "../src/shared/delivery";
import { verificationRecordSchema } from "../src/shared/windows-verification";
import { applyTeamPlan, createTeamState, requestTeamAttempt, updateTeamAttempt, teamFingerprint, teamReportFingerprint, dependencyBlockers, validateTeamState, recoverTeamState } from "../src/core/team-graph";
import { createTeamClaimsAdapter, createGoalCompletionClaimsState, recordGoalCompletionClaim, recheckGoalCompletionClaims } from "../src/core/team-claims";

const hash = "a".repeat(64), changedHash = "b".repeat(64);
const jobId = "11111111-1111-4111-8111-111111111111";
const reportId = "22222222-2222-4222-8222-222222222222";
const verificationId = "33333333-3333-4333-8333-333333333333";
function report(fingerprint = hash): DeliveryReport {
  return {id: reportId, revision: 1, startedAt: 5, finishedAt: 6, source: "automatic", status: "passed",
    findings: [{check: {kind: "file", path: "result.txt", label: "Result", minBytes: 1}, status: "passed", code: "verified", sha256: fingerprint, bytes: 4}]};
}
function fixture(conditionKind: "artifact" | "verification" | "manual" = "artifact", description = "Result", optional = false, goalRevision?: number) {
  const state = createTeamState({id: "team", jobId, now: 1});
  applyTeamPlan(state, {requestId: "plan", expectedVersion: 0, tasks: [{id: "a", revision: 1, objective: "Produce result", goalRevision,
    artifacts: [{id: "output", kind: "file", path: "result.txt", description, required: true}, ...(optional ? [{id: "optional", kind: "file", path: "optional.txt", description: "Optional output", required: false}] : [])],
    conditions: [{id: "check", kind: conditionKind, text: "Verify result", artifactIds: conditionKind === "manual" ? undefined : ["output"]}]}]}, 2);
  const {attempt} = requestTeamAttempt(state, {requestId: "run", expectedVersion: 1, taskId: "a", revision: 1, attemptId: "attempt", admissionId: "admit"}, 3);
  const reference = {kind: "artifact" as const, id: "output", taskId: "a", revision: 1, attemptId: "attempt", path: "result.txt", fingerprint: hash};
  updateTeamAttempt(state, {taskId: "a", revision: 1, attemptId: "attempt"}, {agentId: "child", status: "produced", process: "exited", nativeOutcome: "completed", artifacts: [reference]}, 7);
  const child: Job = {id: "child-job", title: "Worker", prompt: "Produce result", cwd: "/workspace", mode: "cli",
    model: "test-model", effort: "medium", bucket: "codex", state: "completed", rotations: 0, createdAt: 1, updatedAt: 7,
    approvalPolicy: "never", sandbox: "workspaceWrite", delivery: {revision: 1, checks: report().findings.map(f => f.check), reports: [report()]}};
  const job: Job = {id: jobId, title: "Team claims", prompt: "Coordinate result", cwd: "/workspace", mode: "cli",
    model: "test-model", effort: "medium", bucket: "codex", state: "running", rotations: 0, createdAt: 1, updatedAt: 7,
    approvalPolicy: "never", sandbox: "workspaceWrite", teamExecution: state, subagentTeam: {version: 1, sequence: 0,
    agents: [{id: "child", requestId: "run", fingerprint: "native", name: "Worker", status: "completed", resume: false,
      teamTask: {taskId: "a", revision: 1, attemptId: "attempt"}, job: child}], messages: []}};
  const verifyFiles = vi.fn<typeof verifyDelivery>(async () => report());
  const adapter = createTeamClaimsAdapter({job, now: () => 10, verifyFiles});
  const input = {requestId: "claim", expectedVersion: state.revision, taskId: "a", revision: 1, attemptId: "attempt",
    conditions: [{conditionId: "check", evidence: [{kind: "artifact", id: "output"}]}], artifacts: [reference]};
  return {state, job, child, attempt, reference, adapter, input, verifyFiles};
}
async function inputConsumer(f: ReturnType<typeof fixture>, id: string, inputs: TeamReference[] = [], dependsOn: TeamDependency[] = []) {
  applyTeamPlan(f.state, {requestId: `plan-${id}`, expectedVersion: f.state.revision, tasks: [{id, revision: 1,
    objective: `Consume exact references for ${id}`, inputs, dependsOn, scope: {mode: "read", paths: []},
    conditions: [{id: "manual", kind: "manual", text: "Explicit consumer decision after source validation"}]}]}, 11);
  const {attempt} = requestTeamAttempt(f.state, {requestId: `run-${id}`, expectedVersion: f.state.revision, taskId: id,
    revision: 1, attemptId: `attempt-${id}`, admissionId: `admit-${id}`}, 12);
  updateTeamAttempt(f.state, {taskId: id, revision: 1, attemptId: attempt.id}, {process: "exited", status: "produced", agentId: `agent-${id}`}, 13);
  const claim = await f.adapter.submit(f.state, {requestId: `claim-${id}`, expectedVersion: f.state.revision,
    taskId: id, revision: 1, attemptId: attempt.id, conditions: [{conditionId: "manual", evidence: [{kind: "manual", id: "user-decision"}]}], artifacts: [], decision: "accept"}, "user");
  return {claim, task: () => f.state.tasks.find(task => task.id === id)!};
}
function verification() {
  const stream = {bytes: 0, sha256: hash, head: "", tail: "", truncated: false};
  return verificationRecordSchema.parse({version: 1, id: verificationId, previewId: reportId, requestFingerprint: hash,
    recipe: {name: "Check result", executable: "C:\\test.exe", args: [], cwd: "C:\\work", expectedExitCode: 0, timeoutMs: 1000, sourcePaths: ["result.txt"]},
    association: {workId: reportId, team: {jobId, taskId: "a", revision: 1, attemptId: "attempt"}},
    executableSha256: hash, executableBytes: 4, source: {fingerprint: hash, observedAt: 8, files: [{path: "result.txt", bytes: 4, sha256: hash}]},
    sourceAfter: {status: "current", fingerprint: hash}, status: "passed", createdAt: 8, startedAt: 8, finishedAt: 9,
    exitCode: 0, timedOut: false, cancelled: false, outputComplete: true, stdout: stream, stderr: stream, evidenceSha256: hash});
}

describe("team claims resolve existing evidence", () => {
  it("accepts matching child delivery plus fresh files and preserves native outcome", async () => {
    const f = fixture(); const native = f.attempt.nativeOutcome;
    const claim = await f.adapter.submit(f.state, f.input, "agent");
    expect(claim.status).toBe("accepted"); expect(f.state.tasks[0].acceptances).toHaveLength(1);
    expect(f.state.tasks[0].acceptances[0].claimId).toBe(claim.id);
    expect(f.state.tasks[0].state).toBe("accepted"); expect(f.attempt.nativeOutcome).toBe(native);
    expect(f.verifyFiles).toHaveBeenCalled();
    expect(claim.artifacts[0].fingerprint).toBe(hash);
  });
  it("replays persisted claim receipt without repeating evidence checks", async () => {
    const f = fixture(); const claim = await f.adapter.submit(f.state, f.input, "agent");
    const calls = f.verifyFiles.mock.calls.length, version = f.state.revision;
    const loaded = JSON.parse(JSON.stringify(f.state));
    const replay = await f.adapter.submit(loaded, f.input, "agent");
    expect(replay.id).toBe(claim.id); expect(loaded.revision).toBe(version);
    expect(loaded.tasks[0].claims).toHaveLength(1); expect(f.verifyFiles).toHaveBeenCalledTimes(calls);
    await expect(f.adapter.submit(loaded, {...f.input, decision: "accept"}, "user")).rejects.toThrow();
  });
  it("does not accept root delivery as child provenance", async () => {
    const f = fixture(); f.job.delivery = f.child.delivery; f.child.delivery = undefined;
    const claim = await f.adapter.submit(f.state, f.input, "agent");
    expect(claim.status).toBe("rejected"); expect(f.state.tasks[0].acceptances).toHaveLength(0);
    expect(claim.gaps.some(gap => gap.code === "unverified_artifact")).toBe(true);
  });
  it("does not accept foreign artifact identity or agent manual decisions", async () => {
    const f = fixture();
    await expect(f.adapter.submit(f.state, {...f.input, artifacts: [{...f.reference, attemptId: "other"}]}, "agent")).rejects.toThrow();
    await expect(f.adapter.submit(f.state, {...f.input, decision: "accept"}, "agent")).rejects.toThrow();
    const manual = fixture("manual");
    const input = {...manual.input, conditions: [{conditionId: "check", evidence: [{kind: "manual", id: "review"}]}], decision: "accept"};
    await expect(manual.adapter.submit(manual.state, input, "agent")).rejects.toThrow();
    expect((await manual.adapter.submit(manual.state, input, "user")).status).toBe("accepted");
    expect(manual.state.tasks[0].acceptances[0].acceptedBy).toBe("user");
  });
  it("rejects file drift even when the old durable report says passed", async () => {
    const f = fixture(); f.verifyFiles.mockImplementation(async () => ({...report(changedHash), status: "failed", findings: [{...report(changedHash).findings[0], status: "failed", code: "hashMismatch"}]}));
    const claim = await f.adapter.submit(f.state, f.input, "agent");
    expect(claim.status).toBe("rejected"); expect(claim.gaps.some(gap => gap.code === "changed_file")).toBe(true);
    expect(f.state.tasks[0].acceptances).toHaveLength(0);
  });
  it("requires actual exact-attempt verification with current sources and executable", async () => {
    const f = fixture("verification"), record = verification();
    const compare = vi.fn(async () => ({id: verificationId, checkedAt: 10, status: "current" as const, before: hash, after: hash, changedPaths: [], associationCurrent: true, executableCurrent: true}));
    const detail = vi.fn(async () => record);
    const adapter = createTeamClaimsAdapter({job: f.job, now: () => 10, verifyFiles: f.verifyFiles, verification: {detail, compare}});
    const input = {...f.input, conditions: [{conditionId: "check", evidence: [{kind: "verification", id: verificationId, fingerprint: hash}]}]};
    record.association!.team!.attemptId = "other";
    expect((await adapter.submit(f.state, input, "agent")).status).toBe("rejected");
    record.association!.team!.attemptId = "attempt";
    expect((await adapter.submit(f.state, {...input, requestId: "claim-current", expectedVersion: f.state.revision}, "agent")).status).toBe("accepted");
    expect(compare).toHaveBeenCalledTimes(1);
  });
  it("invalidates claims on changed evidence and yields precise editable repair data", async () => {
    const f = fixture(); await f.adapter.submit(f.state, f.input, "agent");
    const before = f.state.revision;
    f.verifyFiles.mockImplementation(async () => ({...report(changedHash), status: "failed", findings: [{...report(changedHash).findings[0], status: "failed", code: "hashMismatch"}]}));
    await f.adapter.recheck(f.state);
    expect(f.state.tasks[0].claims[0].status).toBe("stale");
    expect(f.state.tasks[0].acceptances[0].staleAt).toBe(10); expect(f.state.revision).toBe(before + 1);
    const snapshot = structuredClone(f.state);
    const repair = await f.adapter.repair(f.state, {taskId: "a", revision: 1, expectedVersion: f.state.revision});
    expect(repair.id).not.toBe("a"); expect(repair.objective).toContain("hashMismatch");
    expect(repair.dependsOn.some(dep => dep.taskId === "a")).toBe(false);
    expect(repair).toHaveProperty("repairOf.taskId", "a"); expect(repair.inputs).toEqual(f.attempt.contract.inputs); expect(f.state).toEqual(snapshot);
  });
  it("rechecks a pre-exit claim after actual produced exit without another approval", async () => {
    const f = fixture();
    // Model the durable pre-exit snapshot, not a fake verifier outcome.
    f.attempt.status = "running"; f.attempt.process = "running"; f.attempt.scopeHeld = true;
    f.attempt.exitConfirmedAt = undefined; f.attempt.finishedAt = undefined; f.attempt.artifacts = [];
    const claim = await f.adapter.submit(f.state, f.input, "agent");
    expect(claim.status).toBe("rejected"); expect(claim.gaps.some(gap => gap.code === "process_unconfirmed")).toBe(true);
    updateTeamAttempt(f.state, {taskId: "a", revision: 1, attemptId: "attempt"}, {status: "produced", process: "exited", artifacts: [f.reference]}, 11);
    await f.adapter.recheck(f.state);
    expect(f.state.tasks[0].claims[0].status).toBe("accepted"); expect(f.state.tasks[0].acceptances).toHaveLength(1);
    const version = f.state.revision;
    await f.adapter.recheck(f.state);
    expect(f.state.tasks[0].acceptances).toHaveLength(1); expect(f.state.revision).toBe(version);
  });
  it("accepts an autonomous independent read-only reviewer and targets stale downstream claims", async () => {
    const f = fixture(); await f.adapter.submit(f.state, f.input, "agent");
    applyTeamPlan(f.state, {requestId: "review-plan", expectedVersion: f.state.revision, tasks: [
      {id: "reviewer", revision: 1, objective: "Review the result", scope: {mode: "read", paths: [{path: "result.txt", kind: "file"}]},
        dependsOn: [{taskId: "a"}], artifacts: [{id: "review-report", kind: "report", description: "Review findings", required: true}],
        conditions: [{id: "review", kind: "review", text: "Independent reviewer checks current result"}]},
      {id: "unrelated", revision: 1, objective: "Unrelated pending work"},
    ]}, 11);
    requestTeamAttempt(f.state, {requestId: "review-run", expectedVersion: f.state.revision, taskId: "reviewer", revision: 1, attemptId: "review-attempt", admissionId: "review-admit"}, 12);
    const message = {id: 8, agentId: "review-child", name: "Reviewer", kind: "result" as const, text: "Reviewed result and recorded findings", at: 14};
    f.job.subagentTeam!.messages.push(message);
    const reference = {kind: "report" as const, id: "review-report", taskId: "reviewer", revision: 1, attemptId: "review-attempt", fingerprint: teamReportFingerprint(message)};
    updateTeamAttempt(f.state, {taskId: "reviewer", revision: 1, attemptId: "review-attempt"}, {status: "produced", process: "exited", agentId: "review-child", reportMessageId: 8, artifacts: [reference]}, 15);
    const review = await f.adapter.submit(f.state, {requestId: "review-claim", expectedVersion: f.state.revision, taskId: "reviewer", revision: 1, attemptId: "review-attempt",
      conditions: [{conditionId: "review", evidence: [{kind: "report", id: "review-report"}]}], artifacts: [reference]}, "agent");
    expect(review.status).toBe("accepted"); expect(f.state.tasks[1].acceptances[0].acceptedBy).toBe("evidence");
    const acceptanceId = f.state.tasks[1].acceptances[0].id, acceptedVersion = f.state.revision;
    f.job.subagentTeam!.messages.find(item => item.id === 8)!.deliveredAt = 17;
    await f.adapter.recheck(f.state);
    expect(teamReportFingerprint(f.job.subagentTeam!.messages.find(item => item.id === 8)!)).toBe(reference.fingerprint);
    expect(f.state.tasks[1].claims[0].status).toBe("accepted"); expect(f.state.tasks[1].acceptances[0].id).toBe(acceptanceId);
    expect(f.state.tasks[1].acceptances[0].staleAt).toBeUndefined(); expect(f.state.revision).toBe(acceptedVersion);
    const unrelated = structuredClone(f.state.tasks[2]);
    f.verifyFiles.mockImplementation(async () => ({...report(changedHash), status: "failed", findings: [{...report(changedHash).findings[0], status: "failed", code: "hashMismatch"}]}));
    await f.adapter.recheck(f.state);
    expect(f.state.tasks[0].claims[0].status).toBe("stale"); expect(f.state.tasks[1].claims[0].status).toBe("stale");
    expect(f.state.tasks[1].acceptances[0].staleAt).toBeDefined(); expect(f.state.tasks[2]).toEqual(unrelated);
  });
  it("verifies a valid file when its contract description exceeds the delivery-label limit", async () => {
    const f = fixture("artifact", "A detailed artifact description. ".repeat(20));
    const cwd = await fs.mkdtemp(path.join(tmpdir(), "relay-claim-long-description-"));
    try {
      const content = "A real current artifact for the long-description regression";
      const fingerprint = createHash("sha256").update(content).digest("hex");
      await fs.writeFile(path.join(cwd, "result.txt"), content, "utf8");
      f.job.cwd = cwd; f.child.cwd = cwd; f.reference.fingerprint = fingerprint;
      f.attempt.artifacts[0].fingerprint = fingerprint;
      f.child.delivery!.reports[0].findings[0].sha256 = fingerprint;
      const adapter = createTeamClaimsAdapter({job: f.job, now: () => 10});
      const claim = await adapter.submit(f.state, f.input, "agent");
      expect(f.attempt.contract.artifacts[0].description.length).toBeGreaterThan(200);
      expect(claim.status).toBe("accepted"); expect(claim.gaps).toEqual([]);
      expect(claim.artifacts[0].fingerprint).toBe(fingerprint); expect(f.state.tasks[0].acceptances).toHaveLength(1);
    } finally { await fs.rm(cwd, {recursive: true, force: true}); }
  });
  it("blocks a produced dependency when its file changes before any completion claim exists", async () => {
    const f = fixture();
    applyTeamPlan(f.state, {requestId: "consumer", expectedVersion: f.state.revision, tasks: [{id: "consumer", revision: 1,
      objective: "Read the producer output", dependsOn: [{taskId: "a", condition: "produced"}], scope: {mode: "read", paths: [{path: "result.txt", kind: "file"}]}}]}, 8);
    expect(f.state.tasks[0].claims).toHaveLength(0); expect(dependencyBlockers(f.state, "consumer")).toHaveLength(0);
    f.verifyFiles.mockImplementation(async () => ({...report(changedHash), status: "failed", findings: [{...report(changedHash).findings[0], status: "failed", code: "hashMismatch"}]}));
    await f.adapter.recheck(f.state);
    expect(f.state.tasks[0].claims).toHaveLength(0); expect(f.state.tasks[0].acceptances).toHaveLength(0);
    expect(f.state.tasks[0].blockers).toContainEqual(expect.objectContaining({code: "evidence", attemptId: "attempt"}));
    expect(dependencyBlockers(f.state, "consumer")).toHaveLength(1);
    expect(f.state.tasks[0].attempts).toHaveLength(1); expect(f.state.tasks[1].attempts).toHaveLength(0);
  });
  it("accepts required A's current finding despite missing optional B, but never calls the overall failed delivery passed", async () => {
    const f = fixture("artifact", "Result", true), delivery = f.child.delivery!;
    delivery.reports[0].status = "failed";
    delivery.reports[0].findings.push({check: {kind: "file", path: "optional.txt", label: "Optional output", minBytes: 0}, status: "failed", code: "missing"});
    delivery.checks = delivery.reports[0].findings.map(finding => finding.check);
    const requiredOnly = await f.adapter.submit(f.state, f.input, "agent");
    expect(requiredOnly.status).toBe("accepted"); expect(f.state.tasks[0].acceptances).toHaveLength(1);
    expect(delivery.reports[0].status).toBe("failed"); expect(requiredOnly.artifacts.map(ref => ref.id)).toEqual(["output"]);
    const wholeReport = await f.adapter.submit(f.state, {...f.input, requestId: "whole-delivery", expectedVersion: f.state.revision,
      conditions: [{conditionId: "check", evidence: [{kind: "delivery", id: reportId}]}]}, "agent");
    expect(wholeReport.status).toBe("rejected"); expect(wholeReport.gaps.some(gap => gap.code === "unverified_condition")).toBe(true);
  });
  it("keeps accepted A and accepted dependencies valid when unconsumed optional B changes, while a B input consumer becomes stale", async () => {
    const f = fixture("artifact", "Result", true);
    const optional: TeamReference = {...f.reference, id: "optional", path: "optional.txt"};
    f.attempt.artifacts.push(optional); f.child.delivery!.reports[0].findings.push({...report().findings[0], check: {kind: "file", path: "optional.txt", label: "Optional", minBytes: 0}});
    f.child.delivery!.checks = f.child.delivery!.reports[0].findings.map(finding => finding.check);
    expect((await f.adapter.submit(f.state, f.input, "agent")).status).toBe("accepted");
    const acceptedDependency = await inputConsumer(f, "accepted-dependent", [], [{taskId: "a", condition: "accepted"}]);
    const optionalConsumer = await inputConsumer(f, "optional-consumer", [optional]);
    const unrelated = await inputConsumer(f, "unrelated-input");
    expect(optionalConsumer.claim.status).toBe("accepted"); expect(acceptedDependency.claim.status).toBe("accepted");
    const parentAcceptance = f.state.tasks[0].acceptances[0].id, unrelatedBefore = structuredClone(unrelated.task());
    f.verifyFiles.mockImplementation(async (_cwd, checks) => checks.some(check => check.path === "optional.txt")
      ? {...report(changedHash), status: "failed", findings: [{...report(changedHash).findings[0], status: "failed", code: "hashMismatch"}]} : report());
    await f.adapter.recheck(f.state);
    expect(f.state.tasks[0].acceptances[0]).toMatchObject({id: parentAcceptance}); expect(f.state.tasks[0].acceptances[0].staleAt).toBeUndefined();
    expect(f.state.tasks[0].claims[0].status).toBe("accepted"); expect(acceptedDependency.task().claims[0].status).toBe("accepted");
    expect(optionalConsumer.task().claims[0].status).toBe("stale"); expect(optionalConsumer.task().claims[0].gaps.some(gap => gap.code === "upstream_stale")).toBe(true);
    expect(unrelated.task()).toEqual(unrelatedBefore);
  });
  it("validates exact artifact/report/evidence input references and invalidates only their consumers", async () => {
    const f = fixture(); await f.adapter.submit(f.state, f.input, "agent");
    const message = {id: 7, agentId: "child", name: "Worker", kind: "result" as const, text: "Source report content", at: 8};
    f.job.subagentTeam!.messages.push(message); f.state.tasks[0].attempts[0].reportMessageId = 7;
    const artifactConsumer = await inputConsumer(f, "artifact-input", [f.reference]);
    const reportConsumer = await inputConsumer(f, "report-input", [{kind: "report", id: "7", taskId: "a", revision: 1, attemptId: "attempt", fingerprint: teamReportFingerprint(message)}]);
    const evidenceConsumer = await inputConsumer(f, "evidence-input", [{kind: "evidence", id: "output", taskId: "a", revision: 1, attemptId: "attempt", fingerprint: hash}]);
    const unrelated = await inputConsumer(f, "unrelated-reference");
    for (const consumer of [artifactConsumer, reportConsumer, evidenceConsumer, unrelated]) expect(consumer.claim.status).toBe("accepted");
    message.text = "Changed source report under the same ID"; await f.adapter.recheck(f.state);
    expect(reportConsumer.task().claims[0].status).toBe("stale"); expect(artifactConsumer.task().claims[0].status).toBe("accepted");
    expect(evidenceConsumer.task().claims[0].status).toBe("accepted"); expect(f.state.tasks[0].acceptances[0].staleAt).toBeUndefined();
    f.verifyFiles.mockImplementation(async () => ({...report(changedHash), status: "failed", findings: [{...report(changedHash).findings[0], status: "failed", code: "hashMismatch"}]}));
    await f.adapter.recheck(f.state);
    expect(artifactConsumer.task().claims[0].status).toBe("stale"); expect(evidenceConsumer.task().claims[0].status).toBe("stale");
    expect(unrelated.task().claims[0].status).toBe("accepted"); expect(unrelated.task().acceptances[0].staleAt).toBeUndefined();
  });
  it("rejects forged source attempt/fingerprint bindings even for an explicit user condition", async () => {
    const f = fixture(); await f.adapter.submit(f.state, f.input, "agent");
    const references: TeamReference[] = [
      {...f.reference, attemptId: "foreign-attempt"}, {...f.reference, fingerprint: changedHash},
      {kind: "report", id: "999", taskId: "a", revision: 1, attemptId: "attempt", fingerprint: hash},
      {kind: "evidence", id: "output", taskId: "a", revision: 1, attemptId: "attempt", fingerprint: changedHash},
    ];
    for (let index = 0; index < references.length; index++) {
      const result = await inputConsumer(f, `forged-${index}`, [references[index]]);
      expect(result.claim.status).toBe("rejected"); expect(result.claim.gaps.some(gap => gap.code === "upstream_stale")).toBe(true);
      expect(result.task().acceptances).toHaveLength(0);
    }
  });
  it("rechecks raw fingerprinted file inputs and rejects raw files without a content identity", async () => {
    const f = fixture();
    const current = await inputConsumer(f, "raw-current", [{kind: "file", id: "raw-config", path: "config.json", fingerprint: hash}]);
    expect(current.claim.status).toBe("accepted");
    const unbound = await inputConsumer(f, "raw-unbound", [{kind: "file", id: "unbound", path: "config.json"}]);
    expect(unbound.claim.status).toBe("rejected"); expect(unbound.task().acceptances).toHaveLength(0);
    f.verifyFiles.mockImplementation(async (_cwd, checks) => checks.some(check => check.path === "config.json")
      ? {...report(changedHash), status: "failed", findings: [{...report(changedHash).findings[0], status: "failed", code: "hashMismatch"}]} : report());
    await f.adapter.recheck(f.state); expect(current.task().claims[0].status).toBe("stale");
    expect(current.task().claims[0].gaps).toContainEqual(expect.objectContaining({code: "upstream_stale", path: "config.json"}));
  });
  it("inherits the contract goal revision and rejects omission or override as a way around goal drift", async () => {
    const f = fixture("artifact", "Result", false, 7); let currentGoal = 7;
    const adapter = createTeamClaimsAdapter({job: f.job, now: () => 10, verifyFiles: f.verifyFiles, goalRevision: () => currentGoal});
    const claim = await adapter.submit(f.state, f.input, "agent");
    expect(claim.status).toBe("accepted"); expect(claim.goalRevision).toBe(7);
    currentGoal = 8; await adapter.recheck(f.state); expect(f.state.tasks[0].claims[0].status).toBe("stale");
    expect(f.state.tasks[0].acceptances[0].staleAt).toBeDefined();
    const other = fixture("artifact", "Result", false, 7);
    const drifted = createTeamClaimsAdapter({job: other.job, now: () => 10, verifyFiles: other.verifyFiles, goalRevision: () => 8});
    const omitted = await drifted.submit(other.state, other.input, "agent");
    expect(omitted.status).toBe("rejected"); expect(omitted.goalRevision).toBe(7);
    const overridden = await drifted.submit(other.state, {...other.input, requestId: "override-goal", expectedVersion: other.state.revision, goalRevision: 8}, "agent");
    expect(overridden.status).toBe("rejected"); expect(overridden.gaps).toContainEqual(expect.objectContaining({code: "stale_revision"}));
    expect(other.state.tasks[0].acceptances).toHaveLength(0);
  });
  it("recovers real accepted claims and rejects missing claims, receipts or mismatched acceptance evidence", async () => {
    const f = fixture(); await f.adapter.submit(f.state, f.input, "agent");
    expect(() => validateTeamState(f.state)).not.toThrow();
    const missing = structuredClone(f.state); missing.tasks[0].claims = [];
    expect(() => validateTeamState(missing)).toThrow();
    const wrongEvidence = structuredClone(f.state); wrongEvidence.tasks[0].acceptances[0].evidence[0].fingerprint = changedHash;
    expect(() => validateTeamState(wrongEvidence)).toThrow();
    const missingReceipt = structuredClone(f.state); missingReceipt.receipts = missingReceipt.receipts.filter(receipt => receipt.operation !== "claim");
    expect(() => validateTeamState(missingReceipt)).toThrow();
    recoverTeamState(f.state, 14); expect(f.state.tasks[0].state).toBe("accepted");
    expect(() => requestTeamAttempt(f.state, {requestId: "repeat-accepted", expectedVersion: f.state.revision,
      taskId: "a", revision: 1, attemptId: "repeat-attempt", admissionId: "repeat-admit"}, 15)).toThrow();
    expect(f.state.tasks[0].attempts).toHaveLength(1); expect(f.state.tasks[0].acceptances).toHaveLength(1);
  });
  it("does not change state on stale version or forged evidence fields", async () => {
    const f = fixture(), before = structuredClone(f.state);
    await expect(f.adapter.submit(f.state, {...f.input, expectedVersion: 0}, "agent")).rejects.toThrow();
    await expect(f.adapter.submit(f.state, {...f.input, passed: true}, "agent")).rejects.toThrow();
    expect(f.state).toEqual(before);
  });
  it("supports goal claims only through exact current acceptance references", async () => {
    const f = fixture(); await f.adapter.submit(f.state, f.input, "agent");
    const state = createGoalCompletionClaimsState(), acceptance = f.state.tasks[0].acceptances[0];
    const input = {requestId: "goal", expectedVersion: 0, goalRevision: 1, objective: "Deliver result",
      acceptances: [{taskId: "a", revision: 1, attemptId: "attempt", acceptanceId: acceptance.id}]};
    const claim = recordGoalCompletionClaim(state, f.state, input, 1, "agent", 11);
    expect(claim.status).toBe("supported"); expect(recordGoalCompletionClaim(state, f.state, input, 1, "agent", 12).id).toBe(claim.id);
    expect(state.claims).toHaveLength(1); expect(state.revision).toBe(1);
    acceptance.staleAt = 13; recheckGoalCompletionClaims(state, f.state, 1, 13);
    expect(state.claims[0].status).toBe("stale"); expect(state.revision).toBe(2);
    expect(teamFingerprint(f.attempt.contract)).toBe(teamFingerprint(f.state.tasks[0].revisions[0]));
  });
});
