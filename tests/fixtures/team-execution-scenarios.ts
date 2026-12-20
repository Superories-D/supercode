/** Controlled integration fixtures. They construct real services; no Worker/native runner is launched. */
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Job } from "../../src/shared/types";
import type { Provider, ProviderModel } from "../../src/shared/providers";
import type { TeamAttempt, TeamPreview, TeamTaskContract } from "../../src/shared/team-execution";
import type { WindowsBudgetHooks } from "../../src/shared/windows-project-budgets";
import { TeamExecutionService, type TeamExecutor, type TeamAttemptIdentity } from "../../src/core/team-execution-service";
import { createTeamBudgetAdapter } from "../../src/core/team-budget";
import { createTeamClaimsAdapter } from "../../src/core/team-claims";
import { teamContractSchema } from "../../src/core/team-graph";

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return {promise, resolve, reject};
}
export const artifactTask = (id: string, path: string, extra: Partial<TeamTaskContract> = {}) => teamContractSchema.parse({
  id, revision: 1, objective: `Produce ${id}`, scope: {mode: "write", paths: [{path, kind: "file"}]},
  artifacts: [{id: `${id}-output`, kind: "file", path, description: `${id} output`, required: true}],
  conditions: [{id: `${id}-check`, kind: "artifact", text: `Confirm ${id} output exists and is current`, artifactIds: [`${id}-output`]}],
  reserveTokens: 100, ...extra,
});
export const FIVE_TEAM_SCENARIOS = {
  interfaceParallelReview: [
    artifactTask("interface", "api/interface.json"),
    artifactTask("frontend", "frontend/view.ts", {dependsOn: [{taskId: "interface", condition: "accepted"}]}),
    artifactTask("backend", "backend/handler.ts", {dependsOn: [{taskId: "interface", condition: "accepted"}]}),
    teamContractSchema.parse({id: "review", revision: 1, objective: "Independently review frontend and backend against the accepted interface",
      dependsOn: [{taskId: "frontend", condition: "produced"}, {taskId: "backend", condition: "produced"}],
      scope: {mode: "read", paths: [{path: "frontend", kind: "directory"}, {path: "backend", kind: "directory"}]},
      artifacts: [{id: "review-report", description: "Independent findings", kind: "report", required: true}],
      conditions: [{id: "review-check", kind: "review", text: "Independent report references current upstream outputs"}], reserveTokens: 100}),
  ],
  sharedFile: [artifactTask("owner", "shared.txt"), artifactTask("waiter", "shared.txt")],
  platformSwitch: [artifactTask("left", "left.txt"), artifactTask("right", "right.txt")],
  targetedDrift: [artifactTask("upstream", "upstream.txt"), artifactTask("dependent", "dependent.txt", {dependsOn: [{taskId: "upstream", condition: "accepted"}]}), artifactTask("unrelated", "unrelated.txt")],
  jointAdmission: [artifactTask("one", "one.txt"), artifactTask("two", "two.txt"), artifactTask("same", "one.txt"), artifactTask("three", "three.txt")],
} satisfies Record<string, TeamTaskContract[]>;

