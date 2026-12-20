import { describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Job } from "../src/shared/types";
import type { TeamReference } from "../src/shared/team-execution";
import { createTeamClaimsAdapter } from "../src/core/team-claims";
import { observeTeamDirectory } from "../src/core/team-artifacts";
import {
  applyTeamControl, applyTeamPlan, createTeamState, requestTeamAttempt,
  teamReportFingerprint, updateTeamAttempt, validateTeamState,
} from "../src/core/team-graph";

function fixture() {
  const state = createTeamState({id: "team", jobId: "job", now: 1});
  const job = {id: "job", cwd: "/workspace", teamExecution: state,
    subagentTeam: {version: 1, sequence: 0, agents: [], messages: []}} as unknown as Job;
  const adapter = createTeamClaimsAdapter({job, now: () => 100});
  const sourceContract = (revision: number) => ({id: "source", revision, objective: `Source revision ${revision}`,
    scope: {mode: "read", paths: []},
    artifacts: [{id: "source-report", kind: "report", description: "Persisted source report", required: true}]});
  applyTeamPlan(state, {requestId: "source-plan-1", expectedVersion: state.revision, tasks: [sourceContract(1)]}, 2);

  function produceSource(revision: number, attemptId: string) {
    const {attempt} = requestTeamAttempt(state, {requestId: `run-${attemptId}`, expectedVersion: state.revision,
      taskId: "source", revision, attemptId, admissionId: `admit-${attemptId}`}, 3);
    const message = {id: job.subagentTeam!.messages.length + 1, agentId: `agent-${attemptId}`, name: "Source",
      kind: "result" as const, text: `Report from ${attemptId}`, at: 4};
    job.subagentTeam!.messages.push(message);
    const reference: TeamReference = {kind: "report", id: "source-report", taskId: "source", revision,
      attemptId, fingerprint: teamReportFingerprint(message)};
    updateTeamAttempt(state, {taskId: "source", revision, attemptId}, {status: "produced", process: "exited",
      agentId: message.agentId, reportMessageId: message.id, artifacts: [reference]}, 5);
    return attempt;
  }

  async function consume(reference: TeamReference) {
    applyTeamPlan(state, {requestId: "consumer-plan", expectedVersion: state.revision, tasks: [{id: "consumer",
      revision: 1, objective: "Consume the exact source attempt", inputs: [reference], scope: {mode: "read", paths: []},
      conditions: [{id: "approval", kind: "manual", text: "Explicitly accept the consumer after source validation"}]}]}, 6);
    const {attempt} = requestTeamAttempt(state, {requestId: "consumer-run", expectedVersion: state.revision,
      taskId: "consumer", revision: 1, attemptId: "consumer-attempt", admissionId: "consumer-admit"}, 7);
    updateTeamAttempt(state, {taskId: "consumer", revision: 1, attemptId: attempt.id},
      {status: "produced", process: "exited"}, 8);
    return adapter.submit(state, {requestId: "consumer-claim", expectedVersion: state.revision,
      taskId: "consumer", revision: 1, attemptId: attempt.id, decision: "accept", artifacts: [],
      conditions: [{conditionId: "approval", evidence: [{kind: "manual", id: "user-decision"}]}]}, "user");
  }
  return {state, job, adapter, sourceContract, produceSource, consume};
}

