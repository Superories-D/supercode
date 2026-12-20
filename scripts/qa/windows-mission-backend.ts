/** Internal acceptance backend: real durable services and Scheduler, synthetic
 * Worker only. It cannot use credentials, launch Codex or make network requests. */
import { WindowsWorkActions } from "../../src/main/windows-work-actions";
import { WindowsWorkBatches } from "../../src/main/windows-work-batches";
import { WindowsProjectBudgets } from "../../src/main/windows-project-budgets";
import { WindowsWorkviews } from "../../src/main/windows-workviews";
import { WindowsContinuity } from "../../src/main/windows-continuity";
import { WindowsWorkNavigation } from "../../src/main/windows-work-navigation";
import { WindowsRoutines } from "../../src/main/windows-routines";
import { WindowsBlueprints } from "../../src/main/windows-blueprints";
import { WindowsBaselines } from "../../src/main/windows-baselines";
import { WindowsTraceability } from "../../src/main/windows-traceability";
import { WindowsRunComparisons } from "../../src/main/windows-run-comparisons";
import { WindowsDeliveries } from "../../src/main/windows-deliveries";
import { WindowsMilestones } from "../../src/main/windows-milestones";
import { WindowsMigration } from "../../src/main/windows-migration";
import { WindowsMigrationDomainWriter } from "../../src/main/windows-migration-domains";
import { windowsMigrationSources } from "../../src/main/windows-migration-sources";
import { WindowsStorage } from "../../src/main/windows-storage";
import { WindowsFeedback, readFeedbackText } from "../../src/main/windows-feedback";
import { WindowsConsistency } from "../../src/main/windows-consistency";
import { windowsConsistencyLedgers } from "../../src/main/windows-consistency-ledgers";
import { windowsConsistencySources } from "../../src/main/windows-consistency-sources";
import { WindowsEvidenceSearch } from "../../src/main/windows-evidence-search";
import { windowsEvidenceSources } from "../../src/main/windows-evidence-sources";
import type { VerificationView } from "../../src/shared/windows-verification";
import type { exportVaultArchive } from "../../src/main/vault-archive";
import { packageZipDirectory } from "../../tests/windows-package-zip-fixture";
import { sha256 } from "../../src/main/vault-bundle";
import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Store } from "../../src/core/store";
import { Scheduler } from "../../src/core/scheduler";
import type { Worker, WorkerContext, Outcome } from "../../src/core/worker";
import type { Account } from "../../src/shared/types";
import { WindowsWorkbench } from "../../src/main/windows-workbench";
import { WindowsContext } from "../../src/main/windows-context";
import { WindowsPlaybooks } from "../../src/main/windows-playbooks";
import { WindowsProjectAssessment } from "../../src/main/windows-project-assessment";
import { contextPrompt } from "../../src/shared/windows-context";
import { windowsProjectContentSchema, windowsWorkItemContentSchema, windowsWorkItemCreateSchema } from "../../src/shared/windows-workbench";