export async function createScenarioHarness(options: {maxAgents?: number} = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "relay-team-scenario-"));
  let time = 1000;
  const now = () => time;
  const tick = () => ++time;
  const job: Job = {id: "11111111-1111-4111-8111-111111111111", title: "Team scenario", prompt: "Complete the declared team plan",
    cwd, mode: "cli", provider: "codex", model: "scenario-codex", effort: "medium", bucket: "codex", state: "running", rotations: 0,
    createdAt: time, updatedAt: time, approvalPolicy: "never", sandbox: "workspaceWrite", multiAgent: true, runtimeHomeId: "logical-team-home",
    subagentPolicy: {maxAgents: options.maxAgents || 8}, subagentTeam: {version: 1, sequence: 0, runtimeHomeId: "logical-team-home", agents: [], messages: []}};
  const starts: TeamAttempt[] = [], stops: string[] = [], children = new Map<string, Job>(), active = new Set<string>();
  const durable: Job[] = [], projectReservations = new Map<string, string>(), projectStarts = new Set<string>(), projectSettlements = new Map<string, {outcome: string; idle: boolean}>();
  let available = false, projectClosed = false, failure: Error | undefined;
  let persistGate: ReturnType<typeof deferred<void>> | undefined, persistEntered: ReturnType<typeof deferred<void>> | undefined;
  let startGate: ReturnType<typeof deferred<void>> | undefined;
  const pendingGates: Array<ReturnType<typeof deferred<void>>> = [];
  const hooks: WindowsBudgetHooks = {
    gate: () => projectClosed ? [{projectId: "project", code: "capacity", message: "Controlled project capacity is occupied"}] : [],
    reserve: async (child, _active, stable) => { if (!stable) throw Error("Stable admission required by fixture"); const existing = projectReservations.get(stable); if (existing && existing !== child.id) throw Error("Admission belongs to another child"); projectReservations.set(stable, child.id); return stable; },
    started: async id => { projectStarts.add(id); }, usage: async () => {},
    finished: async (id, outcome, idle) => { projectSettlements.set(id, {outcome, idle}); },
  };
  const budget = createTeamBudgetAdapter({projectHooks: () => hooks, activeJobs: () => [...children.values()].filter(child => active.has(child.id)), now});
  const claims = createTeamClaimsAdapter({job, now, goalRevision: () => job.goalRevision});
  const model = (provider: Provider): ProviderModel => ({id: `scenario-${provider}`, model: `scenario-${provider}`, displayName: `Scenario ${provider}`, description: "Deterministic fixture catalog",
    provider, isDefault: true, defaultReasoningEffort: "medium", supportedReasoningEfforts: [{reasoningEffort: "medium", description: "Medium"}], availability: "available"});
  const service = new TeamExecutionService({job, now, models: provider => [model(provider)], gates: () => [], budget, claims,
    persist: async (draft, goal) => {
      if (persistGate) { const gate = persistGate; persistGate = undefined; persistEntered?.resolve(undefined); await gate.promise; }
      if (failure) { const error = failure; failure = undefined; throw error; }
      durable.push({...structuredClone(job), teamExecution: structuredClone(draft), goalCompletion: goal && structuredClone(goal)});
    },
  });
  const executor: TeamExecutor = {
    available: () => available,
    activeAgentIds: () => [...active],
    start: async attempt => {
      starts.push(structuredClone(attempt));
      const child: Job = {id: attempt.agentId!, title: attempt.taskId, prompt: attempt.contract.objective, cwd,
        mode: "cli", provider: attempt.provider, model: attempt.model!, effort: attempt.effort || "", bucket: attempt.provider === "gemini" ? "gemini" : "codex",
        state: "running", rotations: 0, createdAt: tick(), updatedAt: now(), approvalPolicy: "never", sandbox: "workspaceWrite",
        agentOrigin: {jobId: job.id, parentThreadId: "parent"}, tokenUsage: {totalTokens: 0, inputTokens: 0, outputTokens: 0, cachedInputTokens: 0}};
      children.set(child.id, child); active.add(child.id);
      job.subagentTeam!.agents.push({id: child.id, requestId: attempt.requestId, fingerprint: attempt.id, name: attempt.taskId,
        status: "pendingInit", resume: false, job: child, teamTask: identity(attempt)});
      if (startGate) { const gate = startGate; startGate = undefined; await gate.promise; }
    },
    stop: async id => { stops.push(id); },
  };
  service.attach(executor);
  const state = () => { if (!job.teamExecution) throw Error("Plan not created"); return job.teamExecution; };
  const task = (id: string) => { const value = state().tasks.find(task => task.id === id); if (!value) throw Error(`Missing task ${id}`); return value; };
  const current = (id: string) => { const value = task(id); const attempt = value.attempts.find(attempt => attempt.id === value.currentAttemptId); if (!attempt) throw Error(`No current attempt ${id}`); return attempt; };
  const child = (id: string) => { const value = children.get(current(id).agentId!); if (!value) throw Error(`Missing child ${id}`); return value; };
  async function write(path: string, text: string) { await mkdir(join(cwd, path, ".."), {recursive: true}); await writeFile(join(cwd, path), text, "utf8"); }
  async function plan(contracts: TeamTaskContract[], requestId = `plan-${stateOrZero()}`) {
    for (const contract of contracts) for (const artifact of contract.artifacts) if (artifact.path) await mkdir(join(cwd, artifact.path, ".."), {recursive: true});
    return service.plan({requestId, expectedVersion: stateOrZero(), tasks: contracts});
  }
  function stateOrZero() { return job.teamExecution?.revision || 0; }
  async function admit() {
    // Keep automatic wake disabled outside explicitly awaited dispatch boundaries.
    await service.read(); available = true;
    try { await service.dispatch(); } finally { available = false; }
    await service.read();
  }
  async function acknowledge(id: string) {
    const attempt = current(id), worker = child(id); tick();
    await service.starting(identity(attempt), worker); await service.running(identity(attempt), worker);
    job.subagentTeam!.agents.find(agent => agent.id === worker.id)!.status = "running";
  }
  async function usage(id: string, tokens: number) { const worker = child(id); worker.tokenUsage = {totalTokens: tokens, inputTokens: tokens, outputTokens: 0, cachedInputTokens: 0}; tick(); await service.usage(identity(current(id)), worker); }
  async function complete(id: string, settings: {outcome?: string; confirmed?: boolean; report?: string} = {}) {
    const attempt = current(id), worker = child(id); tick();
    const confirmed = settings.confirmed ?? true, outcome = settings.outcome || "completed";
    let reportId: number | undefined;
    if (settings.report !== undefined) {
      reportId = ++job.subagentTeam!.sequence;
      job.subagentTeam!.messages.push({id: reportId, agentId: worker.id, name: id, kind: "result", text: settings.report, at: now()});
    }
    if (confirmed) active.delete(worker.id);
    job.subagentTeam!.agents.find(agent => agent.id === worker.id)!.status = confirmed ? "completed" : "interrupting";
    await service.completed(identity(attempt), worker, outcome, confirmed, reportId);
    return current(id);
  }
  async function claim(id: string, requestId = `claim-${id}-${state().revision}`) {
    const attempt = current(id), contract = attempt.contract;
    return service.claim({requestId, expectedVersion: state().revision, taskId: id, revision: attempt.revision, attemptId: attempt.id,
      artifacts: attempt.artifacts,
      conditions: contract.conditions.map(condition => ({conditionId: condition.id, evidence: condition.kind === "review"
        ? [{kind: "report", id: contract.artifacts.find(artifact => artifact.kind === "report")!.id}]
        : (condition.artifactIds || []).map(artifactId => ({kind: "artifact", id: artifactId}))}))}, "agent");
  }
  return {cwd, job, service, budget, claims, executor, state, task, current, child, starts, stops, children, active, durable,
    projectReservations, projectStarts, projectSettlements, now, tick, plan, admit, acknowledge, usage, complete, claim, write,
    preview: async () => await service.preview() as TeamPreview,
    readFile: (path: string) => readFile(join(cwd, path), "utf8"),
    setProjectClosed: (value: boolean) => { projectClosed = value; },
    failNextPersist: () => { failure = Error("controlled durable write failure"); },
    holdNextPersist: () => { persistGate = deferred(); persistEntered = deferred(); pendingGates.push(persistGate, persistEntered); return {gate: persistGate, entered: persistEntered.promise}; },
    holdNextStart: () => { startGate = deferred(); pendingGates.push(startGate); return startGate; },
    enable: () => { available = true; }, disable: () => { available = false; },
    dispose: async () => { available = false; for (const gate of pendingGates) gate.resolve(undefined); service.detach(executor); await service.read(); await rm(cwd, {recursive: true, force: true}); },
  };
}
export function identity(attempt: TeamAttempt): TeamAttemptIdentity { return {taskId: attempt.taskId, revision: attempt.revision, attemptId: attempt.id}; }
export type ScenarioHarness = Awaited<ReturnType<typeof createScenarioHarness>>;