describe("team claim source identity integration", () => {
  it("rejects a current-revision task reference bound to an attempt from an earlier revision", async () => {
    const f = fixture();
    f.produceSource(1, "source-v1");
    applyTeamPlan(f.state, {requestId: "source-plan-2", expectedVersion: f.state.revision,
      tasks: [f.sourceContract(2)]}, 6);
    f.produceSource(2, "source-v2");
    const claim = await f.consume({kind: "task", id: "source", taskId: "source", revision: 2, attemptId: "source-v1"});
    expect(claim.status).toBe("rejected");
    expect(claim.gaps).toContainEqual(expect.objectContaining({code: "upstream_stale"}));
    expect(f.state.tasks.find(task => task.id === "consumer")!.acceptances).toEqual([]);
    expect(() => validateTeamState(f.state)).not.toThrow();
  });

  it("retains a valid historical attempt reference within the same contract revision", async () => {
    const f = fixture();
    f.produceSource(1, "source-first");
    applyTeamControl(f.state, {requestId: "source-retry", expectedVersion: f.state.revision,
      action: "retry", taskId: "source", revision: 1}, 6);
    f.produceSource(1, "source-second");
    const claim = await f.consume({kind: "task", id: "source", taskId: "source", revision: 1, attemptId: "source-first"});
    expect(claim.status).toBe("accepted");
    await f.adapter.recheck(f.state);
    expect(f.state.tasks.find(task => task.id === "consumer")!.claims[0].status).toBe("accepted");
    expect(f.state.tasks[0].currentAttemptId).toBe("source-second");
    expect(f.state.tasks[0].attempts.map(attempt => attempt.id)).toEqual(["source-first", "source-second"]);
    expect(() => validateTeamState(f.state)).not.toThrow();
  });

  it("retains the produced report fingerprint when a claim omits its fingerprint", async () => {
    const f = fixture();
    f.produceSource(1, "source-first");
    f.job.subagentTeam!.messages[0].text = "Report changed after production";
    await f.adapter.recheck(f.state);
    expect(f.state.tasks[0].blockers).toContainEqual(expect.objectContaining({code: "evidence"}));
    const {fingerprint: _fingerprint, ...reference} = f.state.tasks[0].attempts[0].artifacts[0];
    const claim = await f.adapter.submit(f.state, {requestId: "source-claim", expectedVersion: f.state.revision,
      taskId: "source", revision: 1, attemptId: "source-first", artifacts: [reference], conditions: []}, "agent");
    expect(claim.status).toBe("rejected");
    expect(claim.gaps).toContainEqual(expect.objectContaining({code: "changed_file", artifactId: "source-report"}));
    expect(f.state.tasks[0].acceptances).toEqual([]);
  });

  it("retains the produced directory fingerprint when a claim omits its fingerprint", async () => {
    const cwd = await fs.mkdtemp(path.join(tmpdir(), "team-claims-directory-"));
    try {
      await fs.mkdir(path.join(cwd, "output"));
      await fs.writeFile(path.join(cwd, "output", "result.txt"), "original contents");
      const state = createTeamState({id: "team", jobId: "job", now: 1});
      const job = {id: "job", cwd, teamExecution: state} as Job;
      const adapter = createTeamClaimsAdapter({job, now: () => 100,
        workspace: {resolveArtifact: async () => observeTeamDirectory(cwd, "output")}});
      applyTeamPlan(state, {requestId: "plan", expectedVersion: state.revision, tasks: [{id: "directory", revision: 1,
        objective: "Produce a directory", artifacts: [{id: "output", kind: "directory", path: "output", description: "Output", required: true}]}]}, 2);
      requestTeamAttempt(state, {requestId: "run", expectedVersion: state.revision, taskId: "directory", revision: 1,
        attemptId: "directory-attempt", admissionId: "directory-admit"}, 3);
      const produced = await observeTeamDirectory(cwd, "output");
      expect(produced.status).toBe("current");
      const reference: TeamReference = {kind: "artifact", id: "output", path: "output", taskId: "directory", revision: 1,
        attemptId: "directory-attempt", fingerprint: produced.fingerprint};
      updateTeamAttempt(state, {taskId: "directory", revision: 1, attemptId: "directory-attempt"},
        {status: "produced", process: "exited", artifacts: [reference]}, 4);
      await fs.writeFile(path.join(cwd, "output", "result.txt"), "changed contents");
      await adapter.recheck(state);
      expect(state.tasks[0].blockers).toContainEqual(expect.objectContaining({code: "evidence"}));
      const {fingerprint: _fingerprint, ...unfingerprinted} = reference;
      const claim = await adapter.submit(state, {requestId: "claim", expectedVersion: state.revision,
        taskId: "directory", revision: 1, attemptId: "directory-attempt", artifacts: [unfingerprinted], conditions: []}, "agent");
      expect(claim.status).toBe("rejected");
      expect(claim.gaps).toContainEqual(expect.objectContaining({code: "changed_file", artifactId: "output"}));
      expect(state.tasks[0].acceptances).toEqual([]);
    } finally { await fs.rm(cwd, {recursive: true, force: true}); }
  });

  it("propagates upstream evidence invalidation through a produced attempt without a completion claim", async () => {
    const f = fixture();
    f.produceSource(1, "source-first");
    applyTeamPlan(f.state, {requestId: "middle-plan", expectedVersion: f.state.revision, tasks: [{id: "middle", revision: 1,
      objective: "Derive a report from the source", dependsOn: [{taskId: "source", condition: "produced"}],
      artifacts: [{id: "middle-report", kind: "report", description: "Intermediate output", required: true}]}]}, 6);
    requestTeamAttempt(f.state, {requestId: "middle-run", expectedVersion: f.state.revision, taskId: "middle", revision: 1,
      attemptId: "middle-attempt", admissionId: "middle-admit"}, 7);
    const message = {id: 2, agentId: "middle-agent", name: "Middle", kind: "result" as const, text: "Derived from the original source", at: 8};
    f.job.subagentTeam!.messages.push(message);
    updateTeamAttempt(f.state, {taskId: "middle", revision: 1, attemptId: "middle-attempt"}, {status: "produced", process: "exited",
      agentId: message.agentId, reportMessageId: message.id, artifacts: [{kind: "report", id: "middle-report", taskId: "middle",
        revision: 1, attemptId: "middle-attempt", fingerprint: teamReportFingerprint(message)}]}, 9);
    const claim = await f.consume({kind: "task", id: "middle", taskId: "middle", revision: 1, attemptId: "middle-attempt"});
    expect(claim.status).toBe("accepted");
    expect(f.state.tasks.find(task => task.id === "middle")!.claims).toEqual([]);
    f.job.subagentTeam!.messages[0].text = "Source changed after the intermediate result was produced";
    await f.adapter.recheck(f.state);
    expect(f.state.tasks.find(task => task.id === "middle")!.blockers).toContainEqual(expect.objectContaining({code: "evidence"}));
    expect(f.state.tasks.find(task => task.id === "consumer")!.claims[0].status).toBe("stale");
    expect(f.state.tasks.find(task => task.id === "consumer")!.acceptances[0].staleAt).toBeDefined();
    expect(() => validateTeamState(f.state)).not.toThrow();
  });
});
