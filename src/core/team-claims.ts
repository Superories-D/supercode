/** Resolves references to existing evidence. No test runner, command executor or evidence database. */
import type { Job } from "../shared/types";
import type { VerificationComparison, VerificationRecord } from "../shared/windows-verification";
import type { TeamAttempt, TeamExecutionState, TeamReference, TeamTask, TeamTaskContract } from "../shared/team-execution";
import {
  teamClaimInputSchema, teamRepairInputSchema, goalClaimInputSchema,
  type TeamCompletionClaim, type TeamClaimGap, type TeamEvidenceReference,
  type TeamEvidenceObservation, type GoalCompletionClaimsState,
} from "../shared/team-claims";
import { verifyDelivery } from "./delivery";
import { currentContract, refreshTeamState, teamAcceptanceId, teamFingerprint, teamReportFingerprint } from "./team-graph";

export interface TeamArtifactObservation {
  status: "current" | "changed" | "unverified" | "missing";
  /** Adapter must establish complete content coverage, including directory enumeration. */
  complete: boolean;
  fingerprint?: string;
  path?: string;
  message?: string;
}
export interface TeamClaimsOptions {
  job: Job;
  now?: () => number;
  goalRevision?: () => number | undefined;
  verification?: {
    /** Existing WindowsVerification.detail validates the durable record digest. */
    detail(id: string): Promise<VerificationRecord>;
    compare(id: string): Promise<VerificationComparison>;
  };
  workspace?: {
    resolveArtifact(input: {job: Job; task: TeamTask; attempt: TeamAttempt; artifactId: string; reference: TeamReference}): Promise<TeamArtifactObservation>;
  };
  /** Injectable existing safe file verifier; never accepts arbitrary executable commands. */
  verifyFiles?: typeof verifyDelivery;
}
const copy = <T>(value: T): T => structuredClone(value);
const pathKey = (path: string) => path.replaceAll("\\", "/").replace(/^\.\//, "");
const digest = /^[a-f0-9]{64}$/;
function taskById(state: TeamExecutionState, id: string) {
  const task = state.tasks.find(task => task.id === id);
  if (!task) throw Error(`Unknown team task ${id}`);
  return task;
}
function claimId(requestId: string) { return `claim:${teamFingerprint(requestId).slice(0, 40)}`; }
function boundReference(reference: TeamReference, task: TeamTask, attempt: TeamAttempt) {
  return reference.taskId === task.id && reference.revision === attempt.revision && reference.attemptId === attempt.id;
}
function upstreamGaps(state: TeamExecutionState, references: TeamReference[]): TeamClaimGap[] {
  return references.filter(ref => ref.kind === "task").flatMap(ref => {
    const upstream = state.tasks.find(task => task.id === ref.taskId);
    const attempt = upstream?.attempts.find(attempt => attempt.id === ref.attemptId);
    if (!ref.taskId || !ref.revision || !ref.attemptId || !upstream || upstream.currentRevision !== ref.revision || upstream.cancelledAt !== undefined ||
        !attempt || attempt.revision !== ref.revision || attempt.process !== "exited" || attempt.status !== "produced" || attempt.observationPending || upstream.blockers.some(blocker => blocker.code === "evidence" && (!blocker.attemptId || blocker.attemptId === attempt.id))) {
      return [{code: "upstream_stale" as const, message: `Referenced upstream ${ref.taskId} changed or is no longer produced`}];
    }
    return [];
  });
}

export function createTeamClaimsAdapter(options: TeamClaimsOptions) {
  const now = options.now || Date.now;
  const verifyFiles = options.verifyFiles || verifyDelivery;

  function childFor(task: TeamTask, attempt: TeamAttempt) {
    return options.job.subagentTeam?.agents.find(agent => agent.id === attempt.agentId &&
      agent.teamTask?.taskId === task.id && agent.teamTask.revision === attempt.revision &&
      agent.teamTask.attemptId === attempt.id)?.job;
  }

  async function artifactObservation(task: TeamTask, attempt: TeamAttempt, reference: TeamReference): Promise<TeamArtifactObservation> {
    const spec = attempt.contract.artifacts.find(spec => spec.id === reference.id);
    if (!spec || !boundReference(reference, task, attempt)) return {status: "unverified", complete: false, message: "Artifact reference does not identify this attempt"};
    const produced = attempt.artifacts.find(item => item.id === spec.id && boundReference(item, task, attempt));
    if (!produced || (reference.fingerprint && produced.fingerprint !== reference.fingerprint)) {
      return {status: "unverified", complete: false, message: "Artifact is not present in the attempt's produced references"};
    }
    const expectedFingerprint = reference.fingerprint || produced.fingerprint;
    if (spec.path && (pathKey(reference.path || "") !== pathKey(spec.path) || pathKey(produced.path || "") !== pathKey(spec.path))) {
      return {status: "unverified", complete: false, message: "Artifact path differs from the declared path"};
    }
    if (spec.kind === "file" && spec.path) {
      const child = childFor(task, attempt);
      const delivery = child?.delivery;
      const report = delivery?.reports.at(-1);
      const finding = report?.findings.find(finding => pathKey(finding.check.path) === pathKey(spec.path!) && finding.status === "passed" && finding.sha256);
      if (!child || !delivery || !report || report.revision !== delivery.revision ||
          report.finishedAt < attempt.createdAt || delivery.pendingCompletion || delivery.blockedCompletion || delivery.staleEvidence?.reportId === report.id || !finding?.sha256) {
        return {status: "unverified", complete: false, message: "No current delivery finding bound to this child attempt"};
      }
      const expected = expectedFingerprint || finding.sha256;
      if (finding.sha256 !== expected) return {status: "changed", complete: true, path: spec.path, fingerprint: finding.sha256, message: "Artifact fingerprint changed since production"};
      const checked = await verifyFiles(child.cwd, [{kind: "sha256", path: spec.path, label: spec.description.slice(0, 200), sha256: expected}], {revision: delivery.revision, source: "recovery"});
      const current = checked.findings[0];
      return {status: checked.status === "passed" && current?.sha256 === expected ? "current" : current?.code === "missing" ? "missing" : current?.code === "hashMismatch" ? "changed" : "unverified",
        complete: checked.status === "passed", fingerprint: current?.sha256, path: spec.path, message: current?.code || "Unable to verify file"};
    }
    if (spec.kind === "report") {
      const message = options.job.subagentTeam?.messages.find(message => String(message.id) === produced.id && message.agentId === attempt.agentId && message.kind === "result");
      // Artifact IDs usually differ from report-message IDs; explicit report refs may identify the actual message.
      const ref = attempt.artifacts.find(item => item.kind === "report" && item.id === reference.id);
      const reportMessage = message || (ref && options.job.subagentTeam?.messages.find(item => item.id === attempt.reportMessageId && item.agentId === attempt.agentId && item.kind === "result"));
      if (reportMessage) {
        const fingerprint = teamReportFingerprint(reportMessage);
        return {status: expectedFingerprint && expectedFingerprint !== fingerprint ? "changed" : "current", complete: true, fingerprint, message: "Persisted child report"};
      }
    }
    if (options.workspace) {
      const result = await options.workspace.resolveArtifact({job: options.job, task: copy(task), attempt: copy(attempt), artifactId: spec.id, reference: copy(reference)});
      if (result.complete && result.status === "current" && result.fingerprint && digest.test(result.fingerprint)) {
        if (expectedFingerprint && expectedFingerprint !== result.fingerprint) return {...result, status: "changed"};
        return result;
      }
      return {...result, status: result.status === "current" ? "unverified" : result.status};
    }
    return {status: "unverified", complete: false, message: "No complete current fingerprint for this artifact"};
  }

  function completionArtifacts(task: TeamTask, attempt: TeamAttempt): TeamReference[] {
    const accepted = task.claims.filter(claim => claim.attemptId === attempt.id && claim.status === "accepted");
    const ids = new Set([...attempt.contract.artifacts.filter(spec => spec.required).map(spec => spec.id),
      ...attempt.contract.conditions.flatMap(condition => condition.artifactIds || []), ...accepted.flatMap(claim => claim.artifacts.map(ref => ref.id))]);
    // Optional outputs that were not consumed by a condition or accepted claim
    // do not invalidate unrelated required outputs. Unclaimed output-only tasks
    // still need a current observable result for a produced dependency.
    return ids.size ? attempt.artifacts.filter(ref => ids.has(ref.id)) : accepted.length ? [] : attempt.artifacts;
  }

  async function inputGaps(state: TeamExecutionState, references: TeamReference[]): Promise<TeamClaimGap[]> {
    const gaps = upstreamGaps(state, references);
    for (const ref of references.filter(ref => ref.kind !== "task")) {
      const fail = (message: string) => gaps.push({code: "upstream_stale", artifactId: ref.kind === "artifact" ? ref.id : undefined,
        evidenceId: ref.kind === "evidence" ? ref.id : undefined, path: ref.path, message});
      try {
        if (!ref.taskId) {
          if (ref.kind !== "file" || !ref.path || !ref.fingerprint) { fail(`Input ${ref.id} has no verifiable source identity`); continue; }
          const checked = await verifyFiles(options.job.cwd, [{kind: "sha256", path: ref.path, label: ref.id.slice(0, 200), sha256: ref.fingerprint}], {revision: 1, source: "recovery"});
          if (checked.status !== "passed") fail(`Input file ${ref.path} changed or cannot be verified`);
          continue;
        }
        const parent = state.tasks.find(task => task.id === ref.taskId), source = parent?.attempts.find(attempt => attempt.id === ref.attemptId && attempt.revision === ref.revision);
        if (!parent || parent.currentRevision !== ref.revision || parent.cancelledAt !== undefined || !source ||
            source.process !== "exited" || source.status !== "produced" || source.observationPending) { fail(`Input ${ref.id} has a stale or incomplete source attempt`); continue; }
        if (ref.kind === "evidence") {
          const acceptance = parent.acceptances.find(row => row.attemptId === source.id && row.staleAt === undefined);
          const evidence = acceptance?.evidence.find(row => row.id === ref.id && (!ref.fingerprint || row.fingerprint === ref.fingerprint));
          if (!evidence?.fingerprint) fail(`Input evidence ${ref.id} is not a current accepted source reference`);
          else ref.fingerprint = evidence.fingerprint;
          continue;
        }
        const produced = source.artifacts.find(item => item.id === ref.id && (!ref.path || pathKey(item.path || "") === pathKey(ref.path)));
        if (produced) {
          const observation = await artifactObservation(parent, source, {...produced, fingerprint: ref.fingerprint || produced.fingerprint});
          if (observation.status !== "current" || !observation.complete) fail(`Input ${ref.id}: ${observation.message || observation.status}`);
          else ref.fingerprint = observation.fingerprint;
        } else if (ref.kind === "report") {
          const message = options.job.subagentTeam?.messages.find(message => message.id === source.reportMessageId &&
            String(message.id) === ref.id && message.agentId === source.agentId && message.kind === "result");
          const fingerprint = message && teamReportFingerprint(message);
          if (!fingerprint || ref.fingerprint && fingerprint !== ref.fingerprint) fail(`Input report ${ref.id} is missing or changed`);
          else ref.fingerprint = fingerprint;
        } else fail(`Input ${ref.id} is not a produced artifact of its exact source attempt`);
      } catch { fail(`Input ${ref.id} cannot currently be read or verified`); }
    }
    return gaps;
  }

  async function evidenceObservation(state: TeamExecutionState, task: TeamTask, attempt: TeamAttempt, evidence: TeamEvidenceReference,
    conditionId: string, actor: "agent" | "user", decision: "submit" | "accept"): Promise<TeamEvidenceObservation> {
    const base = {kind: evidence.kind, id: evidence.id, conditionId, artifactId: evidence.artifactId, path: evidence.path};
    const invalid = (message: string, status: "changed" | "unverified" = "unverified"): TeamEvidenceObservation => ({...base, status, message});
    const condition = attempt.contract.conditions.find(condition => condition.id === conditionId)!;
    if (evidence.kind === "manual") {
      if (actor !== "user" || decision !== "accept" || !["manual", "review"].includes(condition.kind)) return invalid("Only a user can explicitly accept a manual or review condition");
      return {...base, status: "verified", fingerprint: teamFingerprint({taskId: task.id, revision: attempt.revision, attemptId: attempt.id, conditionId, evidenceId: evidence.id}), message: "Explicit user decision"};
    }
    if (condition.kind === "manual") return invalid("This condition requires an explicit user decision");
    if (condition.kind === "review") {
      if (evidence.kind !== "report" || attempt.contract.scope.mode !== "read") return invalid("Review requires a persisted report from a read-only reviewer attempt");
      const report = options.job.subagentTeam?.messages.find(message => message.id === attempt.reportMessageId &&
        message.agentId === attempt.agentId && message.kind === "result");
      const reportRef = attempt.artifacts.find(ref => ref.kind === "report" && ref.id === evidence.id && boundReference(ref, task, attempt));
      if (!report || (String(report.id) !== evidence.id && !reportRef)) return invalid("Review report is not bound to this attempt");
      const upstream = attempt.upstream.filter(ref => ref.kind === "task" && ref.taskId && ref.attemptId);
      if (!upstream.length || !attempt.agentId) return invalid("Review has no concrete upstream attempt references");
      for (const ref of upstream) {
        const parent = state.tasks.find(item => item.id === ref.taskId);
        const source = parent?.attempts.find(item => item.id === ref.attemptId && item.revision === ref.revision);
        if (!parent || !source || parent.currentRevision !== ref.revision || parent.cancelledAt !== undefined ||
            source.process !== "exited" || source.status !== "produced" || !source.agentId || source.agentId === attempt.agentId ||
            !source.artifacts.length) return invalid("Review must reference current output from an independent worker");
        for (const artifact of completionArtifacts(parent, source)) {
          const observed = await artifactObservation(parent, source, artifact);
          if (observed.status !== "current" || !observed.complete) return invalid("Reviewed upstream artifacts are changed or unverified", observed.status === "changed" ? "changed" : "unverified");
        }
      }
      const fingerprint = teamReportFingerprint(report);
      if (evidence.fingerprint && evidence.fingerprint !== fingerprint) return invalid("Reviewer report changed", "changed");
      return {...base, status: "verified", fingerprint, message: "Independent read-only reviewer report with current upstream artifacts"};
    }
    if (evidence.kind === "verification") {
      if (!options.verification) return invalid("Verification service unavailable on this platform");
      const record = await options.verification.detail(evidence.id);
      const association = record.association?.team;
      if (!association || association.jobId !== options.job.id || association.taskId !== task.id ||
          association.revision !== attempt.revision || association.attemptId !== attempt.id) return invalid("Verification record is not associated with this exact attempt");
      if (record.id !== evidence.id || !record.evidenceSha256 || !digest.test(record.evidenceSha256) ||
          (evidence.fingerprint && evidence.fingerprint !== record.evidenceSha256)) return invalid("Verification record fingerprint differs", "changed");
      if (record.status !== "passed" || record.exitCode !== record.recipe.expectedExitCode || record.timedOut || record.cancelled ||
          !record.outputComplete || record.finishedAt === undefined || record.sourceAfter?.status !== "current") return invalid("Verification is incomplete, failed or source changed during execution");
      if (record.createdAt < attempt.createdAt) return invalid("Verification predates this attempt");
      for (const artifactId of condition.artifactIds || []) {
        const artifact = attempt.contract.artifacts.find(artifact => artifact.id === artifactId);
        const produced = attempt.artifacts.find(ref => ref.id === artifactId && boundReference(ref, task, attempt));
        const source = artifact?.path && record.source.files.find(file => pathKey(file.path) === pathKey(artifact.path!));
        if (!source || !produced?.fingerprint || source.sha256 !== produced.fingerprint) return invalid(`Verification source does not cover artifact ${artifactId}`);
      }
      const comparison = await options.verification.compare(record.id);
      if (comparison.id !== record.id || comparison.status !== "current" || comparison.associationCurrent !== true || comparison.executableCurrent !== true) return invalid("Verification evidence no longer describes current files", comparison.status === "changed" ? "changed" : "unverified");
      return {...base, status: "verified", fingerprint: record.evidenceSha256, message: "Existing verification record and sources are current"};
    }
    if (condition.kind === "verification") return invalid("A verification condition requires an existing verification record");
    if (evidence.kind === "artifact") {
      const artifactId = evidence.artifactId || evidence.id;
      if (evidence.id !== artifactId) return invalid("Artifact evidence identity differs from its artifact binding");
      if (condition.artifactIds?.length && !condition.artifactIds.includes(artifactId)) return invalid("Artifact is outside this condition");
      const reference = attempt.artifacts.find(ref => ref.id === artifactId);
      if (!reference) return invalid("Artifact is missing from this attempt");
      const result = await artifactObservation(task, attempt, {...reference, fingerprint: evidence.fingerprint || reference.fingerprint});
      return {...base, artifactId, path: result.path, fingerprint: result.fingerprint,
        status: result.status === "current" && result.complete ? "verified" : result.status === "changed" ? "changed" : "unverified", message: result.message || result.status};
    }
    const child = childFor(task, attempt), delivery = child?.delivery;
    const report = delivery?.reports.find(report => report.id === evidence.id);
    if (!child || !delivery || !report || delivery.reports.at(-1)?.id !== report.id || report.revision !== delivery.revision || report.status !== "passed" ||
        report.finishedAt < attempt.createdAt || delivery.pendingCompletion || delivery.blockedCompletion || delivery.staleEvidence?.reportId === report.id) return invalid("Delivery report is not current evidence for this child attempt");
    const fingerprint = teamFingerprint(report);
    if (evidence.fingerprint && evidence.fingerprint !== fingerprint) return invalid("Delivery report fingerprint changed", "changed");
    const artifactIds = condition.artifactIds || [];
    if (!artifactIds.length) return invalid("Delivery evidence needs declared condition artifact bindings");
    for (const artifactId of artifactIds) {
      const spec = attempt.contract.artifacts.find(spec => spec.id === artifactId);
      if (!spec?.path || !report.findings.some(f => pathKey(f.check.path) === pathKey(spec.path!) && f.status === "passed")) return invalid(`Delivery report does not cover ${artifactId}`);
    }
    const checks = report.findings.filter(finding => finding.status === "passed" && finding.sha256).map(finding => ({kind: "sha256" as const, path: finding.check.path, label: finding.check.label, sha256: finding.sha256!}));
    if (!checks.length || checks.length !== report.findings.length) return invalid("Delivery report lacks complete file fingerprints");
    const current = await verifyFiles(child.cwd, checks, {revision: delivery.revision, source: "recovery"});
    if (current.status !== "passed") return invalid("Delivery files have changed or cannot be verified", current.findings.some(f => f.code === "hashMismatch") ? "changed" : "unverified");
    return {...base, status: "verified", fingerprint, message: "Existing child delivery report and files are current"};
  }

  async function evaluate(state: TeamExecutionState, task: TeamTask, attempt: TeamAttempt, claim: TeamCompletionClaim) {
    const gaps: TeamClaimGap[] = [], observations: TeamEvidenceObservation[] = [];
    if (task.currentRevision !== claim.revision) gaps.push({code: "stale_revision", message: "Task contract changed"});
    if (attempt.contract.goalRevision !== undefined && claim.goalRevision !== attempt.contract.goalRevision) gaps.push({code: "stale_revision", message: "Claim does not preserve its contract's goal revision"});
    if (claim.goalRevision !== undefined && options.goalRevision?.() !== claim.goalRevision) gaps.push({code: "stale_revision", message: "Goal revision changed or cannot be verified"});
    if (task.cancelledAt !== undefined || attempt.status === "cancelled") gaps.push({code: "cancelled", message: "Task was cancelled"});
    if (attempt.process !== "exited" || attempt.status !== "produced" || attempt.observationPending) gaps.push({code: "process_unconfirmed", message: "Attempt has no confirmed produced result or artifact observation is pending"});
    if (task.currentAttemptId !== attempt.id) gaps.push({code: "stale_revision", message: "Claim is not for the current attempt"});
    if (!attempt.contract.conditions.length && !attempt.contract.artifacts.some(artifact => artifact.required)) gaps.push({code: "unverified_condition", message: "Contract needs an explicit acceptance condition or required artifact"});
    if (task.acceptances.some(acceptance => acceptance.attemptId === attempt.id && acceptance.staleAt !== undefined)) gaps.push({code: "stale_revision", message: "Prior acceptance is stale; retry or repair retains the acceptance history"});
    gaps.push(...await inputGaps(state, claim.upstream));
    for (const dependency of attempt.contract.dependsOn.filter(dependency => dependency.condition === "accepted")) {
      const ref = claim.upstream.find(ref => ref.kind === "task" && ref.taskId === dependency.taskId);
      const upstream = state.tasks.find(task => task.id === dependency.taskId);
      if (!ref || !upstream?.acceptances.some(acceptance => acceptance.attemptId === ref.attemptId && acceptance.revision === ref.revision && acceptance.staleAt === undefined)) {
        gaps.push({code: "upstream_stale", message: `Upstream acceptance ${dependency.taskId} is no longer current`});
      }
    }
    const referencedArtifacts = new Set([...claim.artifacts.map(ref => ref.id), ...attempt.contract.conditions.flatMap(condition => condition.artifactIds || [])]);
    for (const spec of attempt.contract.artifacts.filter(spec => spec.required || referencedArtifacts.has(spec.id))) {
      const ref = claim.artifacts.find(ref => ref.id === spec.id);
      if (!ref) { gaps.push({code: "missing_artifact", artifactId: spec.id, path: spec.path, message: `Missing required artifact ${spec.id}`}); continue; }
      let result: TeamArtifactObservation;
      try { result = await artifactObservation(task, attempt, ref); }
      catch { result = {status: "unverified", complete: false, message: "Artifact resolver unavailable"}; }
      observations.push({kind: "artifact", id: ref.id, artifactId: spec.id, path: result.path || spec.path, fingerprint: result.fingerprint,
        status: result.status === "current" && result.complete ? "verified" : result.status === "changed" ? "changed" : "unverified", message: result.message || result.status});
      if (result.status !== "current" || !result.complete) gaps.push({code: result.status === "changed" ? "changed_file" : result.status === "missing" ? "missing_artifact" : "unverified_artifact", artifactId: spec.id, path: spec.path, message: result.message || `Cannot verify ${spec.id}`});
      else ref.fingerprint = result.fingerprint;
    }
    for (const condition of attempt.contract.conditions) {
      const submitted = claim.conditions.find(item => item.conditionId === condition.id);
      if (!submitted?.evidence.length) { gaps.push({code: "missing_condition", conditionId: condition.id, message: `No evidence for condition ${condition.id}: ${condition.text}`}); continue; }
      const resolved: TeamEvidenceObservation[] = [];
      for (const evidence of submitted.evidence) {
        let observation: TeamEvidenceObservation;
        try { observation = await evidenceObservation(state, task, attempt, evidence, condition.id, claim.actor, claim.decision); }
        catch { observation = {kind: evidence.kind, id: evidence.id, conditionId: condition.id, status: "unverified", message: "Evidence could not be resolved or failed integrity verification"}; }
        resolved.push(observation); observations.push(observation);
        if (observation.status === "verified") evidence.fingerprint = observation.fingerprint;
      }
      if (resolved.some(observation => observation.status !== "verified")) gaps.push({code: "unverified_condition", conditionId: condition.id, message: `Condition ${condition.id} has unsupported or stale evidence`});
      for (const artifactId of condition.artifactIds || []) {
        const evidenceCoversArtifact = resolved.some(observation => observation.status === "verified" &&
          (observation.artifactId === artifactId || observation.kind === "delivery" || observation.kind === "report" || observation.kind === "verification" || observation.kind === "manual"));
        if (!evidenceCoversArtifact) gaps.push({code: "unverified_condition", conditionId: condition.id, artifactId, message: `Condition ${condition.id} does not cover artifact ${artifactId}`});
      }
    }
    return {gaps, observations};
  }

  function acceptClaim(task: TeamTask, attempt: TeamAttempt, claim: TeamCompletionClaim) {
    if (task.acceptances.some(acceptance => acceptance.attemptId === attempt.id)) return;
    task.acceptances.push({id: teamAcceptanceId(attempt.id), taskId: task.id, revision: attempt.revision,
      attemptId: attempt.id, claimId: claim.id, acceptedAt: now(), acceptedBy: claim.decision === "accept" ? "user" : "evidence",
      evidence: claim.observations.map(observation => ({kind: observation.kind === "artifact" ? "artifact" as const : "evidence" as const,
        id: observation.id, taskId: task.id, revision: task.currentRevision, attemptId: attempt.id, fingerprint: observation.fingerprint, path: observation.path}))});
  }

  async function submit(state: TeamExecutionState, raw: unknown, actor: "user" | "agent") {
    const input = teamClaimInputSchema.parse(raw), fingerprint = teamFingerprint({input, actor});
    const receipt = state.receipts.find(receipt => receipt.requestId === input.requestId);
    if (receipt) {
      if (receipt.operation !== "claim" || receipt.fingerprint !== fingerprint) throw Error("Request ID reused with different claim content");
      const previous = state.tasks.flatMap(task => task.claims).find(claim => claim.id === receipt.result?.claimId);
      if (!previous) throw Error("Claim receipt references missing history");
      return copy(previous);
    }
    if (state.revision !== input.expectedVersion) throw Error("Stale team version");
    const task = taskById(state, input.taskId);
    if (task.currentRevision !== input.revision) throw Error("Stale task revision");
    const attempt = task.attempts.find(attempt => attempt.id === input.attemptId && attempt.revision === input.revision);
    if (!attempt) throw Error("Unknown attempt identity");
    if (actor === "agent" && (input.decision === "accept" || input.conditions.some(condition => condition.evidence.some(evidence => evidence.kind === "manual")))) throw Error("Agents cannot submit user acceptance decisions");
    if (new Set(input.conditions.map(condition => condition.conditionId)).size !== input.conditions.length ||
        input.conditions.some(condition => !attempt.contract.conditions.some(spec => spec.id === condition.conditionId))) throw Error("Duplicate or unknown condition IDs");
    if (new Set(input.artifacts.map(artifact => artifact.id)).size !== input.artifacts.length ||
        input.artifacts.some(ref => !attempt.contract.artifacts.some(spec => spec.id === ref.id) || !boundReference(ref, task, attempt))) throw Error("Duplicate, unknown or foreign artifacts");
    const claim: TeamCompletionClaim = {id: claimId(input.requestId), requestId: input.requestId, fingerprint,
      taskId: task.id, revision: input.revision, attemptId: attempt.id, goalRevision: input.goalRevision ?? attempt.contract.goalRevision,
      actor, decision: input.decision, conditions: copy(input.conditions), artifacts: copy(input.artifacts), upstream: copy(attempt.upstream),
      observations: [], gaps: [], status: "rejected", createdAt: now(), checkedAt: now()};
    const result = await evaluate(state, task, attempt, claim);
    claim.gaps = result.gaps; claim.observations = result.observations;
    claim.status = result.gaps.length ? "rejected" : "accepted";
    task.claims.push(claim);
    if (claim.status === "accepted") acceptClaim(task, attempt, claim);
    task.updatedAt = now(); state.revision++; state.updatedAt = now();
    state.receipts.push({requestId: input.requestId, fingerprint, operation: "claim", taskId: task.id, attemptId: attempt.id,
      version: state.revision, result: {claimId: claim.id, expectedVersion: input.expectedVersion}});
    refreshTeamState(state);
    return copy(claim);
  }

  async function recheck(state: TeamExecutionState) {
    let changed = false;
    // Produced dependencies are real artifacts too, even before a claim is submitted.
    // Keep their original fingerprints and snapshot inputs. Cache output observations
    // while propagating upstream invalidation so an unclaimed intermediary cannot hide it.
    const artifactProblems = new Map<string, string[]>();
    const recheckProduced = async () => {
      let invalidated = false;
      for (const task of state.tasks) {
        const attempt = task.attempts.find(row => row.id === task.currentAttemptId);
        if (!attempt || attempt.revision !== task.currentRevision || attempt.process !== "exited" || attempt.status !== "produced" ||
            task.blockers.some(row => row.code === "evidence" && row.attemptId === attempt.id)) continue;
        let outputs = artifactProblems.get(attempt.id);
        if (!outputs) {
          outputs = [];
          for (const ref of completionArtifacts(task, attempt)) {
            let observation: TeamArtifactObservation;
            try { observation = await artifactObservation(task, attempt, ref); }
            catch { observation = {status: "unverified", complete: false, message: "Artifact resolver unavailable"}; }
            if (observation.status !== "current" || !observation.complete) outputs.push(observation.message || `Artifact ${ref.id} is no longer verifiable`);
          }
          artifactProblems.set(attempt.id, outputs);
        }
        const problems = [...outputs, ...(await inputGaps(state, attempt.upstream)).map(gap => gap.message)];
        if (problems.length) {
          task.blockers.push({code: "evidence", message: problems.join("; "), attemptId: attempt.id, action: "repair"});
          task.staleReason = problems.join("; "); task.updatedAt = now(); changed = true; invalidated = true;
        }
      }
      return invalidated;
    };
    await recheckProduced();
    // A worker may submit before its final exit callback. Revisit only this pending class,
    // never resurrect stale acceptances or arbitrary rejected evidence claims.
    for (const task of state.tasks) for (const claim of task.claims.filter(claim => claim.status === "rejected" &&
      claim.gaps.some(gap => gap.code === "process_unconfirmed"))) {
      const attempt = task.attempts.find(attempt => attempt.id === claim.attemptId && attempt.revision === claim.revision);
      if (!attempt || task.currentRevision !== claim.revision || task.currentAttemptId !== attempt.id || attempt.process !== "exited" || attempt.status !== "produced" || attempt.observationPending) continue;
      const candidate = copy(claim), result = await evaluate(state, task, attempt, candidate);
      candidate.gaps = result.gaps; candidate.observations = result.observations; candidate.checkedAt = now();
      candidate.status = result.gaps.length ? "rejected" : "accepted";
      Object.assign(claim, candidate);
      if (claim.status === "accepted") acceptClaim(task, attempt, claim);
      task.updatedAt = now(); changed = true;
    }
    // At most one pass per task is needed per invalidation depth; only actual snapshot references propagate.
    for (let pass = 0; pass <= state.tasks.length; pass++) {
      let invalidated = await recheckProduced();
      for (const task of state.tasks) for (const claim of task.claims.filter(claim => claim.status === "accepted")) {
        const attempt = task.attempts.find(attempt => attempt.id === claim.attemptId && attempt.revision === claim.revision);
        const result = attempt ? await evaluate(state, task, attempt, copy(claim)) : {gaps: [{code: "invalid_provenance" as const, message: "Claim attempt missing"}], observations: []};
        if (!result.gaps.length) continue;
        claim.status = "stale"; claim.staleAt = now(); claim.staleReason = result.gaps.map(gap => gap.message).join("; ");
        claim.gaps = result.gaps; claim.observations = result.observations; claim.checkedAt = now();
        for (const acceptance of task.acceptances.filter(acceptance => acceptance.claimId === claim.id && acceptance.staleAt === undefined)) {
          acceptance.staleAt = now(); acceptance.staleReason = claim.staleReason;
        }
        task.staleReason = claim.staleReason;
        task.blockers = task.blockers.filter(blocker => blocker.code !== "evidence");
        task.blockers.push({code: "evidence", message: claim.staleReason, attemptId: claim.attemptId, action: "repair"});
        task.updatedAt = now(); changed = true; invalidated = true;
      }
      if (!invalidated) break;
    }
    if (changed) { state.revision++; state.updatedAt = now(); }
    refreshTeamState(state);
  }

  async function repair(state: TeamExecutionState, raw: unknown): Promise<TeamTaskContract> {
    const input = teamRepairInputSchema.parse(raw);
    if (input.expectedVersion !== state.revision) throw Error("Stale team version");
    const task = taskById(state, input.taskId);
    if (task.currentRevision !== input.revision) throw Error("Stale task revision");
    const snapshot = copy(state); await recheck(snapshot);
    const checked = taskById(snapshot, task.id), last = checked.claims.at(-1), attempt = checked.attempts.find(attempt => attempt.id === checked.currentAttemptId);
    const gaps = last?.gaps.length ? last.gaps.map(gap => gap.message) : [
      ...currentContract(checked).artifacts.filter(artifact => artifact.required && !attempt?.artifacts.some(ref => ref.id === artifact.id)).map(artifact => `Missing required artifact ${artifact.id}${artifact.path ? ` (${artifact.path})` : ""}`),
      ...currentContract(checked).conditions.map(condition => `Provide current evidence for condition ${condition.id}: ${condition.text}`),
    ];
    if (!gaps.length) gaps.push("Review the prior output and specify the repair objective before execution");
    const source = {taskId: task.id, revision: task.currentRevision, attemptId: attempt?.id, claimId: last?.id, gaps};
    const contract = copy(currentContract(task));
    contract.id = `${task.id.slice(0, 72)}-repair-${teamFingerprint({source,version: state.revision}).slice(0, 16)}`;
    contract.revision = 1;
    contract.objective = [`Repair ${task.id}: ${contract.objective}`, "Evidence gaps:", ...gaps.map(gap => `- ${gap}`), "Preserve verified outputs and provide new evidence for the repaired conditions."].join("\n").slice(0, 32000);
    // repairOf carries historical source context. It is not a fabricated report
    // reference or a prerequisite requiring the failed result to become accepted.
    return Object.assign(contract, {repairOf: source});
  }
  return {submit, recheck, repair};
}

export function createGoalCompletionClaimsState(): GoalCompletionClaimsState { return {version: 1, revision: 0, claims: []}; }
function validGoalAcceptance(team: TeamExecutionState, reference: {taskId: string; revision: number; attemptId: string; acceptanceId: string}) {
  const task = team.tasks.find(task => task.id === reference.taskId);
  return task?.cancelledAt === undefined && task?.currentRevision === reference.revision && task.acceptances.some(acceptance =>
    acceptance.id === reference.acceptanceId && acceptance.attemptId === reference.attemptId && acceptance.revision === reference.revision && acceptance.staleAt === undefined &&
    task.attempts.some(attempt => attempt.id === acceptance.attemptId && attempt.status === "produced" && attempt.process === "exited"));
}
export function recordGoalCompletionClaim(state: GoalCompletionClaimsState, team: TeamExecutionState, raw: unknown,
  currentGoalRevision: number, actor: "user" | "agent", now: number) {
  const input = goalClaimInputSchema.parse(raw), fingerprint = teamFingerprint({input, actor});
  const prior = state.claims.find(claim => claim.requestId === input.requestId);
  if (prior) { if (prior.fingerprint !== fingerprint) throw Error("Goal request ID reused with different content"); return copy(prior); }
  if (state.revision !== input.expectedVersion || currentGoalRevision !== input.goalRevision) throw Error("Stale goal claim version");
  if (new Set(input.acceptances.map(ref => ref.taskId)).size !== input.acceptances.length || input.acceptances.some(ref => !validGoalAcceptance(team, ref))) throw Error("Goal claim requires current accepted task references");
  const claim = {id: `goal-${claimId(input.requestId)}`, requestId: input.requestId, fingerprint, goalRevision: input.goalRevision,
    objective: input.objective, acceptances: copy(input.acceptances), actor, status: "supported" as const, createdAt: now};
  state.claims.push(claim); state.revision++;
  return copy(claim);
}
export function recheckGoalCompletionClaims(state: GoalCompletionClaimsState, team: TeamExecutionState, currentGoalRevision: number, now: number) {
  let changed = false;
  for (const claim of state.claims) if (claim.status === "supported" && (claim.goalRevision !== currentGoalRevision || claim.acceptances.some(ref => !validGoalAcceptance(team, ref)))) {
    claim.status = "stale"; claim.staleAt = now; claim.staleReason = "Goal revision or referenced task acceptance changed"; changed = true;
  }
  if (changed) state.revision++;
  return state;
}