export async function missionBackend(root: string, changed: (value: unknown) => void, options: { seed?: boolean; migrationArchive?: string } = {}) {
  if (!path.isAbsolute(root) || !path.basename(root).startsWith("relay-ui-fixture-")) throw Error("Dedicated QA root required");
  const projectDirectory = path.join(root, "project"), dataRoot = path.join(root, "data");
  await fs.mkdir(projectDirectory, { recursive: true }); await fs.mkdir(dataRoot, { recursive: true });
  await fs.writeFile(path.join(projectDirectory, "specification.md"), "# Windows delivery specification\nStable work identities, explicit acceptance, and durable recovery.\n");
  await fs.writeFile(path.join(projectDirectory, "package.json"), JSON.stringify({ name: "acceptance-fixture", scripts: { test: "node verify.cjs" } }));
  const consistency = new WindowsConsistency({ root: dataRoot, ledgers: windowsConsistencyLedgers() });
  await consistency.applyPendingOnStartup();
  const store = new Store(dataRoot); await store.load(); store.data.settings.resetWarmupEnabled = false;
  store.data.accounts = [0, 1, 2].map(index => ({ id: randomUUID(), identity: `fixture-${index}`, label: `QA account ${index + 1}`, email: "fixture@invalid.test", plan: "team", enabled: true, status: "ready", blockedUntil: null, failureCount: 0,
    quotas: { codex: { limitId: "codex", primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: Date.now() + 3600000 }, secondary: null, observedAt: Date.now(), reached: false } } } satisfies Account));
  const workers: FakeWorker[] = [], calls: { name: string; at: number }[] = [];
  class FakeWorker extends EventEmitter implements Worker {
    done: Promise<Outcome>; resolve!: (outcome: Outcome) => void; timer?: NodeJS.Timeout;
    constructor(private context: WorkerContext) { super(); this.done = new Promise(resolve => { this.resolve = resolve; }); }
    async start() {
      if (path.resolve(this.context.job.cwd) !== projectDirectory) throw Error("QA work escaped fixture");
      await this.context.checkpoint(randomUUID(), randomUUID());
      this.timer = setTimeout(() => { void fs.writeFile(path.join(projectDirectory, "qa-result.txt"), "Synthetic worker result for persistence and UI acceptance.\n").then(() => this.resolve({ kind: "completed" })); }, 80);
    }
    async stop() { clearTimeout(this.timer); this.resolve({ kind: "interrupted" }); }
    async close() { clearTimeout(this.timer); }
    async quota() { return {}; }
    respond() { throw Error("Synthetic worker has no approval requests"); }
  }
  const accounts = { busy: new Set<string>(), cancelLogin: async () => {}, inspect: async (id: string) => {
    const account = store.data.accounts.find(account => account.id === id)!; account.quotas.codex.observedAt = Date.now();
    return { auth: { tokens: { access_token: "synthetic-not-a-credential" } }, quotas: account.quotas, models: [] };
  } };
  const factory = (context: WorkerContext) => { const worker = new FakeWorker(context); workers.push(worker); return worker; };
  const scheduler = new Scheduler(store, accounts as any, { cli: factory, desktop: factory }); scheduler.runtimeReady = () => true;
  const snapshot = () => ({ ...scheduler.snapshot(), platform: "win32" });
  scheduler.on("snapshot", () => changed(snapshot()));
  const context: WindowsContext = new WindowsContext({ root: dataRoot, project: id => workbench.store.read().projects.find(project => project.id === id) });
  const workbench: WindowsWorkbench = new WindowsWorkbench({ root: dataRoot, platform: "win32", scheduler, withProjectOpen: (id, fn) => actions.withProjectOpen(id, fn), resolveContext: async (ids, projectId) => {
    const packs = await Promise.all(ids.map(id => context.get(id))); if (packs.some(pack => pack.projectId !== projectId || pack.archivedAt)) throw Error("Wrong project context"); return contextPrompt(packs);
  }, changed: () => changed(snapshot()) });
  await workbench.load();
  const playbooks = new WindowsPlaybooks({ root: dataRoot, workbench: { read: () => workbench.read(), item: id => workbench.item(id), create: value => workbench.create(value), lookupCreation: async value => {
    const input = windowsWorkItemCreateSchema.parse(value), receipt = workbench.store.receipt("item.create", input); return receipt ? (await workbench.item(receipt.targetId)).item : undefined;
  } } });
  const setup = new WindowsProjectAssessment({ root: dataRoot, project: id => { const project = workbench.store.read().projects.find(project => project.id === id); if (!project) throw Error("Unknown project"); return project; }, snapshot, cliReady: () => true, item: id => workbench.item(id) });
  const acquireLease = (cwd: string, ownerId: string) => scheduler.acquireWindowsProjectLease(cwd, ownerId);
  const actions = new WindowsWorkActions({ root: dataRoot, platform: "win32", workbench, jobs: () => store.data.jobs, acquireLease,
    resolveExternalReviewRepair: (reference, source) => feedback.resolveRework(reference, source),
    resolveComparisonRepair: (reference, source) => comparisons.resolveRework(reference, source),
    resolveDeliveryRepair: (reference, source) => deliveries.resolveRework(reference, source),
  });
  const batches = new WindowsWorkBatches({ root: dataRoot, platform: "win32", workbench });
  const budgets = new WindowsProjectBudgets({ root: dataRoot, platform: "win32", projects: () => workbench.store.read().projects, jobs: () => store.data.jobs, activeJobs: () => scheduler.windowsActiveJobs(), acquireLease });
  scheduler.windowsBudget = budgets.hooks; await budgets.load();
  const workviews = new WindowsWorkviews(dataRoot, { platform: "win32" });
  const continuity = new WindowsContinuity(dataRoot, { platform: "win32", readWorkbench: () => workbench.read(), snapshot, knowledge: { read: () => context.list(), save: input => context.saveNote(input) } });
  const navigation = new WindowsWorkNavigation({ platform: "win32", readWorkbench: () => workbench.read(), snapshot, readContinuity: () => continuity.read(), readContext: () => context.list() });
  const api = { read: () => workbench.read(), item: (id: string) => workbench.item(id), create: (input: unknown) => workbench.create(input), prepareRun: (input: unknown) => workbench.prepareRun(input), startRun: (input: unknown) => workbench.startRun(input),
    lookupCreation: async (input: unknown) => { await workbench.read(); const receipt = workbench.store.receipt("item.create", windowsWorkItemCreateSchema.parse(input)); return receipt ? (await workbench.item(receipt.targetId)).item : undefined; } };
  const routines = new WindowsRoutines({ root: dataRoot, workbench: api, playbooks, ready: () => scheduler.runtimeReady() });
  const blueprints = new WindowsBlueprints({ root: dataRoot, platform: "win32", workbench: api, assessment: setup, acquireLease });
  const baselines = new WindowsBaselines({ root: dataRoot, item: api.item, acquireLease });
  const traceability = new WindowsTraceability({ root: dataRoot, item: api.item, acquireLease });
  const comparisons = new WindowsRunComparisons({ root: dataRoot, item: api.item, jobs: () => store.data.jobs });
  // The native process launcher is deliberately unavailable in Linux GUI QA.
  const verificationView = async (): Promise<VerificationView> => ({ available: false, recipes: { version: 1, revision: 0, recipes: [] }, runs: [], issues: [], maxRuns: 500, dispatchReady: true, recoveryDomains: [] });
  const archive: typeof exportVaultArchive = async input => {
    input.signal.throwIfAborted(); const bytes = await packageZipDirectory(input.directory, input.files);
    const result = { path: input.destination, bytes: bytes.length, sha256: sha256(bytes), files: input.files.length };
    await input.validated?.(result); input.signal.throwIfAborted(); input.publishing(); await fs.writeFile(input.destination, bytes, { flag: "wx" }); return result;
  };
  const scripts = path.join(process.cwd(), "scripts"), testAdapter = { archive };
  const deliveries = new WindowsDeliveries({ root: dataRoot, scripts, acquireLease, testAdapter, source: async ({ workId, runId }) => {
    const view = await workbench.item(workId), run = view.item.runs.find(run => run.id === runId), runView = view.runs.find(run => run.runId === runId);
    if (!run || !runView) throw Error("QA delivery source missing");
    return { project: view.project, item: view.item, runView, jobs: run.jobs.map(link => structuredClone(store.data.jobs.find(job => job.id === link.jobId)!)), contextPacks: await Promise.all(run.frozen.item.contextPackIds.map(id => context.get(id))), verification: [] };
  } });
  const milestones = new WindowsMilestones({ root: dataRoot, scripts, testAdapter, project: async id => (await workbench.read()).projects.find(project => project.id === id), items: async projectId => (await workbench.read()).items.filter(item => item.projectId === projectId), delivery: reference => deliveries.packageSource(reference) });
  const migrationWriter = new WindowsMigrationDomainWriter({ root: dataRoot, workbench: workbench.store, context, testAdapter: {} });
  const migration = new WindowsMigration({ root: dataRoot, scripts, acquireLease, testAdapter, domains: {
    ...windowsMigrationSources({ workbench: async () => { await workbench.read(); return workbench.store.read(); }, context: () => context.list(), deliveries: () => deliveries.read(), milestones: projectId => milestones.read({ projectId }), delivery: reference => deliveries.packageSource({ id: reference.id, manifestSha256: reference.manifestSha256 }), milestone: reference => milestones.packageSource({ id: reference.id, manifestSha256: reference.manifestSha256 }) }),
    inspect: plan => migrationWriter.inspect(plan), apply: input => migrationWriter.apply(input), status: requestId => migrationWriter.status(requestId),
  } });
  const storage = new WindowsStorage({ root: dataRoot, testAdapter: {} });
  const feedback = new WindowsFeedback({ root: dataRoot, scripts, testAdapter, delivery: reference => deliveries.packageSource(reference), item: api.item });
  const evidenceSearch = new WindowsEvidenceSearch({ root: dataRoot, providers: windowsEvidenceSources({ workbench: () => workbench.read(), context: () => context.list(), verification: verificationView, deliveries: () => deliveries.read(), delivery: (id, manifestSha256) => deliveries.detail({ id, manifestSha256 }), baselines: () => baselines.list() }) });
  consistency.setSources(windowsConsistencySources({ workbench: () => workbench.read(), context: () => context.list(), playbooks: () => playbooks.list(), routines: () => routines.read(), actions: () => actions.read(), batches: () => batches.read(), budgets: () => budgets.read(), continuity: () => continuity.read(), deliveries: () => deliveries.read(), verification: verificationView, jobs: () => store.data.jobs, blueprints: () => blueprints.read(), migration: () => migration.read(), storage: () => storage.read(), feedback: () => feedback.read(),
    milestones: async () => { const workspace = await workbench.read(), views = await Promise.all(workspace.projects.map(project => milestones.read({ projectId: project.id }))); return { revision: Math.max(0, ...views.map(view => view.revision)), plans: views.flatMap(view => view.plans), issue: views.find(view => view.issue)?.issue, packages: { revision: Math.max(0, ...views.map(view => view.packages.revision)), entries: views.flatMap(view => view.packages.entries), exports: views.flatMap(view => view.packages.exports), issue: views.find(view => view.packages.issue)?.packages.issue } }; },
  }));
  if (options.seed !== false && !workbench.store.read().projects.length) {
    const project = await workbench.projectCreate({ requestId: randomUUID(), expectedRevision: workbench.store.read().revision,
      project: windowsProjectContentSchema.parse({ name: "Relay Studio", cwd: projectDirectory, description: "让每个目标都能完成、核对、交付与继续。", instructions: "只修改本项目。先明确完成标准，再说明验证结果。" }) });
    for (const title of ["交付 Windows 桌面工作区", "建立可靠的项目交付流程", "整理规范与历史决策"]) {
      const first = randomUUID(), second = randomUUID(), third = randomUUID();
      await workbench.create({ requestId: randomUUID(), expectedRevision: workbench.store.read().revision, item: windowsWorkItemContentSchema.parse({
        projectId: project.id, title, brief: "围绕明确的用户目标完成工作。梳理范围，实施计划，再以文件和人工审阅证据接受结果。",
        scope: ["项目内的桌面工作流程", "计划、执行和接受记录", "错误后可以继续的保存方式"], exclusions: ["外部发布和账户配置变更"], priority: "normal",
        criteria: [{ id: randomUUID(), kind: "manual", text: "用户可以走完整条工作流程", required: true }, { id: randomUUID(), kind: "delivery", text: "生成可复核的结果文件", required: true, deliveryCheck: { kind: "file", path: "qa-result.txt", label: "Fixture output", minBytes: 1 } }],
        steps: [{ id: first, title: "梳理目标与范围", prompt: "检查项目资料，明确目标范围与完成标准。", access: "readOnly", gate: "automatic", dependsOn: [], criteria: [] },
          { id: second, title: "实施与验证", prompt: "落实目标，保留现有成果，并给出可复核的结果。", access: "workspaceWrite", gate: "automatic", dependsOn: [first], criteria: [] },
          { id: third, title: "最终审阅与交付", prompt: "核对目标是否完成，说明已验证的事实和剩余问题。", access: "readOnly", gate: "approval-before-start", dependsOn: [second], criteria: [] }],
      }) });
    }
  }
  const exportsDirectory = path.join(root, "exports"), restoreDirectory = path.join(root, "restored-project");
  await fs.mkdir(exportsDirectory, { recursive: true }); await fs.mkdir(restoreDirectory, { recursive: true });
  const selectedFixtureFile = async (file: string) => {
    const relative = path.relative(root, file), stat = await fs.lstat(file), actual = await fs.realpath(file);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !stat.isFile() || stat.isSymbolicLink() || actual !== path.join(await fs.realpath(root), relative)) throw Error("Native dialog fixture must be an ordinary file in its own isolated QA root");
    return file;
  };
  let lastMigrationArchive = options.migrationArchive ? await selectedFixtureFile(options.migrationArchive) : undefined, lastContextExport: string | undefined, lastPlaybookExport: string | undefined, selectedFeedback: string | undefined;
  scheduler.start();
  const command = async (name: string, args: any) => {
    calls.push({ name, at: Date.now() });
    if (name.startsWith("windows.workviews.")) return workviews.handle(name, args);
    if (name.startsWith("windows.continuity.")) return continuity.handle(name, args);
    if (name.startsWith("windows.navigation.")) return navigation.handle(name, args);
    const handlers: Record<string, (input: any) => unknown> = {
      "windows.workActions.read": () => actions.read(), "windows.workActions.adopt.preview": input => actions.previewAdopt(input), "windows.workActions.rework.preview": input => actions.previewRework(input), "windows.workActions.restore.preview": input => actions.previewRestore(input), "windows.workActions.apply": input => actions.apply(input), "windows.workActions.retry": input => actions.retry(input), "windows.workActions.discard": input => actions.discard(input), "windows.workActions.project.close.preview": input => actions.previewClose(input), "windows.workActions.project.close": input => actions.closeProject(input), "windows.workActions.project.reopen": input => actions.reopenProject(input),
      "windows.workBatches.read": () => batches.read(), "windows.workBatches.preview": input => batches.preview(input), "windows.workBatches.apply": input => batches.apply(input), "windows.workBatches.retry": input => batches.retry(input), "windows.workBatches.handoff": input => batches.handoff(input),
      "windows.projectBudgets.read": () => budgets.read(), "windows.projectBudgets.preview": input => budgets.preview(input), "windows.projectBudgets.save": input => budgets.save(input), "windows.projectBudgets.override": input => budgets.override(input), "windows.projectBudgets.reset": input => budgets.resetPeriod(input), "windows.projectBudgets.reconcile": input => budgets.reconcile(input),
      "windows.routines.read": () => routines.read(), "windows.routines.preview": input => routines.preview(input), "windows.routines.save": input => routines.save(input), "windows.routines.control": input => routines.control(input), "windows.routines.run.preview": input => routines.previewRun(input), "windows.routines.run": input => routines.run(input), "windows.routines.retry": input => routines.retry(input), "windows.routines.resolve": input => routines.resolve(input),
      "windows.blueprints.read": input => blueprints.read(input), "windows.blueprints.inspect": input => blueprints.inspect(input), "windows.blueprints.preview": input => blueprints.preview(input), "windows.blueprints.apply": input => blueprints.apply(input), "windows.blueprints.retry": input => blueprints.retry(input), "windows.blueprints.discard": input => blueprints.discard(input),
      "windows.baselines.read": input => baselines.list(input), "windows.baselines.detail": input => baselines.detail(input.id), "windows.baselines.preview": input => baselines.preview(input), "windows.baselines.capture": input => baselines.capture(input), "windows.baselines.compare": input => baselines.compare(input), "windows.baselines.decision": input => baselines.decision(input), "windows.baselines.archive": input => baselines.archive(input),
      "windows.traceability.read": input => traceability.read(input), "windows.traceability.inspect": input => traceability.inspectTrace(input), "windows.traceability.map": input => traceability.saveMap(input), "windows.traceability.audit": input => traceability.audit(input),
      "windows.runComparisons.read": input => comparisons.read(input), "windows.runComparisons.preview": input => comparisons.preview(input), "windows.runComparisons.conclude": input => comparisons.conclude(input), "windows.runComparisons.rework": input => comparisons.rework(input),
      "windows.evidenceSearch.read": () => evidenceSearch.read(), "windows.evidenceSearch.query": input => evidenceSearch.query(input), "windows.evidenceSearch.page": input => evidenceSearch.page(input), "windows.evidenceSearch.detail": input => evidenceSearch.detail(input), "windows.evidenceSearch.bookmark": input => evidenceSearch.bookmark(input), "windows.evidenceSearch.remove": input => evidenceSearch.remove(input),
      "windows.deliveries.read": input => deliveries.read(input), "windows.deliveries.preview": input => deliveries.preview(input), "windows.deliveries.capture": input => deliveries.capture(input), "windows.deliveries.detail": input => deliveries.detail(input), "windows.deliveries.verify": input => deliveries.verify(input), "windows.deliveries.exportPreview": input => deliveries.exportPreview(input), "windows.deliveries.exportStatus": input => deliveries.exportStatus(input), "windows.deliveries.compare": input => deliveries.compare(input), "windows.deliveries.diff": input => deliveries.diff(input), "windows.deliveries.rework": input => deliveries.rework(input), "windows.deliveries.cancel": input => deliveries.cancel(input.id),
      "windows.milestones.read": input => milestones.read(input), "windows.milestones.save": input => milestones.save(input), "windows.milestones.readiness": input => milestones.readiness(input), "windows.milestones.preview": input => milestones.preview(input), "windows.milestones.seal": input => milestones.seal(input), "windows.milestones.detail": input => milestones.detail(input), "windows.milestones.verify": input => milestones.verify(input), "windows.milestones.exportPreview": input => milestones.exportPreview(input), "windows.milestones.exportStatus": input => milestones.exportStatus(input), "windows.milestones.compare": input => milestones.compare(input), "windows.milestones.cancel": input => milestones.cancel(input.id),
      "windows.migration.read": input => migration.read(input), "windows.migration.preview": input => migration.preview(input), "windows.migration.capture": input => migration.capture(input), "windows.migration.detail": input => migration.detail(input), "windows.migration.verify": input => migration.verify(input), "windows.migration.exportPreview": input => migration.exportPreview(input), "windows.migration.exportStatus": input => migration.exportStatus(input), "windows.migration.restore": input => migration.restore(input), "windows.migration.recover": input => migration.recover(input), "windows.migration.history": input => migration.history(input), "windows.migration.cancel": input => migration.cancel(input.id),
      "windows.storage.read": () => storage.read(), "windows.storage.scan": () => storage.scan(), "windows.storage.preview": input => storage.preview(input), "windows.storage.quarantine": input => storage.quarantine(input), "windows.storage.undo": input => storage.undo(input), "windows.storage.recover": input => storage.recover(input), "windows.storage.purgePreview": input => storage.purgePreview(input), "windows.storage.purge": input => storage.purge(input), "windows.storage.cancel": input => storage.cancel(input.id),
      "windows.feedback.read": input => feedback.read(input), "windows.feedback.preview": input => feedback.preview(input), "windows.feedback.capture": input => feedback.capture(input), "windows.feedback.detail": input => feedback.detail(input), "windows.feedback.verify": input => feedback.verify(input), "windows.feedback.exportPreview": input => feedback.exportPreview(input), "windows.feedback.exportStatus": input => feedback.exportStatus(input), "windows.feedback.cancel": input => feedback.cancel(input.id), "windows.feedback.import": input => feedback.importFeedback(input), "windows.feedback.decide": input => feedback.decide(input), "windows.feedback.rework": input => feedback.rework(input),
      "windows.consistency.read": () => consistency.read(), "windows.consistency.scan": () => consistency.scan(), "windows.consistency.repair.preview": input => consistency.previewRepair(input), "windows.consistency.repair.stage": input => consistency.stageRepair(input), "windows.consistency.repair.cancel": input => consistency.cancel(input),
    };
    if (handlers[name]) return handlers[name](args);
    const documents: Record<string, (input: any) => Promise<{ fileName: string; content: string; sha256: string }>> = {
      "windows.routines.export": input => routines.exportHistory(input), "windows.baselines.export": input => baselines.export(input), "windows.traceability.export": input => traceability.export(input),
      "windows.runComparisons.export": input => comparisons.export(input), "windows.evidenceSearch.export": input => evidenceSearch.export(input), "windows.consistency.export": input => consistency.export(input),
      "windows.feedback.exportFeedback": input => feedback.exportFeedback(input),
    };
    if (documents[name]) {
      const document = await documents[name](args), file = path.join(exportsDirectory, randomUUID() + "-" + path.basename(document.fileName));
      await fs.writeFile(file, document.content, { flag: "wx" }); return { saved: true, sha256: document.sha256, path: file };
    }
    if (["windows.deliveries.export", "windows.milestones.export", "windows.migration.export", "windows.feedback.export"].includes(name)) {
      const service = name === "windows.deliveries.export" ? deliveries : name === "windows.milestones.export" ? milestones : name === "windows.feedback.export" ? feedback : migration;
      const existing = await service.exportStatus(args); if (existing) return existing;
      const destination = path.join(exportsDirectory, `${name}-${args.requestId}.zip`);
      const result = await service.export({ ...args, destination }); if (name === "windows.migration.export") lastMigrationArchive = destination; return result;
    }
    switch (name) {
      case "choose.directory": return restoreDirectory;
      case "qa.feedback.select": selectedFeedback = await selectedFixtureFile(args.path); await readFeedbackText(selectedFeedback); return { selected: true };
      case "windows.feedback.import.preview": if (!selectedFeedback) throw Error("Select the actual downloaded offline feedback JSON in the isolated QA fixture first"); return feedback.inspectFeedback({ ...args, text: await readFeedbackText(selectedFeedback) });
      case "windows.migration.inspect": if (!lastMigrationArchive) throw Error("Export a real project backup before selecting it in this QA fixture"); return migration.inspect({ ...args, archive: lastMigrationArchive });
      case "windows.context.export": { const document = await context.export(args); lastContextExport = path.join(exportsDirectory, `context-${randomUUID()}.json`); await fs.writeFile(lastContextExport, JSON.stringify(document), { flag: "wx" }); return { saved: true }; }
      case "windows.playbooks.export": { const document = await playbooks.export(args); lastPlaybookExport = path.join(exportsDirectory, `playbook-${randomUUID()}.json`); await fs.writeFile(lastPlaybookExport, JSON.stringify(document), { flag: "wx" }); return { saved: true }; }
      case "windows.context.import.preview": if (!lastContextExport) throw Error("Export context before fixture import"); return context.previewImport(args.projectId, await fs.readFile(lastContextExport, "utf8"));
      case "windows.context.import": return context.import(args);
      case "windows.playbooks.import.preview": if (!lastPlaybookExport) throw Error("Export a playbook before fixture import"); return playbooks.previewImport(await fs.readFile(lastPlaybookExport, "utf8"));
      case "windows.playbooks.import": return playbooks.import(args);
      case "windows.workbench.read": return workbench.read();
      case "windows.workbench.item.read": return workbench.item(args.id);
      case "windows.workbench.item.history": return workbench.history(args.id);
      case "windows.workbench.project.create": return workbench.projectCreate(args);
      case "windows.workbench.project.patch": return workbench.projectPatch(args);
      case "windows.workbench.project.relocate": return workbench.projectRelocate(args);
      case "windows.workbench.item.create": return workbench.create(args);
      case "windows.workbench.item.patch": return workbench.patch(args);
      case "windows.workbench.item.archive": return workbench.archive(args);
      case "windows.workbench.run.preview": return workbench.previewRun(args);
      case "windows.workbench.run.prepare": return workbench.prepareRun(args);
      case "windows.workbench.run.start": return workbench.startRun(args);
      case "windows.workbench.run.pause": return workbench.pauseRun(args);
      case "windows.workbench.run.retryAdmission": return workbench.retryAdmission(args);
      case "windows.workbench.gate.approve": return workbench.approveGate(args);
      case "windows.workbench.review.submit": return workbench.review(args);
      case "windows.workbench.decision.add": return workbench.decision(args);
      case "windows.context.list": return context.list();
      case "windows.context.note.save": return context.saveNote(args);
      case "windows.context.preview": return context.preview(args);
      case "windows.context.capture": return context.capture(args);
      case "windows.context.compare": return context.compare(args);
      case "windows.context.pack": return context.get(args);
      case "windows.context.search": return context.search(args);
      case "windows.context.archive": return context.archive(args);
      case "windows.playbooks.read": return playbooks.list();
      case "windows.playbooks.save": return playbooks.save(args);
      case "windows.playbooks.preview": return playbooks.preview(args);
      case "windows.playbooks.instantiate": return playbooks.instantiate(args);
      case "windows.playbooks.retry": return playbooks.retry(args);
      case "windows.playbooks.archive": return playbooks.archive(args);
      case "windows.projectSetup.read": return setup.read();
      case "windows.projectSetup.inspect": return setup.inspect(args);
      case "windows.projectSetup.record": return setup.record(args);
      case "windows.verification.read": return verificationView();
      case "recovery.plan": return scheduler.recoveryPlan();
      case "recovery.inspect": return scheduler.inspectRecovery(args.id);
      case "delivery.read": return scheduler.readDelivery(args);
      case "delivery.run": return scheduler.checkDelivery(args);
      case "operations.read": return { ...scheduler.operations(), recording: { phase: "recording", pending: 0 } };
      case "chat.read": return scheduler.chats.read(args.id);
      case "qa.metrics": return { modelRequests: 0, syntheticWorkers: workers.length, calls, directory: projectDirectory, dataRoot, nativeVerification: false, archiveWriter: "test-classic-zip",
        jobs: snapshot().jobs, workbench: await workbench.read(), context: await context.list(), playbooks: await playbooks.list(), blueprints: await blueprints.read(), continuity: await continuity.read(), workviews: await workviews.read(), routines: await routines.read(), feedback: await feedback.read() };
      default: throw Error(`Unsupported real-service QA command: ${name}`);
    }
  };
  return { command, snapshot, close: async () => {
    await routines.shutdown(); await blueprints.shutdown(); await actions.shutdown(); await batches.shutdown(); await storage.shutdown(); await feedback.shutdown(); await migration.shutdown(); await migrationWriter.shutdown(); await milestones.shutdown(); await deliveries.shutdown();
    await consistency.drain(); await navigation.drain(); await workviews.drain(); await continuity.drain(); await baselines.drain(); await traceability.drain(); await comparisons.drain(); await evidenceSearch.drain();
    await workbench.shutdown(); await playbooks.drain(); await context.drain(); await setup.drain(); await scheduler.shutdown(); await budgets.shutdown();
  } };
}
