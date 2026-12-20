import { afterEach, describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { ChatItem, Job } from "../src/shared/types";
import { buildContextContinuation, confirmContextContinuation, readContextContinuationSource } from "../src/core/context-continuation";
import { migrateTeamState, recoverTeamState, validateTeamState } from "../src/core/team-graph";
import { recoverTeamBudget, teamBudgetSummary } from "../src/core/team-budget";
import { findTeamScopeBlockers } from "../src/core/team-scope";
import { artifactTask, createScenarioHarness, FIVE_TEAM_SCENARIOS, type ScenarioHarness } from "./fixtures/team-execution-scenarios";

const fixtures: ScenarioHarness[] = [];
async function harness(options?: Parameters<typeof createScenarioHarness>[0]) { const fixture = await createScenarioHarness(options); fixtures.push(fixture); return fixture; }
afterEach(async () => { for (const fixture of fixtures.splice(0)) await fixture.dispose(); });
async function finishAndAccept(h: ScenarioHarness, id: string, text: string) {
  await h.acknowledge(id); const path = h.current(id).contract.artifacts.find(artifact => artifact.kind === "file")!.path!;
  await h.write(path, text); await h.usage(id, 20); await h.complete(id); await h.claim(id);
  expect(h.task(id).state).toBe("accepted");
}

describe("five combined durable team execution scenarios", () => {
  it("1: interface acceptance enables disjoint frontend/backend, while reviewer waits for real produced references", async () => {
    const h = await harness(); await h.plan(FIVE_TEAM_SCENARIOS.interfaceParallelReview);
    const initialVersion = h.state().revision, preview = await h.preview();
    expect(preview.executable).toEqual(["interface"]); expect(h.state().revision).toBe(initialVersion); expect(h.starts).toHaveLength(0);
    await h.admit(); expect(h.starts.map(attempt => attempt.taskId)).toEqual(["interface"]);
    await finishAndAccept(h, "interface", '{"route":"/v1/items"}');
    await h.admit(); expect(h.starts.map(attempt => attempt.taskId)).toEqual(["interface", "frontend", "backend"]);
    expect(h.current("frontend").upstream).toContainEqual(expect.objectContaining({taskId: "interface", revision: 1, attemptId: h.current("interface").id}));
    expect(h.current("frontend").scopeHeld).toBe(true); expect(h.current("backend").scopeHeld).toBe(true);
    await h.acknowledge("frontend"); await h.acknowledge("backend");
    // Native completed without the declared file is produced, but is not accepted and cannot satisfy a produced artifact edge.
    await h.complete("frontend"); await h.claim("frontend");
    expect(h.task("frontend").acceptances).toHaveLength(0); expect(h.current("frontend").artifacts).toHaveLength(0);
    await h.write("backend/handler.ts", "export const route = '/v1/items';"); await h.usage("backend", 30); await h.complete("backend");
    await h.admit(); expect(h.starts).toHaveLength(3); expect(h.task("review").attempts).toHaveLength(0);
    const failedAttempt = h.current("frontend").id;
    await h.service.control({requestId: "frontend-retry", expectedVersion: h.state().revision, action: "retry", taskId: "frontend", revision: 1});
    await h.admit(); await h.acknowledge("frontend"); await h.write("frontend/view.ts", "export const endpoint = '/v1/items';");
    await h.usage("frontend", 25); await h.complete("frontend");
    expect(h.task("frontend").attempts).toHaveLength(2); expect(h.task("frontend").attempts[0].id).toBe(failedAttempt);
    expect(h.task("frontend").acceptances).toHaveLength(0); // produced is an explicit weaker edge
    await h.admit(); expect(h.starts.map(attempt => attempt.taskId)).toEqual(["interface", "frontend", "backend", "frontend", "review"]);
    await h.acknowledge("review"); await h.usage("review", 10); await h.complete("review", {report: "Both implementations use /v1/items. Reviewed the exact upstream artifacts."});
    await h.claim("review"); expect(h.task("review").state).toBe("accepted");
    expect(h.current("review").upstream.filter(ref => ref.kind === "task").map(ref => ref.attemptId)).toEqual([h.current("frontend").id, h.current("backend").id]);
    expect(h.task("interface").attempts).toHaveLength(1); expect(h.state().budget!.entries).toHaveLength(5);
  });

  it("2: same-file writer waits for actual exit; a cancelled waiting writer stays cancelled after release", async () => {
    const h = await harness(); await h.plan(FIVE_TEAM_SCENARIOS.sharedFile); await h.admit(); await h.acknowledge("owner");
    expect(h.starts.map(attempt => attempt.taskId)).toEqual(["owner"]);
    const blockers = await findTeamScopeBlockers(h.cwd, h.task("waiter").revisions[0].scope, h.state().tasks.flatMap(task => task.attempts));
    expect(blockers[0]).toMatchObject({code: "scope_conflict", taskId: "owner", agentId: h.current("owner").agentId, attemptId: h.current("owner").id});
    expect(blockers[0].scope).toContain("shared.txt"); expect(blockers[0].conflictingScope).toContain("shared.txt");
    await h.complete("owner", {outcome: "interrupted", confirmed: false});
    expect(h.current("owner").process).toBe("exit_unknown"); expect(h.current("owner").scopeHeld).toBe(true);
    await h.admit(); expect(h.starts).toHaveLength(1); expect(teamBudgetSummary(h.state()).exitUnknown).toBe(1);
    await h.service.control({requestId: "cancel-waiter", expectedVersion: h.state().revision, action: "cancel", taskId: "waiter", revision: 1});
    const unknown = h.current("owner"); h.active.delete(unknown.agentId!); // controlled process probe now confirms no process
    await h.service.confirmRecovery(); await h.admit();
    expect(h.current("owner").scopeHeld).toBe(false); expect(h.task("waiter").state).toBe("cancelled");
    expect(h.task("waiter").attempts).toHaveLength(0); expect(h.starts).toHaveLength(1);
    // A distinct new task can now acquire the released path; this does not resurrect the cancelled task.
    await h.plan([artifactTask("after-exit", "shared.txt")]); await h.admit();
    expect(h.starts.map(attempt => attempt.taskId)).toEqual(["owner", "after-exit"]); expect(h.task("waiter").cancelledAt).toBeDefined();
  });

  it("3: platform switch preserves live children and budget, delivers baseline then content-aware deltas", async () => {
    const h = await harness(); await h.plan(FIVE_TEAM_SCENARIOS.platformSwitch); await h.admit();
    await h.acknowledge("left"); await h.acknowledge("right"); await h.usage("left", 12);
    const ids = h.starts.map(attempt => attempt.id), graphId = h.state().id;
    await h.service.mainStart("main-codex", "44444444-4444-4444-8444-444444444444"); await h.service.mainStarted("main-codex");
    h.job.tokenUsage = {totalTokens: 30, inputTokens: 30, outputTokens: 0, cachedInputTokens: 0}; await h.service.mainUsage("main-codex");
    const items: ChatItem[] = [{id: "constraint", role: "user", kind: "message", text: "Preserve existing files and do not repeat accepted work", at: h.now()}];
    const reports = [{id: 1, agentId: h.current("left").agentId!, name: "Left", kind: "progress" as const, text: "Left is running", at: h.now()}];
    const baseOptions = {job: h.job, items, reports, transcriptPath: `${h.cwd}/journal.jsonl`, now: h.now()};
    const base = buildContextContinuation({...baseOptions, target: {provider: "codex", runtimeHomeId: "codex-home", startupId: "codex-start"}});
    const confirmed = confirmContextContinuation(base.state, {jobId: h.job.id, conversationId: h.job.id, startupId: "codex-start", checkpointId: base.checkpointId!, nativeSessionId: "codex-thread", at: h.tick()});
    await h.service.mainEnd("main-codex", "platform-switch", true);
    h.job.provider = "gemini"; h.job.model = "scenario-gemini";
    await h.service.mainStart("main-gemini", "55555555-5555-4555-8555-555555555555"); await h.service.mainStarted("main-gemini");
    const ledger = structuredClone(h.state().budget);
    expect(ledger!.entries.find(entry => entry.attemptId === "main-codex")!.process).toBe("exited");
    expect(ledger!.entries.find(entry => entry.attemptId === "main-gemini")!.process).toBe("running");
    expect(teamBudgetSummary(h.state()).mainAttempts).toBe(2); expect(teamBudgetSummary(h.state()).reportedTokens).toBe(42);
    const switched = buildContextContinuation({...baseOptions, state: confirmed, now: h.now(), target: {provider: "gemini", runtimeHomeId: "gemini-home", startupId: "gemini-start"}});
    expect(switched.mode).toBe("baseline"); expect(switched.prompt).toContain("Preserve existing files");
    expect(() => confirmContextContinuation(switched.state, {jobId: h.job.id, conversationId: h.job.id, startupId: "codex-start", checkpointId: base.checkpointId!, nativeSessionId: "wrong", at: h.tick()})).toThrow();
    const gemini = confirmContextContinuation(switched.state, {jobId: h.job.id, conversationId: h.job.id, startupId: "gemini-start", checkpointId: switched.checkpointId!, nativeSessionId: "gemini-thread", at: h.tick()});
    expect(gemini.confirmed!.reportWatermark).toBe(1);
    reports[0] = {...reports[0], text: "Corrected report under the same ID"}; items[0] = {...items[0], text: "Revised constraint under the same ID"};
    const delta = buildContextContinuation({...baseOptions, items, reports, state: gemini, now: h.now(), target: {provider: "gemini", runtimeHomeId: "gemini-home", startupId: "gemini-resume", nativeSessionId: "gemini-thread"}});
    expect(delta.mode).toBe("delta"); expect(delta.prompt).toContain("Corrected report under the same ID"); expect(delta.prompt).toContain("Revised constraint under the same ID");
    expect(delta.state.generated!.fingerprints["reports:1"]).not.toBe(gemini.confirmed!.fingerprints["reports:1"]);
    const longReports = [{...reports[0], id: 2, text: "Long child evidence ".repeat(1000)}];
    const bounded = buildContextContinuation({...baseOptions, reports: longReports, state: gemini, maxChars: 2048, target: {provider: "gemini", runtimeHomeId: "gemini-home", startupId: "bounded", nativeSessionId: "gemini-thread"}});
    expect(bounded.omitted.some(item => item.id === "reports:2")).toBe(true); expect(bounded.state.generated!.fingerprints["reports:2"]).toBeUndefined(); expect(bounded.state.generated!.reportWatermark).toBe(1);
    const source = {...baseOptions, reports: longReports}; let page = readContextContinuationSource(source, {source: "reports", limit: 512});
    const firstCursor = page.nextCursor!; let text = page.records.map(record => record.text).join("");
    while (page.nextCursor) { page = readContextContinuationSource(source, {source: "reports", cursor: page.nextCursor, limit: 512}); text += page.records.map(record => record.text).join(""); }
    expect(text).toBe(readContextContinuationSource(source, {source: "reports", limit: 32000}).records[0].text);
    expect(page.records.at(-1)?.complete).toBe(true);
    expect(() => readContextContinuationSource({...source, reports: [{...longReports[0], text: "changed"}]}, {source: "reports", cursor: firstCursor})).toThrow();
    await h.admit(); expect(h.starts.map(attempt => attempt.id)).toEqual(ids); expect(h.state().id).toBe(graphId); expect(h.state().budget).toEqual(ledger);
    expect(h.state().tasks.flatMap(task => task.attempts).every(attempt => attempt.scopeHeld)).toBe(true);
  });

  it("4: changed accepted upstream invalidates referenced downstream only and proposes a precise read-only repair", async () => {
    const h = await harness(); await h.plan(FIVE_TEAM_SCENARIOS.targetedDrift); await h.admit();
    await finishAndAccept(h, "upstream", "upstream v1"); await finishAndAccept(h, "unrelated", "independent output");
    await h.admit(); await finishAndAccept(h, "dependent", "built using upstream v1");
    const accepted = structuredClone(h.task("upstream").acceptances[0]), unrelated = structuredClone(h.task("unrelated")), starts = h.starts.length;
    await h.write("upstream.txt", "upstream changed outside the accepted snapshot"); await h.service.recheck();
    expect(h.task("upstream").acceptances[0]).toMatchObject({id: accepted.id, attemptId: accepted.attemptId, staleAt: expect.any(Number)});
    expect(h.task("dependent").acceptances[0].staleAt).toBeDefined(); expect(h.task("unrelated")).toEqual(unrelated);
    const beforeRepair = structuredClone(h.state());
    const proposal = await h.service.repair({taskId: "upstream", revision: 1, expectedVersion: h.state().revision});
    expect(proposal.source).toMatchObject({taskId: "upstream", revision: 1, attemptId: accepted.attemptId});
    expect(proposal.source!.gaps.join(" ")).toMatch(/changed|hashMismatch/i); expect(proposal.contract.id).not.toBe("upstream");
    expect(proposal.contract.dependsOn.some(dep => dep.taskId === "upstream")).toBe(false); expect(h.state()).toEqual(beforeRepair);
    await h.admit(); expect(h.starts).toHaveLength(starts); expect(await h.readFile("unrelated.txt")).toBe("independent output");
    expect(await h.readFile("dependent.txt")).toBe("built using upstream v1"); expect(h.task("upstream").attempts).toHaveLength(1);
  });

  it("5: admission jointly respects slot/scope/budget and never crosses pause; settlement is idempotent", async () => {
    const h = await harness({maxAgents: 2}); await h.plan(FIVE_TEAM_SCENARIOS.jointAdmission);
    await h.service.budget({requestId: "budget", expectedVersion: h.state().revision, rules: {enabled: true, capacity: 2, maxAttempts: 8, maxReportedTokens: 250, unknownTokens: "allow"}});
    const preview = await h.preview(); expect(preview.executable).toEqual(["one", "two"]);
    expect(preview.waiting.find(row => row.taskId === "same")!.reasons.some(reason => reason.code === "scope_conflict")).toBe(true);
    expect(preview.waiting.find(row => row.taskId === "three")!.reasons.some(reason => reason.code === "agent_limit" || reason.code === "budget")).toBe(true);
    await h.admit(); expect(h.starts.map(attempt => attempt.taskId)).toEqual(["one", "two"]);
    await h.acknowledge("one"); await h.acknowledge("two");
    expect(h.projectReservations.size).toBe(2); expect(h.projectStarts.size).toBe(2); expect(teamBudgetSummary(h.state()).exposureTokens).toBe(200);
    await h.service.control({requestId: "pause", expectedVersion: h.state().revision, action: "pause"});
    await h.write("one.txt", "one complete"); await h.usage("one", 20); await h.complete("one");
    const settled = structuredClone(h.state().budget); await h.complete("one"); expect(h.state().budget).toEqual(settled);
    await h.admit(); expect(h.starts).toHaveLength(2); expect(h.projectSettlements.size).toBe(1);
    h.setProjectClosed(true); await h.service.control({requestId: "continue", expectedVersion: h.state().revision, action: "continue"}); await h.admit();
    expect(h.starts).toHaveLength(2); expect((await h.preview()).waiting.some(row => row.reasons.some(reason => reason.code === "budget"))).toBe(true);
    h.setProjectClosed(false); await h.admit(); expect(h.starts).toHaveLength(3); expect(h.starts[2].taskId).toBe("same");
    expect(new Set(h.state().budget!.entries.map(entry => entry.admissionId)).size).toBe(3); expect(h.task("three").attempts).toHaveLength(0);
    expect(teamBudgetSummary(h.state()).reportedTokens).toBe(20); expect(teamBudgetSummary(h.state()).exposureTokens).toBe(220);
  });
});

describe("combined transaction and replay boundaries", () => {
  it("dispatches a maximum-length task ID with bounded stable request identity", async () => {
    const h = await harness(), id = "t".repeat(120);
    const contract = artifactTask(id, "long-id.txt", {
      artifacts: [{id: "output", kind: "file", path: "long-id.txt", description: "Long ID output", required: true}],
      conditions: [{id: "check", kind: "artifact", text: "Check output", artifactIds: ["output"]}],
    });
    await h.plan([contract]); await h.admit(); await h.admit();
    expect(h.starts).toHaveLength(1); expect(h.starts[0].taskId).toBe(id); expect(h.starts[0].requestId.length).toBeLessThanOrEqual(120);
    expect(h.task(id).attempts).toHaveLength(1); expect(h.state().receipts.filter(receipt => receipt.operation === "attempt")).toHaveLength(1);
    expect(h.state().budget!.entries).toHaveLength(1);
  });
  it("refreshes upstream evidence during claim submission without requiring a separate recheck", async () => {
    const h = await harness(); await h.plan(FIVE_TEAM_SCENARIOS.targetedDrift); await h.admit();
    await finishAndAccept(h, "upstream", "accepted upstream snapshot"); await h.admit(); await h.acknowledge("dependent");
    await h.write("dependent.txt", "derived from original upstream"); await h.usage("dependent", 15); await h.complete("dependent");
    expect(h.task("upstream").acceptances[0].staleAt).toBeUndefined(); expect(h.task("dependent").claims).toHaveLength(0);
    await h.write("upstream.txt", "changed just before direct claim submission");
    const version = h.state().revision;
    await expect(h.claim("dependent", "direct-freshness-claim")).rejects.toThrow("Stale team version");
    expect(h.task("dependent").acceptances).toHaveLength(0); expect(h.task("dependent").claims).toHaveLength(0);
    expect(h.task("upstream").acceptances[0].staleAt).toBeDefined(); expect(h.state().revision).toBeGreaterThan(version);
    expect(h.state().receipts.some(receipt => receipt.requestId === "direct-freshness-claim")).toBe(false);
    const refreshedVersion = h.state().revision, claim = await h.claim("dependent", "direct-freshness-refreshed");
    expect(claim).toMatchObject({status: "rejected"}); expect(h.task("dependent").acceptances).toHaveLength(0);
    expect(h.task("dependent").claims).toHaveLength(1); expect(h.starts).toHaveLength(3);
    expect(h.state().receipts.find(receipt => receipt.requestId === "direct-freshness-refreshed")!.result?.expectedVersion).toBe(refreshedVersion);
  });
  it("records confirmed exit and releases the scope even when a declared file became a directory", async () => {
    const h = await harness(); await h.plan([artifactTask("shape", "output.txt")]); await h.write("output.txt", "original file");
    await h.admit(); await h.acknowledge("shape"); await h.usage("shape", 12);
    await fs.rm(path.join(h.cwd, "output.txt")); await fs.mkdir(path.join(h.cwd, "output.txt"));
    await h.complete("shape");
    expect(h.current("shape")).toMatchObject({process: "exited", scopeHeld: false, observationPending: false, observation: {status: "unverified"}});
    expect(h.current("shape").exitConfirmedAt).toBeDefined(); expect(h.current("shape").artifacts).toHaveLength(0);
    expect(h.current("shape").manifest!.unverifiable.join(" ")).toMatch(/observation unavailable|path kind/i);
    expect(h.child("shape").delivery!.reports.at(-1)!.findings[0]).toMatchObject({status: "failed", code: "notFile"});
    expect(h.state().budget!.entries[0].process).toBe("exited"); expect(h.state().budget!.entries[0].reportedTokens).toBe(12);
    await h.claim("shape"); expect(h.task("shape").acceptances).toHaveLength(0); expect(h.starts).toHaveLength(1);
    expect(h.active.size).toBe(0);
  });
  it("accounts for a free-text legacy child without adding a structured graph task", async () => {
    const h = await harness(); await h.plan([artifactTask("structured", "structured.txt")]);
    const legacy: Job = {...h.job, id: "66666666-6666-4666-8666-666666666666", title: "Legacy child", prompt: "Free-text delegated work",
      teamExecution: undefined, goalCompletion: undefined, subagentTeam: undefined, multiAgent: false,
      agentOrigin: {jobId: h.job.id, parentThreadId: "parent"}, tokenUsage: {totalTokens: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0}};
    const attemptId = "legacy-native", admissionId = "77777777-7777-4777-8777-777777777777";
    expect(await h.service.legacyStart(legacy, attemptId, admissionId)).toMatchObject({allowed: true, reasons: []});
    await h.service.legacyStarted(attemptId, legacy);
    legacy.tokenUsage = {totalTokens: 33, inputTokens: 33, outputTokens: 0, cachedInputTokens: 0};
    await h.service.legacyUsage(attemptId, legacy); await h.service.legacyEnd(attemptId, legacy, "completed", true);
    expect(h.state().tasks.map(task => task.id)).toEqual(["structured"]); expect(h.task("structured").attempts).toHaveLength(0); expect(h.starts).toHaveLength(0);
    expect(h.state().budget!.entries).toHaveLength(1);
    expect(h.state().budget!.entries[0]).toMatchObject({attemptId, admissionId, jobId: legacy.id, role: "child", process: "exited", reportedTokens: 33});
    expect(h.state().budget!.entries[0].taskId).toBeUndefined(); expect(teamBudgetSummary(h.state())).toMatchObject({childAttempts: 1, mainAttempts: 0, reportedTokens: 33, exposureTokens: 33});
    const settled = structuredClone(h.state().budget), revision = h.state().revision;
    await h.service.legacyEnd(attemptId, legacy, "completed", true);
    expect(h.state().budget).toEqual(settled); expect(h.state().revision).toBe(revision); expect(h.projectSettlements.size).toBe(1);
    await h.admit(); expect(h.starts).toHaveLength(1); expect(h.state().tasks).toHaveLength(1); expect(h.state().budget!.entries).toHaveLength(2);
  });
  it("persists admission before start, serializes duplicate dispatch, and keeps one durable attempt", async () => {
    const h = await harness(); await h.plan([artifactTask("single", "single.txt")]);
    const barrier = h.holdNextPersist(); h.enable();
    const first = h.service.dispatch(), second = h.service.dispatch();
    await barrier.entered; const beforeStart = h.starts.length, unpublishedAttempts = h.task("single").attempts.length;
    barrier.gate.resolve(undefined); await Promise.all([first, second]); h.disable();
    expect(beforeStart).toBe(0); expect(unpublishedAttempts).toBe(0); expect(h.starts).toHaveLength(1); expect(h.task("single").attempts).toHaveLength(1);
    expect(h.durable.some(snapshot => snapshot.teamExecution?.tasks[0].attempts.length === 1)).toBe(true);
    expect(h.state().budget!.entries).toHaveLength(1);
  });
  it("rolls back failed admission persistence and does not launch or leak a reservation", async () => {
    const h = await harness(); await h.plan([artifactTask("single", "single.txt")]);
    const before = structuredClone(h.state()); h.failNextPersist();
    await expect(h.admit()).rejects.toThrow("controlled durable write failure");
    expect(h.state()).toEqual(before); expect(h.starts).toHaveLength(0); expect(h.projectReservations.size).toBe(0);
    await h.admit(); expect(h.starts).toHaveLength(1); expect(h.task("single").attempts).toHaveLength(1);
  });
  it("rechecks stale previews and stale controls while replaying original plan receipts", async () => {
    const h = await harness(); const tasks = [artifactTask("single", "single.txt")];
    const command = {requestId: "stable-plan", expectedVersion: 0, tasks};
    await h.service.plan(command); const preview = await h.preview();
    await h.service.control({requestId: "cancel", expectedVersion: h.state().revision, action: "cancel", taskId: "single", revision: 1});
    await h.service.plan(command); expect(h.state().receipts.filter(receipt => receipt.requestId === "stable-plan")).toHaveLength(1);
    expect(preview.executable).toEqual(["single"]); await h.admit(); expect(h.starts).toHaveLength(0); expect(h.task("single").state).toBe("cancelled");
    await expect(h.service.control({requestId: "stale", expectedVersion: preview.version, action: "retry", taskId: "single", revision: 1})).rejects.toThrow();
    await expect(h.service.plan({...command, tasks: [artifactTask("single", "different.txt")]})).rejects.toThrow();
  });
  it("rejects graph cycles atomically and recovers unknown ownership without erasing old accepted work", async () => {
    const h = await harness(); expect(migrateTeamState(undefined)).toBeUndefined();
    await h.plan([artifactTask("done", "done.txt"), artifactTask("live", "live.txt")]); await h.admit();
    await finishAndAccept(h, "done", "durable accepted file"); await h.acknowledge("live");
    const before = structuredClone(h.state());
    await expect(h.service.plan({requestId: "cycle", expectedVersion: before.revision, tasks: [
      artifactTask("done", "done.txt", {revision: 2, dependsOn: [{taskId: "live", condition: "accepted"}]}),
      artifactTask("live", "live.txt", {revision: 2, dependsOn: [{taskId: "done", condition: "accepted"}]}),
    ]})).rejects.toThrow(); expect(h.state()).toEqual(before);
    const recovered = migrateTeamState(JSON.parse(JSON.stringify(h.state())))!; recoverTeamState(recovered, h.tick()); recoverTeamBudget(recovered);
    expect(recovered.tasks.find(task => task.id === "done")!.state).toBe("accepted");
    expect(recovered.tasks.find(task => task.id === "live")!.attempts[0]).toMatchObject({process: "exit_unknown", scopeHeld: true});
    expect(recovered.budget!.entries.find(entry => entry.taskId === "live")!.process).toBe("exit_unknown");
    expect(recovered.tasks.reduce((count, task) => count + task.attempts.length, 0)).toBe(2); expect(() => validateTeamState(recovered)).not.toThrow();
    expect(() => migrateTeamState({...recovered, version: 2})).toThrow();
    await h.admit(); expect(h.starts).toHaveLength(2); expect(h.task("done").attempts).toHaveLength(1);
  });
});
