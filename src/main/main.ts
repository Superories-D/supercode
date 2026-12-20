import { workerAuthFor } from "../core/provider-routing";
import { CockpitTools, reconcileCockpit, updateCockpitPriority } from "../core/cockpit-tools";
import { bulkArchiveSchema } from "../shared/task-archive";
import { bulkPrioritySchema } from "../shared/task-priority";
import {scheduleInputSchema,scheduleAbandonSchema} from "../core/schedule-command";
import { deliverySaveSchema } from "./validation";
import {updateGoal} from "../core/goal-command";
import { conversationExport } from "../core/conversation-export";
import { NotificationState } from "../core/notification-state";
import { WindowsTelegram, createTelegramTransport } from "./telegram-notifications";
import { DeliveryPlans } from "./delivery-plans";
import { DeliveryBatches } from "./delivery-batches";
import { Vaults } from "./vault";
import {Checkpoints} from "./checkpoints";
import {Handoffs} from "./handoffs";
import { OperationsHistory } from "./operations-history";
import {RecoveryDomains} from "../core/recovery-domains";
import { WindowPlacement, fitWindow } from "./window-placement";
import { WindowsStartup, windowsInstallMode, WINDOWS_APP_ID, START_HIDDEN_ARGUMENT } from "./windows-startup";
import { cockpitCodexHome, cockpitIdentity, loginCodexWorker, verifyCockpitAccount } from "../core/cockpit-codex";
import { WindowsSystemSettings, windowsNotificationPolicy } from "./windows-system-settings";
import { WindowsTaskbar, windowsPresence } from "./windows-presence";
import { WindowsTrayActions, windowsTrayItems } from "./windows-tray";
import { WindowsRendererRecovery } from "./windows-renderer-recovery";
import { WindowsSupportReports, assertSupportDestination } from "./windows-support";
import { WindowsShutdown } from "./windows-shutdown";
import { WindowsLocalFiles } from "./windows-files";
import { WindowsRuntimeHealth } from "./windows-health";
import { windowsCommandAllowedAfterShutdownFailure } from "./windows-command-policy";
import { WindowsPreferences, readWindowsAppearanceFile } from "./windows-preferences";
import { WindowsWorkbench } from "./windows-workbench";
import { WindowsContext } from "./windows-context";
import { contextPrompt } from "../shared/windows-context";
import { WindowsPlaybooks } from "./windows-playbooks";
import { windowsWorkItemCreateSchema } from "../shared/windows-workbench";
import { WindowsVerification, verificationRecordDigest } from "./windows-verification";
import { WindowsProjectAssessment } from "./windows-project-assessment";
import { WindowsWorkActions } from "./windows-work-actions";
import { WindowsWorkviews } from "./windows-workviews";
import { WindowsRoutines } from "./windows-routines";
import { WindowsBaselines } from "./windows-baselines";
import { WindowsWorkBatches } from "./windows-work-batches";
import { WindowsDeliveries } from "./windows-deliveries";
import { WindowsMilestones } from "./windows-milestones";
import { WindowsEvidenceSearch } from "./windows-evidence-search";
import { windowsEvidenceSources } from "./windows-evidence-sources";
import { WindowsTraceability } from "./windows-traceability";
import { WindowsRunComparisons } from "./windows-run-comparisons";
import { WindowsProjectBudgets } from "./windows-project-budgets";
import { WindowsContinuity } from "./windows-continuity";
import { WindowsConsistency } from "./windows-consistency";
import { windowsConsistencyLedgers } from "./windows-consistency-ledgers";
import { windowsConsistencySources } from "./windows-consistency-sources";
import { WindowsWorkNavigation } from "./windows-work-navigation";
import { WindowsMigration } from "./windows-migration";
import { WindowsMigrationDomainWriter } from "./windows-migration-domains";
import { windowsMigrationSources } from "./windows-migration-sources";
import { WindowsStorage } from "./windows-storage";
import { WindowsFeedback, readFeedbackText } from "./windows-feedback";
import { WindowsBlueprints } from "./windows-blueprints";
import { sourceVersion } from "../shared/build-info";
import type { Snapshot } from "../shared/types";
import type { WindowsSystemView } from "../shared/windows-system";
import { serviceHealth } from "../core/service-health";
import { respondApproval } from "../core/approval-command";
import { WorkflowReports } from "../core/workflow-report";
import {
  app,
  BrowserWindow,
  screen,
  ipcMain,
  dialog,
  shell,
  safeStorage,
  net,
  session,
  powerMonitor,
  Tray,
  Menu,
  nativeImage,
  powerSaveBlocker,
  Notification,
  nativeTheme,
  clipboard,
} from "electron";
import path from "node:path";
import { promises as fs } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { taskReport } from "../core/task-report";
import { Store, atomicWrite } from "../core/store";
import { CliSetup } from "../core/cli-setup";
import { checkEnvironment } from "../core/diagnostics";
import { windowsPowerShellEnv, protectDataDirectory } from "../core/powershell";
import { AccountImport } from "../core/account-import";
import {
  ExistingSessions,
  WindowsExistingDriver,
} from "../core/existing-sessions";
import os from "node:os";
import { Accounts } from "../core/accounts";
import { setRuntimeProxyResolver } from "../core/runtime-network";
import { Scheduler } from "../core/scheduler";
import { SubagentWorker } from "../core/subagent-worker";
import { DesktopWorker } from "../core/desktop-worker";
import { recoverJob } from "../core/recovery";
import { redact, redactValue } from "../core/redact";
import { startCommandServer } from "./ipc-server";
import { loadRenderer } from "./load-renderer";
import {
  newJobSchema,
  goalObjectiveSchema,
  settingsSchema,
  idSchema,
  controlSchema,
  loginSchema,
  accountSchema,
  sessionScanSchema,
  sessionAttachSchema,
} from "./validation";
import { z } from "zod";
import { History } from "../core/history";
import { rolloutRecords } from "../core/chat";
import { findTranscript } from "../core/transcript";
import { chatSendSchema, chatServiceTierSchema, chatSwitchProviderSchema } from "./validation";
import {NativeFollowups} from "./native-followups";
import {NativeCreations} from "./native-creations";
import { Templates } from "../core/templates";
import { Desktop } from "../core/desktop";
import { Schedules } from "../core/schedules";
import { Catalog, localCatalogOperation } from "../core/catalog";
import { Terminals } from "../core/terminals";
import { randomUUID } from "node:crypto";
import { providerOf, routedProviderAccounts } from "../shared/providers";
import {probeAntigravityCli,installAntigravityCli} from "../core/antigravity-setup";
import { normalizeLocalPath } from "../shared/file-reference";
import { Rpc } from "../core/rpc";
import { capabilities } from "../shared/capabilities";
import { resolveLanguage, translate } from "../shared/locale";
import { BackgroundHistoryImport } from "../core/history-import";
import { DesktopSync } from "../core/desktop-sync";
import { Attachments, clipboardFilePaths } from "../core/attachments";
import { exportNativeThread, rebaseNativeHome } from "../core/native-history";
import { importRunning } from "../shared/history-import";
app.setName("Supercode");
const isWindows = process.platform === "win32";
if (isWindows) app.setAppUserModelId(WINDOWS_APP_ID);
const startupTrace = (stage: string) => {
  if (process.env.CODEX_RELAY_STARTUP_TRACE === "1")
    console.info(`[startup] ${stage}`);
};
startupTrace("resolve data directory");
const customDataRoot = process.env.CODEX_RELAY_DATA_DIR;
if (customDataRoot && !path.isAbsolute(customDataRoot))
  throw new Error("CODEX_RELAY_DATA_DIR 必须为绝对路径");
const dataRoot =
  customDataRoot || path.join(app.getPath("appData"), "Supercode");
app.setPath("userData", dataRoot);
startupTrace("single instance lock");
const syncCockpitOnly = isWindows && process.argv.includes("--sync-cockpit-codex");
if (!app.requestSingleInstanceLock()) {
  if (syncCockpitOnly) app.exit(2);
  else app.quit();
}
else
  void boot().catch((error) => {
    console.error("Supercode startup failed:", redact(error));
    if (!syncCockpitOnly) dialog.showErrorBox("Supercode 无法启动", redact(error));
    app.exit(1);
  });
let window: BrowserWindow | undefined;
let quitting = false;
let quitReady = false;
let restartAfterShutdown = false;
let tray: Tray | undefined;
async function boot() {
  startupTrace("wait for Electron");
  await app.whenReady();
  startupTrace("protect data directory");
  const scripts = app.isPackaged
    ? path.join(process.resourcesPath, "windows")
    : path.join(app.getAppPath(), "scripts", "windows");
  const rendererPath = path.join(__dirname, "..", "renderer", "index.html");
  await fs.mkdir(dataRoot, { recursive: true, mode: 0o700 });
  startupTrace("data directory created");
  const realDataRoot = await fs.realpath(dataRoot);
  startupTrace("data directory resolved");
  if (process.platform === "win32")
    await protectDataDirectory(
      path.join(scripts, "protect-directory.ps1"),
      realDataRoot,
    );
  if (syncCockpitOnly) {
    const directory = await new CockpitTools().read(true);
    const local = new Store(realDataRoot);
    await local.load({ accountsOnly: true });
    const result = reconcileCockpit(local.data.accounts, directory);
    if (result.changed) await local.save();
    console.info("Cockpit sync", { count: result.count, current: result.current });
    app.quit();
    return;
  }
  const windowsConsistency = new WindowsConsistency({ root: realDataRoot, ledgers: windowsConsistencyLedgers() });
  let consistencyStartupIssue: unknown;
  if (isWindows) await windowsConsistency.applyPendingOnStartup().catch(error => { consistencyStartupIssue = error; });
  startupTrace("initialize system credential encryption");
  if (
    !safeStorage.isEncryptionAvailable() ||
    (process.platform === "linux" &&
      safeStorage.getSelectedStorageBackend() === "basic_text")
  )
    throw new Error("系统安全凭据存储不可用；不会降级为明文账户库。");
  const store = new Store(dataRoot);
  startupTrace("load application state");
  await store.load();
  const cliSetup = new CliSetup({
    root: dataRoot,
    configured: () => store.data.settings.cliPath,
    changed: () => scheduler?.changed(),
    select: async (cli, previous) => {
      if (store.data.settings.cliPath !== previous) throw Error("CLI 路径在安装期间已更改，请重新检测");
      store.data.settings.cliPath = cli;
      try { await store.save(); } catch (error) { store.data.settings.cliPath = previous; throw error; }
    },
  });
  const desktop = new Desktop(dataRoot);
  const templates = new Templates(dataRoot);
  await desktop.load();
  const windowsPreferences = isWindows ? new WindowsPreferences(desktop) : undefined;
  await windowsPreferences?.load();
  const windowsSettings = new WindowsSystemSettings(dataRoot);
  if (isWindows) await windowsSettings.load();
  const installationMode = await windowsInstallMode({ packaged: app.isPackaged,
    portable: !!(process.env.PORTABLE_EXECUTABLE_DIR || process.env.PORTABLE_EXECUTABLE_FILE), executable: process.execPath });
  const windowsStartup = new WindowsStartup({ platform: process.platform, mode: installationMode, executable: process.execPath,
    adapter: { get: options => app.getLoginItemSettings(options), set: settings => app.setLoginItemSettings(settings) } });
  const windowsFiles = new WindowsLocalFiles({ openPath: file => shell.openPath(file), showItemInFolder: file => shell.showItemInFolder(file) });
  const openLocalPath = async (file: string) => {
    if (!isWindows) return shell.openPath(file);
    await windowsFiles.open(file);
    return "";
  };
  let updateWindowsShell: (snapshot?: Snapshot) => void = () => {};
  const windowsShutdown = new WindowsShutdown(() => updateWindowsShell());
  const windowsRecovery = new WindowsRendererRecovery({
    closing: () => quitting || quitReady,
    reload: async () => {
      if (!window || window.isDestroyed()) throw Error("窗口已关闭");
      await loadRenderer(window, rendererPath);
    },
    changed: () => updateWindowsShell(),
  });
  const windowsHealth = new WindowsRuntimeHealth({
    root: realDataRoot,
    nativeHostFile: app.isPackaged ? path.join(process.resourcesPath, "windows", "RelayJobHost.exe") : path.join(app.getAppPath(), "dist", "native", "RelayJobHost.exe"),
    buildManifestFile: path.join(__dirname, "..", "build-manifest.json"),
    about: { appVersion: app.getVersion(), sourceVersion, platform: process.platform, arch: process.arch,
      osRelease: os.release(), electron: process.versions.electron, chromium: process.versions.chrome, node: process.versions.node, mode: installationMode },
    encrypted: () => safeStorage.isEncryptionAvailable(), cli: () => cliSetup.state, recovery: () => windowsRecovery.view(), settingsIssue: () => windowsSettings.view().issue,
  });
  const windowsSupport = new WindowsSupportReports();
  const nativeText = (source: string) =>
    translate(
      source,
      resolveLanguage(
        desktop.data.preferences.language || "auto",
        app.getLocale(),
      ),
    );
  const applyDesktopPreferences = () => {
    if (nativeTheme.themeSource !== desktop.data.preferences.theme)
      nativeTheme.themeSource = desktop.data.preferences.theme;
    if (window && !window.isDestroyed())
      window.setTitleBarOverlay({
        color: nativeTheme.shouldUseDarkColors ? "#1f2020" : "#f2f3f2",
        symbolColor: nativeTheme.shouldUseDarkColors ? "#b5b5b5" : "#555555",
        height: 38,
      });
    if (isWindows) updateWindowsShell();
    else tray?.setContextMenu(
      Menu.buildFromTemplate([
        { label: nativeText("打开 Supercode"), click: () => window?.show() },
        {
          label: nativeText("暂停受管任务 / 监控并退出"),
          click: () => app.quit(),
        },
      ]),
    );
  };
  nativeTheme.themeSource = desktop.data.preferences.theme;
  nativeTheme.on("updated", applyDesktopPreferences);
  const terminals = new Terminals(dataRoot, () => store.data.settings.cliPath);
  const notifications = new NotificationState(store.data.jobs);
  let scheduler: Scheduler;
  const accounts = new Accounts(
    store,
    {
      encrypt: (value) => safeStorage.encryptString(value),
      decrypt: (value) => safeStorage.decryptString(value),
    },
    () => scheduler?.changed(),
    (input, init) => net.fetch(input instanceof Request ? input : String(input), init),
  );
  setRuntimeProxyResolver(url => session.defaultSession.resolveProxy(url));
  await accounts.migrateIdentities();
  // Custom data directories are also used for offline demos and integration
  // tests. Only link the host's accounts there after an explicit connection.
  const syncEnabled = () => isWindows && (!customDataRoot ||
    store.data.accounts.some(a => a.cockpitCodex?.managed) || process.argv.includes("--connect-cockpit"));
  let nextDirectoryRead = 0;
  let lastProjection = -1;
  let syncing = false;
  const autoSyncCockpit = async () => {
    if (quitting || syncing || !syncEnabled()) return;
    syncing = true;
    try {
      const marker = path.join(cockpitCodexHome(), ".cockpit_codex_auth.json");
      const stamp = (await fs.stat(marker).catch(() => undefined))?.mtimeMs ?? 0;
      if (stamp === lastProjection && Date.now() < nextDirectoryRead) return;
      lastProjection = stamp;
      nextDirectoryRead = Date.now() + 60_000;
      if (await CockpitTools.installed() && !quitting) await accounts.syncCockpit(false);
    } catch {
      // Keep the last known accounts when the desktop client is starting or offline.
      // Marker and native account verification still run before each authenticated use.
      nextDirectoryRead = Date.now() + 30_000;
    } finally { syncing = false; }
  };
  await autoSyncCockpit();
  const nativeHomes = new Map<string, typeof store.data.jobs>();
  for (const job of store.data.jobs)
    if (job.historySource?.storage === "sqlite" && !job.desktopSync) {
      const home = store.jobHome(job.id);
      nativeHomes.set(home, [...(nativeHomes.get(home) || []), job]);
    }
  for (const [home, jobs] of nativeHomes) {
    if (
      jobs.some(
        (j) =>
          !["completed", "failed", "paused", "cancelled"].includes(j.state),
      )
    )
      continue;
    try {
      await Rpc.assertHomeIdle(home);
      const missing = await rebaseNativeHome(home);
      for (const job of jobs)
        if (missing.has(job.threadId!) && !job.historySource!.issue)
          job.historySource!.issue =
            "源会话日志已缺失；已恢复完整缓存供阅读，CLI 续接需要原始日志。";
    } catch (error) {
      for (const job of jobs)
        if (!job.historySource!.issue)
          job.historySource!.issue = `导入副本暂时不可续接：${redact(error)}`;
    }
  }
  if (nativeHomes.size) await store.save();
  const importer = new AccountImport(accounts, store);
  scheduler = new Scheduler(
    store,
    accounts,
    {
      cli: (ctx) => new SubagentWorker(ctx),
      desktop: (ctx) => new DesktopWorker(ctx, store, accounts, scripts),
    },
    (job) => recoverJob(job, store, accounts, scripts),
    async (job) => {
      if (providerOf(job) === "gemini") return;
      await existing.assertManagedSafe(job);
      await desktopSync.prepare(job);
      if (job.historySource?.storage === "sqlite" && !job.desktopSync) {
        const home = store.jobHome(job.id);
        await Rpc.assertHomeIdle(home);
        await rebaseNativeHome(home);
      }
    },
    process.platform==="win32"?new RecoveryDomains(store):undefined,
  );
  let nativeFollowups:Promise<NativeFollowups>|undefined;
  const followups=()=>nativeFollowups ||= NativeFollowups.open(scheduler).catch(error=>{
    nativeFollowups=undefined;throw error;
  });
  let nativeCreations:Promise<NativeCreations>|undefined;
  const creations=()=>nativeCreations ||= followups().then(service=>new NativeCreations(scheduler,service.identity)).catch(error=>{
    nativeCreations=undefined;throw error;
  });
  const workflowReports = new WorkflowReports(scheduler.chats, () => store.data.jobs);
  const telegram = new WindowsTelegram({
    root: dataRoot,
    transport: createTelegramTransport((url, init) => net.fetch(url, init)),
    cipher: { encrypt: value => safeStorage.encryptString(value), decrypt: value => safeStorage.decryptString(value) },
    text: nativeText,
  });
  await telegram.load(scheduler.snapshot());
  const deliveryPlans = new DeliveryPlans(dataRoot);
  const deliveryBatches = new DeliveryBatches({
    root: dataRoot, target: id => scheduler.deliveryTarget(id),
    verify: (id, signal, expected) => scheduler.checkDelivery(id, "manual", signal, expected),
    invalidate: (id, revision, reportId, reason) => scheduler.flagDeliveryEvidence(id, revision, reportId, reason),
  });
  const vaults = new Vaults({root: dataRoot, scripts, target: id => scheduler.deliveryTarget(id),
    invalidate: (id, revision, reportId, reason) => scheduler.flagDeliveryEvidence(id, revision, reportId, reason),
    protect: directory => protectDataDirectory(path.join(scripts, "protect-directory.ps1"), directory), text: nativeText,
    report:error=>scheduler.log(error,"warning")});
  const checkpoints=new Checkpoints({root:dataRoot,target:id=>scheduler.deliveryTarget(id),lookup:id=>{const job=store.data.jobs.find(j=>j.id===id);if(!job)throw Error("任务不存在");return job;},withRepository:(cwd,action)=>desktop.withRepository(cwd,action),admit:value=>scheduler.addCheckpointTask(value),
    protect:directory=>protectDataDirectory(path.join(scripts,"protect-directory.ps1"),directory),report:error=>scheduler.log(error,"warning")});
  const handoffs=new Handoffs({root:dataRoot,target:id=>scheduler.deliveryTarget(id),checkpoint:id=>checkpoints.handoffSource(id),withRepository:(cwd,action)=>desktop.withRepository(cwd,action),protect:directory=>protectDataDirectory(path.join(scripts,"protect-directory.ps1"),directory),report:error=>scheduler.log(error,"warning"),admit:value=>scheduler.addHandoffTask(value),findContinuation:(entryId,workspaceId)=>store.data.jobs.find(job=>job.handoff?.id===entryId&&job.handoff.workspaceId===workspaceId),lookup:id=>{const job=store.data.jobs.find(item=>item.id===id);if(!job)throw Error("任务不存在");return job;}});
  const windowsContext = new WindowsContext({ root: dataRoot,
    project: id => windowsWorkbench.store.read().projects.find(project => project.id === id),
  });
  const windowsWorkbench: WindowsWorkbench = new WindowsWorkbench({ root: dataRoot, scheduler, legacyProjects: () => desktop.data.projects,
    changed: () => scheduler.changed(),
    withProjectOpen: (projectId, action) => windowsWorkActions.withProjectOpen(projectId, action),
    validateReviewEvidence: async (run, evidence) => {
      const owner = windowsWorkbench.store.read().items.find(item => item.runs.some(candidate => candidate.id === run.id));
      for (const entry of evidence) {
        const record = await windowsVerification.detail(entry.id), comparison = await windowsVerification.compare(entry.id);
        if (!owner || record.association?.workId !== owner.id || record.association.runId !== run.id || record.association.sourceFingerprint !== run.fingerprint ||
            record.evidenceSha256 !== entry.sha256 || verificationRecordDigest(record) !== entry.sha256 || record.status !== "passed" || !record.outputComplete ||
            comparison.status !== "current" || comparison.associationCurrent !== true)
          throw Error("所选程序验收证据不属于本次运行、已经变化或尚未通过。请重新运行并核对。");
      }
    },
    resolveContext: async (ids, projectId) => {
      const packs = await Promise.all(ids.map(id => windowsContext.get(id)));
      if (packs.some(pack => pack.projectId !== projectId || pack.archivedAt)) throw Error("所选上下文包不属于当前项目，或已经归档。请重新选择。");
      const prompt = contextPrompt(packs);
      if (prompt.length > 65000) throw Error("本次上下文超过 65000 字符，请缩小资料范围后准备执行。");
      return prompt;
    },
  });
  if (isWindows) await windowsWorkbench.load().catch(error => scheduler.log(error, "warning"));
  const windowsVerification = new WindowsVerification({ root: dataRoot, workerFile: path.join(__dirname, "windows-verification-worker.cjs"), changed: () => scheduler.changed(),
    acquireLease: (cwd, ownerId) => scheduler.acquireWindowsProjectLease(cwd, ownerId),
    validateAssociation: async (association, cwd) => {
      if (association.team) {
        const identity = association.team;
        if (association.workId !== identity.jobId || association.runId || association.sourceFingerprint) throw Error("团队验收关联必须使用当前主会话与精确任务尝试");
        const job = store.data.jobs.find(item => item.id === identity.jobId);
        const task = job?.teamExecution?.tasks.find(item => item.id === identity.taskId);
        const attempt = task?.attempts.find(item => item.id === identity.attemptId);
        if (!job || job.agentOrigin || job.mode !== "cli" || !task || !attempt || task.currentRevision !== identity.revision ||
            task.currentAttemptId !== attempt.id || attempt.revision !== identity.revision || attempt.taskId !== task.id ||
            attempt.contract.id !== task.id || attempt.contract.revision !== identity.revision || task.cancelledAt || task.staleReason)
          throw Error("团队验收关联的任务版本或尝试已变化，请重新选择");
        const child = job.subagentTeam?.agents.find(agent => agent.id === attempt.agentId)?.job;
        if (attempt.process !== "exited" || attempt.scopeHeld || attempt.exitConfirmedAt === undefined ||
            job.recoveryRequired || job.autoRecovery || job.teamExecution?.recoveryIssue ||
            child?.recoveryRequired || child?.autoRecovery || child?.completionPending)
          throw Error("请先确认团队尝试真实退出并完成恢复，再执行或接受验收");
        const teamVersion = job.teamExecution?.revision;
        const [workspace, selected] = await Promise.all([fs.realpath(job.cwd), fs.realpath(cwd)]);
        if (store.data.jobs.find(item => item.id === identity.jobId) !== job || job.teamExecution?.revision !== teamVersion ||
            job.recoveryRequired || job.autoRecovery || job.teamExecution?.recoveryIssue || child?.recoveryRequired || child?.autoRecovery || child?.completionPending)
          throw Error("验收关联在目录核对期间变化，请重新预览");
        const canonical = (value: string) => process.platform === "win32" ? value.toLowerCase() : value;
        if (canonical(workspace) !== canonical(selected)) throw Error("验收目录与团队任务工作区不一致");
        return;
      }
      const view = await windowsWorkbench.item(association.workId), run = association.runId ? view.item.runs.find(run => run.id === association.runId) : undefined;
      if (association.runId && (!run || association.sourceFingerprint !== run.fingerprint)) throw Error("验收关联的目标运行已变化，请重新选择。");
      const directory = run?.frozen.project.cwd ?? view.project.cwd;
      if ((await fs.realpath(directory)).toLowerCase() !== (await fs.realpath(cwd)).toLowerCase()) throw Error("验收目录与目标运行的目录不一致。");
      const jobs = run?.jobs.map(link => store.data.jobs.find(job => job.id === link.jobId)) ?? [];
      if (jobs.some(job => !job || job.recoveryRequired || job.completionPending || job.autoRecovery || ["queued", "waiting", "preparing", "running", "pausing", "rotating", "watching"].includes(job.state)))
        throw Error("请先停止本次目标的运行并完成恢复，再执行程序验收。");
    },
  });
  if (isWindows) await windowsVerification.load().catch(error => scheduler.log(error, "warning"));
  if (isWindows) scheduler.teamEvidence = { detail: id => windowsVerification.detail(id), compare: id => windowsVerification.compare(id) };
  const windowsWorkActions: WindowsWorkActions = new WindowsWorkActions({ root: dataRoot, workbench: windowsWorkbench, jobs: () => store.data.jobs,
    acquireLease: (cwd, ownerId) => scheduler.acquireWindowsProjectLease(cwd, ownerId), changed: () => scheduler.changed(),
    resolveExternalReviewRepair: (reference, source) => windowsFeedback.resolveRework(reference, source),
    resolveComparisonRepair: (reference, source) => windowsRunComparisons.resolveRework(reference, source),
    resolveDeliveryRepair: (reference, source) => windowsDeliveries.resolveRework(reference, source),
    resolveVerificationRepair: async (evidence, source) => {
      const record = await windowsVerification.detail(evidence.id);
      if (record.association?.workId !== source.workId || record.association.runId !== source.runId || record.evidenceSha256 !== evidence.sha256)
        throw Error("返工证据不属于所选目标运行，请重新选择真实验收记录。");
      return windowsVerification.repair({ id: evidence.id, evidenceSha256: evidence.sha256 });
    },
  });
  const windowsWorkviews = new WindowsWorkviews(dataRoot);
  const windowsContinuity = new WindowsContinuity(dataRoot, { readWorkbench: () => windowsWorkbench.read(), snapshot: () => scheduler.snapshot(), knowledge: { read: () => windowsContext.list(), save: input => windowsContext.saveNote(input) } });
  const windowsNavigation = new WindowsWorkNavigation({ readWorkbench: () => windowsWorkbench.read(), snapshot: () => scheduler.snapshot(), readContinuity: () => windowsContinuity.read(), readContext: () => windowsContext.list() });
  const windowsProjectBudgets = new WindowsProjectBudgets({ root: dataRoot, projects: () => windowsWorkbench.store.read().projects, jobs: () => store.data.jobs, activeJobs: () => scheduler.windowsActiveJobs(), acquireLease: (cwd, ownerId) => scheduler.acquireWindowsProjectLease(cwd, ownerId), changed: () => scheduler.changed() });
  if (isWindows) { scheduler.windowsBudget = windowsProjectBudgets.hooks; await windowsProjectBudgets.load().catch(error => scheduler.log(error, "warning")); }
  const windowsBaselines = new WindowsBaselines({ root: dataRoot, item: id => windowsWorkbench.item(id), acquireLease: (cwd, ownerId) => scheduler.acquireWindowsProjectLease(cwd, ownerId) });
  const windowsTraceability = new WindowsTraceability({ root: dataRoot, item: id => windowsWorkbench.item(id), acquireLease: (cwd, ownerId) => scheduler.acquireWindowsProjectLease(cwd, ownerId) });
  const windowsRunComparisons = new WindowsRunComparisons({ root: dataRoot, item: id => windowsWorkbench.item(id), jobs: () => store.data.jobs });
  const windowsWorkBatches = new WindowsWorkBatches({ root: dataRoot, workbench: windowsWorkbench, changed: () => scheduler.changed() });
  const windowsDeliveries = new WindowsDeliveries({ root: dataRoot, scripts, changed: () => scheduler.changed(),
    acquireLease: (cwd, ownerId) => scheduler.acquireWindowsProjectLease(cwd, ownerId),
    source: async ({ workId, runId }) => {
      const view = await windowsWorkbench.item(workId), run = view.item.runs.find(run => run.id === runId), runView = view.runs.find(run => run.runId === runId);
      if (!run || !runView) throw Error("交付关联的目标运行不存在");
      const review = view.item.reviews.filter(value => value.runId === runId && !value.stepId).at(-1);
      const jobs = run.jobs.map(link => { const job = store.data.jobs.find(job => job.id === link.jobId); if (!job) throw Error("交付关联的执行任务不存在"); return structuredClone(job); });
      return { project: view.project, item: view.item, runView, jobs,
        contextPacks: await Promise.all(run.frozen.item.contextPackIds.map(id => windowsContext.get(id))),
        verification: await Promise.all((review?.verificationEvidence ?? []).map(evidence => windowsVerification.detail(evidence.id))),
      };
    },
  });
  const windowsMilestones = new WindowsMilestones({ root: dataRoot, scripts, changed: () => scheduler.changed(),
    project: async id => (await windowsWorkbench.read()).projects.find(project => project.id === id),
    items: async projectId => (await windowsWorkbench.read()).items.filter(item => item.projectId === projectId),
    delivery: ref => windowsDeliveries.packageSource(ref),
  });
  const windowsMigrationWriter = new WindowsMigrationDomainWriter({ root: dataRoot, workbench: windowsWorkbench.store, context: windowsContext, changed: () => scheduler.changed() });
  const windowsMigration = new WindowsMigration({ root: dataRoot, scripts, changed: () => scheduler.changed(),
    acquireLease: (cwd, ownerId) => scheduler.acquireWindowsProjectLease(cwd, ownerId),
    domains: {
      ...windowsMigrationSources({
        workbench: async () => { const value = await windowsWorkbench.read(); if (value.issue) throw Error(value.issue); return windowsWorkbench.store.read(); },
        context: () => windowsContext.list(), deliveries: () => windowsDeliveries.read(), milestones: projectId => windowsMilestones.read({ projectId }),
        delivery: reference => windowsDeliveries.packageSource({ id: reference.id, manifestSha256: reference.manifestSha256 }),
        milestone: reference => windowsMilestones.packageSource({ id: reference.id, manifestSha256: reference.manifestSha256 }),
      }),
      inspect: plan => windowsMigrationWriter.inspect(plan), apply: input => windowsMigrationWriter.apply(input), status: requestId => windowsMigrationWriter.status(requestId),
    },
  });
  const windowsStorage = new WindowsStorage({ root: dataRoot, changed: () => scheduler.changed() });
  const windowsFeedback = new WindowsFeedback({ root: dataRoot, scripts, changed: () => scheduler.changed(), delivery: reference => windowsDeliveries.packageSource(reference), item: id => windowsWorkbench.item(id) });
  const windowsEvidenceSearch = new WindowsEvidenceSearch({ root: dataRoot, providers: windowsEvidenceSources({ workbench: () => windowsWorkbench.read(), context: () => windowsContext.list(), verification: () => windowsVerification.read(), deliveries: () => windowsDeliveries.read(), delivery: (id, manifestSha256) => windowsDeliveries.detail({ id, manifestSha256 }), baselines: () => windowsBaselines.list() }) });
  const windowsPlaybooks = new WindowsPlaybooks({ root: dataRoot, workbench: {
    read: () => windowsWorkbench.read(), item: id => windowsWorkbench.item(id), create: value => windowsWorkbench.create(value),
    lookupCreation: async value => {
      const command = windowsWorkItemCreateSchema.parse(value);
      // read() also fails if disk state is uncertain; absence is never inferred
      // from an unavailable store or a failed renderer response.
      await windowsWorkbench.read();
      const receipt = windowsWorkbench.store.receipt("item.create", command);
      return receipt ? (await windowsWorkbench.item(receipt.targetId)).item : undefined;
    },
  } });
  const windowsProjectSetup = new WindowsProjectAssessment({ root: dataRoot,
    project: id => { const project = windowsWorkbench.store.read().projects.find(project => project.id === id); if (!project) throw Error("项目配置不存在"); return project; },
    snapshot: () => scheduler.snapshot(), cliReady: () => cliSetup.state.phase === "ready", item: id => windowsWorkbench.item(id),
  });
  const windowsBlueprints = new WindowsBlueprints({ root: dataRoot, assessment: windowsProjectSetup, changed: () => scheduler.changed(),
    acquireLease: (cwd, ownerId) => scheduler.acquireWindowsProjectLease(cwd, ownerId),
    workbench: {
      read: () => windowsWorkbench.read(), item: id => windowsWorkbench.item(id), create: input => windowsWorkbench.create(input),
      lookupCreation: async input => { await windowsWorkbench.read(); const receipt = windowsWorkbench.store.receipt("item.create", windowsWorkItemCreateSchema.parse(input)); return receipt ? (await windowsWorkbench.item(receipt.targetId)).item : undefined; },
    },
  });
  const windowsRoutines = new WindowsRoutines({ root: dataRoot, playbooks: windowsPlaybooks, ready: () => scheduler.runtimeReady(), changed: () => scheduler.changed(), workbench: {
    read: () => windowsWorkbench.read(), item: id => windowsWorkbench.item(id), create: value => windowsWorkbench.create(value),
    prepareRun: value => windowsWorkbench.prepareRun(value), startRun: value => windowsWorkbench.startRun(value),
    lookupCreation: async value => {
      await windowsWorkbench.read(); const receipt = windowsWorkbench.store.receipt("item.create", windowsWorkItemCreateSchema.parse(value));
      return receipt ? (await windowsWorkbench.item(receipt.targetId)).item : undefined;
    },
  } });
  if (consistencyStartupIssue) scheduler.log(consistencyStartupIssue, "warning");
  windowsConsistency.setSources(windowsConsistencySources({ workbench: () => windowsWorkbench.read(), context: () => windowsContext.list(), playbooks: () => windowsPlaybooks.list(), routines: () => windowsRoutines.read(), actions: () => windowsWorkActions.read(), batches: () => windowsWorkBatches.read(), budgets: () => windowsProjectBudgets.read(), continuity: () => windowsContinuity.read(), deliveries: () => windowsDeliveries.read(), verification: () => windowsVerification.read(), jobs: () => store.data.jobs, blueprints: () => windowsBlueprints.read(), migration: () => windowsMigration.read(), storage: () => windowsStorage.read(), feedback: () => windowsFeedback.read(),
    milestones: async () => {
      const workspace = await windowsWorkbench.read(), results = await Promise.all(workspace.projects.map(project => windowsMilestones.read({ projectId: project.id })));
      return { revision: Math.max(0, ...results.map(value => value.revision)), plans: results.flatMap(value => value.plans), issue: results.find(value => value.issue)?.issue,
        packages: { revision: Math.max(0, ...results.map(value => value.packages.revision)), entries: results.flatMap(value => value.packages.entries), exports: results.flatMap(value => value.packages.exports), issue: results.find(value => value.packages.issue)?.packages.issue } };
    },
  }));
  scheduler.runtimeReady = provider => (provider === "gemini" || cliSetup.state.phase === "ready") &&
    (!isWindows || (!quitting && windowsShutdown.view().state !== "failed" && windowsVerification.dispatchReady()));
  const operationsHistory=new OperationsHistory({root:dataRoot,worker:path.join(__dirname,"operations-worker.cjs"),report:issue=>scheduler.log(issue,"warning")});
  try{await operationsHistory.start(scheduler.operationsObservation());}catch(error){operationsHistory.pause(error);}
  scheduler.on("operationsObserved",()=>{
    if(operationsHistory.view().phase==="failed")return;
    try{operationsHistory.observe(scheduler.operationsObservation());}catch(error){operationsHistory.pause(error);}
  });
  const schedules = new Schedules(desktop, scheduler, () =>
    scheduler.changed(),
  );
  const existing = new ExistingSessions(
    store,
    scheduler,
    new WindowsExistingDriver(path.join(dataRoot, "session-requests"), scripts),
  );
  const history = new History(store, scheduler.chats);
  const desktopSync = new DesktopSync(store, scheduler);
  desktopSync.start();
  const attachments = new Attachments(store.root);
  const backgroundHistory = new BackgroundHistoryImport(
    store,
    desktop,
    path.join(__dirname, "history-import-worker.cjs"),
    () => scheduler.changed(),
  );
  await backgroundHistory.load();
  const dirtyChats = new Set<string>();
  const watchedChats = new Set<string>();
  let chatPushTimer: ReturnType<typeof setTimeout> | undefined;
  scheduler.on("chatChanged", (id: string) => {
    if (!watchedChats.has(id)) return;
    dirtyChats.add(id);
    if (chatPushTimer) return;
    chatPushTimer = setTimeout(() => {
      chatPushTimer = undefined;
      const ids = [...dirtyChats];
      dirtyChats.clear();
      if (!window || window.isDestroyed() || !window.isVisible()) return;
      for (const id of ids)
        void scheduler.chats
          .read(id)
          .then((page) => {
            if (window && !window.isDestroyed())
              window.webContents.send("relay:chat", { id, page });
          })
          .catch((error) => scheduler.log(error, "error"));
    }, 50);
  });
  for (const j of store.data.jobs)
    if (j.recoveryRequired && j.accountId && j.mode === "desktop")
      accounts.busy.add(j.accountId);
  let sleepBlocker: number | undefined;
  scheduler.on("snapshot", (snapshot) => {
    if (isWindows) updateWindowsShell(snapshot);
    telegram.observe(snapshot,id=>scheduler.notificationSettled(id));
    if (window && !window.isDestroyed())
      window.webContents.send("relay:snapshot", snapshot);
    const notices = notifications.update(snapshot.jobs,snapshot.approvals,id=>scheduler.notificationSettled(id));
    if (desktop.data.preferences.notifications && !window?.isFocused() && Notification.isSupported()) {
      for (const event of notices) {
        if (isWindows && !windowsNotificationPolicy(windowsSettings.view().preferences,
          event.kind === "completed" ? "completed" : "attention", new Date(), desktop.data.preferences.notifications).allowed) continue;
        const job = store.data.jobs.find(j=>j.id===event.id);
        if (!job) continue;
        const showNotice = () => {
          const notice = new Notification({title:nativeText(event.kind === "completed" ? "Codex 已完成本轮任务" : "Codex 需要你的处理"),body:desktop.data.preferences.privateNotifications ? "Supercode" : job.title});
          notice.on("click",()=>{if(!window||window.isDestroyed())return;if(window.isMinimized())window.restore();window.show();window.focus();window.webContents.send("relay:open-job",job.id);});
          if (isWindows) notice.once("failed", () => scheduler.log("Windows 未能显示通知，请检查系统通知设置", "warning"));
          notice.show();
        };
        if (isWindows) { try { showNotice(); } catch { scheduler.log("Windows 通知当前不可用", "warning"); } }
        else showNotice();
      }
    }
    const running = desktop.data.preferences.preventSleep !== false && store.data.jobs.some((j) =>
      ["preparing", "running", "pausing", "rotating", "watching"].includes(
        j.state,
      ),
    );
    if (running && sleepBlocker === undefined)
      sleepBlocker = powerSaveBlocker.start("prevent-app-suspension");
    if (!running && sleepBlocker !== undefined) {
      powerSaveBlocker.stop(sleepBlocker);
      sleepBlocker = undefined;
    }
  });
  const catalog = new Catalog(
    path.join(dataRoot, "cli-profile"),
    () => store.data.settings.cliPath,
    (update) => {
      if (window && !window.isDestroyed())
        window.webContents.send("relay:catalog-login", update);
    },
  );
  const readWindowsSystem = async (): Promise<WindowsSystemView> => {
    const [about, health] = await Promise.all([windowsHealth.about(), windowsHealth.read()]);
    return { available: isWindows, settings: windowsSettings.view(), startup: windowsStartup.read(),
      presence: windowsPresence(scheduler.snapshot()), recovery: windowsRecovery.view(), shutdown: windowsShutdown.view(), about, health };
  };
  const previewWindowsSupport = async () => {
    const [about, health] = await Promise.all([windowsHealth.about(), windowsHealth.read()]);
    return windowsSupport.preview({ snapshot: scheduler.snapshot(), about, health, recovery: windowsRecovery.view(), shutdown: windowsShutdown.view() });
  };
  const exportWindowsSupport = async (id: string) => {
    const report = windowsSupport.read(id);
    const result = await dialog.showSaveDialog(window!, { title: nativeText("导出支持诊断报告"), defaultPath: "supercode-support.json", filters: [{ name: "JSON", extensions: ["json"] }] });
    if (result.canceled || !result.filePath) return { saved: false };
    const destination = path.join(await fs.realpath(path.dirname(result.filePath)), path.basename(result.filePath));
    assertSupportDestination(realDataRoot, destination);
    await atomicWrite(destination, JSON.stringify(report, null, 2));
    return { saved: true };
  };
  const command = async (name: string, args?: unknown): Promise<unknown> => {
    if (typeof name !== "string" || name.length > 100) throw Error("命令名称无效");
    if (name.startsWith("windows.") && !isWindows && name !== "windows.verification.read") throw Error("此功能仅支持 Windows");
    const shutdownRead = ["windows.system.read", "windows.shutdown.read", "windows.health.read", "windows.support.preview"].includes(name);
    if (quitting && !shutdownRead) throw new Error("正在保存并退出");
    if (isWindows && windowsShutdown.view().state === "failed" && !windowsCommandAllowedAfterShutdownFailure(name, args))
      throw Error("安全退出尚未完成，请检查退出进度并重试退出；不会启动新任务。");
    const geminiAccountCommand = ["account.refresh", "account.models"].includes(name) && typeof args === "string" && store.data.accounts.some(a => a.id === args && providerOf(a) === "gemini");
    if (!geminiAccountCommand && cliSetup.state.phase !== "ready" && [
      "account.login", "account.refresh", "account.models", "catalog.operation",
      "terminal.open", "chat.goal.create", "chat.goal.read", "chat.goal.update",
      "chat.fork", "chat.branchAt", "chat.agent.open",
    ].includes(name)) throw Error("Codex CLI 正在准备，请稍后重试");
    if (name.startsWith("windows.continuity.")) return windowsContinuity.handle(name, args);
    if (name.startsWith("windows.navigation.")) return windowsNavigation.handle(name, args);
    if (name.startsWith("windows.workviews.")) return windowsWorkviews.handle(name, args);
    switch (name) {
      case "team.plan": return scheduler.teamCommand("plan", args);
      case "team.preview": return scheduler.teamCommand("preview", args);
      case "team.read": return scheduler.teamCommand("read", args);
      case "team.control": return scheduler.teamCommand("control", args);
      case "team.claim": return scheduler.teamCommand("claim", args);
      case "team.repair": return scheduler.teamCommand("repair", args);
      case "team.budget": return scheduler.teamCommand("budget", args);
      case "team.recheck": return scheduler.teamCommand("recheck", args);
      case "windows.workbench.read": return windowsWorkbench.read();
      case "windows.workbench.item.read": return windowsWorkbench.item(z.object({ id: idSchema }).strict().parse(args).id);
      case "windows.workbench.item.history": return windowsWorkbench.history(z.object({ id: idSchema }).strict().parse(args).id);
      case "windows.workbench.project.create": return windowsWorkbench.projectCreate(args);
      case "windows.workbench.project.patch": return windowsWorkbench.projectPatch(args);
      case "windows.workbench.project.relocate": return windowsWorkbench.projectRelocate(args);
      case "windows.workbench.item.create": return windowsWorkbench.create(args);
      case "windows.workbench.item.patch": return windowsWorkbench.patch(args);
      case "windows.workbench.item.archive": return windowsWorkbench.archive(args);
      case "windows.workbench.run.prepare": return windowsWorkbench.prepareRun(args);
      case "windows.workbench.run.start": return windowsWorkbench.startRun(args);
      case "windows.workbench.run.pause": return windowsWorkbench.pauseRun(args);
      case "windows.workbench.run.retryAdmission": return windowsWorkbench.retryAdmission(args);
      case "windows.workbench.gate.approve": return windowsWorkbench.approveGate(args);
      case "windows.workbench.review.submit": return windowsWorkbench.review(args);
      case "windows.workbench.decision.add": return windowsWorkbench.decision(args);
      case "windows.workActions.read": return windowsWorkActions.read();
      case "windows.workActions.adopt.preview": return windowsWorkActions.previewAdopt(args);
      case "windows.workActions.rework.preview": return windowsWorkActions.previewRework(args);
      case "windows.workActions.restore.preview": return windowsWorkActions.previewRestore(args);
      case "windows.workActions.apply": return windowsWorkActions.apply(args);
      case "windows.workActions.retry": return windowsWorkActions.retry(args);
      case "windows.workActions.discard": return windowsWorkActions.discard(args);
      case "windows.workActions.project.close.preview": return windowsWorkActions.previewClose(args);
      case "windows.workActions.project.close": return windowsWorkActions.closeProject(args);
      case "windows.workActions.project.reopen": return windowsWorkActions.reopenProject(args);
      case "windows.workviews.read":
      case "windows.workviews.reload":
      case "windows.workviews.view.save":
      case "windows.workviews.view.remove":
      case "windows.workviews.session.save":
      case "windows.workviews.attention.save":
      case "windows.workviews.visit":
      case "windows.workviews.history.move":
      case "windows.workviews.history.remove": return windowsWorkviews.handle(name, args);
      case "windows.routines.read": return windowsRoutines.read();
      case "windows.routines.export": {
        const document = await windowsRoutines.exportHistory(args);
        const result = await dialog.showSaveDialog(window!, { title: nativeText("导出周期历史"), defaultPath: document.fileName, filters: [{ name: "JSON", extensions: ["json"] }] });
        if (result.canceled || !result.filePath) return { saved: false };
        const destination = path.join(await fs.realpath(path.dirname(result.filePath)), path.basename(result.filePath));
        assertSupportDestination(realDataRoot, destination); await atomicWrite(destination, document.content); return { saved: true, sha256: document.sha256 };
      }
      case "windows.routines.preview": return windowsRoutines.preview(args);
      case "windows.routines.save": return windowsRoutines.save(args);
      case "windows.routines.control": return windowsRoutines.control(args);
      case "windows.routines.run.preview": return windowsRoutines.previewRun(args);
      case "windows.routines.run": return windowsRoutines.run(args);
      case "windows.routines.retry": return windowsRoutines.retry(args);
      case "windows.routines.resolve": return windowsRoutines.resolve(args);
      case "windows.consistency.read": return windowsConsistency.read();
      case "windows.consistency.scan": return windowsConsistency.scan();
      case "windows.consistency.repair.preview": return windowsConsistency.previewRepair(args);
      case "windows.consistency.repair.stage": return windowsConsistency.stageRepair(args);
      case "windows.consistency.repair.cancel": return windowsConsistency.cancel(args);
      case "windows.consistency.restart": {
        const state = await windowsConsistency.read();
        if (!state.repairs.some(repair => ["staged", "applying"].includes(repair.state))) throw Error("当前没有已确认的待重启恢复计划。");
        restartAfterShutdown = true; setImmediate(() => app.quit()); return { restarting: true };
      }
      case "windows.consistency.export": {
        const document = await windowsConsistency.export(args);
        const result = await dialog.showSaveDialog(window!, { title: nativeText("导出本次检查"), defaultPath: document.fileName, filters: [{ name: "JSON", extensions: ["json"] }] });
        if (result.canceled || !result.filePath) return { saved: false };
        const destination = path.join(await fs.realpath(path.dirname(result.filePath)), path.basename(result.filePath));
        assertSupportDestination(realDataRoot, destination); await atomicWrite(destination, document.content); return { saved: true, sha256: document.sha256 };
      }
      case "windows.projectBudgets.read": return windowsProjectBudgets.read();
      case "windows.projectBudgets.preview": return windowsProjectBudgets.preview(args);
      case "windows.projectBudgets.save": return windowsProjectBudgets.save(args);
      case "windows.projectBudgets.override": return windowsProjectBudgets.override(args);
      case "windows.projectBudgets.reset": return windowsProjectBudgets.resetPeriod(args);
      case "windows.projectBudgets.reconcile": return windowsProjectBudgets.reconcile(args);
      case "windows.traceability.read": return windowsTraceability.read(args);
      case "windows.traceability.inspect": return windowsTraceability.inspectTrace(args);
      case "windows.traceability.map": return windowsTraceability.saveMap(args);
      case "windows.traceability.audit": return windowsTraceability.audit(args);
      case "windows.runComparisons.read": return windowsRunComparisons.read(args);
      case "windows.runComparisons.preview": return windowsRunComparisons.preview(args);
      case "windows.runComparisons.conclude": return windowsRunComparisons.conclude(args);
      case "windows.runComparisons.rework": return windowsRunComparisons.rework(args);
      case "windows.runComparisons.export": {
        const document = await windowsRunComparisons.export(args);
        const result = await dialog.showSaveDialog(window!, { title: nativeText("导出比较结论"), defaultPath: document.fileName, filters: [{ name: "JSON", extensions: ["json"] }] });
        if (result.canceled || !result.filePath) return { saved: false };
        const destination = path.join(await fs.realpath(path.dirname(result.filePath)), path.basename(result.filePath));
        assertSupportDestination(realDataRoot, destination); await atomicWrite(destination, document.content); return { saved: true, sha256: document.sha256 };
      }
      case "windows.traceability.export": {
        const document = await windowsTraceability.export(args);
        const result = await dialog.showSaveDialog(window!, { title: nativeText("导出追溯结论"), defaultPath: document.fileName, filters: [{ name: "JSON", extensions: ["json"] }] });
        if (result.canceled || !result.filePath) return { saved: false };
        const destination = path.join(await fs.realpath(path.dirname(result.filePath)), path.basename(result.filePath));
        assertSupportDestination(realDataRoot, destination); await atomicWrite(destination, document.content); return { saved: true, sha256: document.sha256 };
      }
      case "windows.baselines.read": return windowsBaselines.list(args);
      case "windows.baselines.detail": return windowsBaselines.detail(z.object({ id: idSchema }).strict().parse(args).id);
      case "windows.baselines.preview": return windowsBaselines.preview(args);
      case "windows.baselines.capture": return windowsBaselines.capture(args);
      case "windows.baselines.compare": return windowsBaselines.compare(args);
      case "windows.baselines.decision": return windowsBaselines.decision(args);
      case "windows.baselines.archive": return windowsBaselines.archive(args);
      case "windows.baselines.export": {
        const document = await windowsBaselines.export(args);
        const result = await dialog.showSaveDialog(window!, { title: nativeText("导出工作区基线"), defaultPath: document.fileName, filters: [{ name: "JSON", extensions: ["json"] }] });
        if (result.canceled || !result.filePath) return { saved: false };
        const destination = path.join(await fs.realpath(path.dirname(result.filePath)), path.basename(result.filePath));
        assertSupportDestination(realDataRoot, destination); await atomicWrite(destination, document.content); return { saved: true, sha256: document.sha256 };
      }
      case "windows.workBatches.read": return windowsWorkBatches.read();
      case "windows.workBatches.preview": return windowsWorkBatches.preview(args);
      case "windows.workBatches.apply": return windowsWorkBatches.apply(args);
      case "windows.workBatches.retry": return windowsWorkBatches.retry(args);
      case "windows.workBatches.handoff": return windowsWorkBatches.handoff(args);
      case "windows.evidenceSearch.read": return windowsEvidenceSearch.read();
      case "windows.evidenceSearch.query": return windowsEvidenceSearch.query(args);
      case "windows.evidenceSearch.page": return windowsEvidenceSearch.page(args);
      case "windows.evidenceSearch.detail": return windowsEvidenceSearch.detail(args);
      case "windows.evidenceSearch.bookmark": return windowsEvidenceSearch.bookmark(args);
      case "windows.evidenceSearch.remove": return windowsEvidenceSearch.remove(args);
      case "windows.evidenceSearch.export": {
        const document = await windowsEvidenceSearch.export(args);
        const result = await dialog.showSaveDialog(window!, { title: nativeText("导出所选证据正文"), defaultPath: document.fileName, filters: [{ name: "JSON", extensions: ["json"] }] });
        if (result.canceled || !result.filePath) return { saved: false };
        const destination = path.join(await fs.realpath(path.dirname(result.filePath)), path.basename(result.filePath));
        assertSupportDestination(realDataRoot, destination); await atomicWrite(destination, document.content); return { saved: true, sha256: document.sha256 };
      }
      case "windows.storage.read": return windowsStorage.read();
      case "windows.feedback.read": return windowsFeedback.read(args);
      case "windows.feedback.preview": return windowsFeedback.preview(args);
      case "windows.feedback.capture": return windowsFeedback.capture(args);
      case "windows.feedback.detail": return windowsFeedback.detail(args);
      case "windows.feedback.verify": return windowsFeedback.verify(args);
      case "windows.feedback.exportPreview": return windowsFeedback.exportPreview(args);
      case "windows.feedback.exportStatus": return windowsFeedback.exportStatus(args);
      case "windows.feedback.cancel": return windowsFeedback.cancel(z.object({ id: idSchema }).strict().parse(args).id);
      case "windows.feedback.import": return windowsFeedback.importFeedback(args);
      case "windows.feedback.decide": return windowsFeedback.decide(args);
      case "windows.feedback.rework": return windowsFeedback.rework(args);
      case "windows.feedback.import.preview": {
        const input = z.object({ id: idSchema, manifestSha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(args);
        const selected = await dialog.showOpenDialog(window!, { title: nativeText("选择外部审阅反馈"), properties: ["openFile"], filters: [{ name: "JSON", extensions: ["json"] }] });
        if (selected.canceled || !selected.filePaths[0]) return null;
        return windowsFeedback.inspectFeedback({ ...input, text: await readFeedbackText(selected.filePaths[0]) });
      }
      case "windows.feedback.exportFeedback": {
        const document = await windowsFeedback.exportFeedback(args);
        const selected = await dialog.showSaveDialog(window!, { title: nativeText("导出反馈原文与裁决"), defaultPath: document.fileName, filters: [{ name: "JSON", extensions: ["json"] }] });
        if (selected.canceled || !selected.filePath) return { saved: false };
        const destination = path.join(await fs.realpath(path.dirname(selected.filePath)), path.basename(selected.filePath));
        assertSupportDestination(realDataRoot, destination); await atomicWrite(destination, document.content); return { saved: true, sha256: document.sha256 };
      }
      case "windows.storage.scan": return windowsStorage.scan();
      case "windows.storage.preview": return windowsStorage.preview(args);
      case "windows.storage.quarantine": return windowsStorage.quarantine(args);
      case "windows.storage.undo": return windowsStorage.undo(args);
      case "windows.storage.recover": return windowsStorage.recover(args);
      case "windows.storage.purgePreview": return windowsStorage.purgePreview(args);
      case "windows.storage.purge": return windowsStorage.purge(args);
      case "windows.storage.cancel": return windowsStorage.cancel(z.object({ id: idSchema }).strict().parse(args).id);
      case "windows.migration.read": return windowsMigration.read(args);
      case "windows.migration.preview": return windowsMigration.preview(args);
      case "windows.migration.capture": return windowsMigration.capture(args);
      case "windows.migration.detail": return windowsMigration.detail(args);
      case "windows.migration.verify": return windowsMigration.verify(args);
      case "windows.migration.exportPreview": return windowsMigration.exportPreview(args);
      case "windows.migration.exportStatus": return windowsMigration.exportStatus(args);
      case "windows.migration.restore": return windowsMigration.restore(args);
      case "windows.migration.recover": return windowsMigration.recover(args);
      case "windows.migration.history": return windowsMigration.history(args);
      case "windows.migration.cancel": return windowsMigration.cancel(z.object({ id: idSchema }).strict().parse(args).id);
      case "windows.migration.inspect": {
        const input = z.object({ targetName: z.string().trim().min(1).max(120), targetCwd: z.string().min(1).max(32700) }).strict().parse(args);
        const selected = await dialog.showOpenDialog(window!, { title: nativeText("选择项目迁移资料包"), properties: ["openFile"], filters: [{ name: "ZIP", extensions: ["zip"] }] });
        if (selected.canceled || !selected.filePaths[0]) return null;
        return windowsMigration.inspect({ ...input, archive: selected.filePaths[0] });
      }
      case "windows.deliveries.read": return windowsDeliveries.read(args);
      case "windows.deliveries.preview": return windowsDeliveries.preview(args);
      case "windows.deliveries.capture": return windowsDeliveries.capture(args);
      case "windows.deliveries.detail": return windowsDeliveries.detail(args);
      case "windows.deliveries.verify": return windowsDeliveries.verify(args);
      case "windows.deliveries.exportPreview": return windowsDeliveries.exportPreview(args);
      case "windows.deliveries.exportStatus": return windowsDeliveries.exportStatus(args);
      case "windows.deliveries.compare": return windowsDeliveries.compare(args);
      case "windows.deliveries.diff": return windowsDeliveries.diff(args);
      case "windows.deliveries.rework": return windowsDeliveries.rework(args);
      case "windows.deliveries.cancel": return windowsDeliveries.cancel(z.object({ id: idSchema }).strict().parse(args).id);
      case "windows.milestones.read": return windowsMilestones.read(args);
      case "windows.milestones.save": return windowsMilestones.save(args);
      case "windows.milestones.readiness": return windowsMilestones.readiness(args);
      case "windows.milestones.preview": return windowsMilestones.preview(args);
      case "windows.milestones.seal": return windowsMilestones.seal(args);
      case "windows.milestones.detail": return windowsMilestones.detail(args);
      case "windows.milestones.verify": return windowsMilestones.verify(args);
      case "windows.milestones.exportPreview": return windowsMilestones.exportPreview(args);
      case "windows.milestones.exportStatus": return windowsMilestones.exportStatus(args);
      case "windows.milestones.compare": return windowsMilestones.compare(args);
      case "windows.milestones.cancel": return windowsMilestones.cancel(z.object({ id: idSchema }).strict().parse(args).id);
      case "windows.deliveries.export":
      case "windows.milestones.export":
      case "windows.feedback.export":
      case "windows.migration.export": {
        const command = z.object({ requestId: idSchema, previewId: idSchema, fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }).strict().parse(args);
        const service = name === "windows.deliveries.export" ? windowsDeliveries : name === "windows.migration.export" ? windowsMigration : name === "windows.feedback.export" ? windowsFeedback : windowsMilestones;
        const previous = await service.exportStatus(command); if (previous) return previous;
        const result = await dialog.showSaveDialog(window!, { title: nativeText("导出已封存交付"), defaultPath: `relay-delivery-${command.previewId}.zip`, filters: [{ name: "ZIP", extensions: ["zip"] }] });
        if (result.canceled || !result.filePath) return { canceled: true };
        const destination = path.join(await fs.realpath(path.dirname(result.filePath)), path.basename(result.filePath));
        assertSupportDestination(realDataRoot, destination); return service.export({ ...command, destination });
      }
      case "windows.blueprints.read": return windowsBlueprints.read(args);
      case "windows.blueprints.inspect": return windowsBlueprints.inspect(args);
      case "windows.blueprints.preview": return windowsBlueprints.preview(args);
      case "windows.blueprints.apply": return windowsBlueprints.apply(args);
      case "windows.blueprints.retry": return windowsBlueprints.retry(args);
      case "windows.blueprints.discard": return windowsBlueprints.discard(args);
      case "windows.projectSetup.read": return windowsProjectSetup.read();
      case "windows.projectSetup.inspect": return windowsProjectSetup.inspect(idSchema.parse(args));
      case "windows.projectSetup.record": return windowsProjectSetup.record(args);
      case "windows.verification.read": {
        if (isWindows) return windowsVerification.read(args);
        z.object({workId: idSchema.optional(), runId: idSchema.optional()}).strict().parse(args ?? {});
        return {available: false, recipes: {version: 1, revision: 0, recipes: []}, runs: [], issues: ["真实验收执行仅支持 Windows"], maxRuns: 0, dispatchReady: false, recoveryDomains: []};
      }
      case "windows.verification.rescan": return windowsVerification.rescan();
      case "windows.verification.detail": return windowsVerification.detail(z.object({ id: idSchema }).strict().parse(args).id);
      case "windows.verification.preview": return windowsVerification.preview(args);
      case "windows.verification.start": return windowsVerification.start(args);
      case "windows.verification.cancel": return windowsVerification.cancel(z.object({ id: idSchema }).strict().parse(args).id);
      case "windows.verification.recover": return windowsVerification.recover(z.object({ id: idSchema }).strict().parse(args).id);
      case "windows.verification.compare": return windowsVerification.compare(z.object({ id: idSchema }).strict().parse(args).id);
      case "windows.verification.repair": return windowsVerification.repair(args);
      case "windows.verification.recipe.save": return windowsVerification.saveRecipe(args);
      case "windows.verification.recipe.remove": return windowsVerification.removeRecipe(args);
      case "windows.verification.export": {
        const document = await windowsVerification.exportEvidence(args);
        const result = await dialog.showSaveDialog(window!, { title: nativeText("导出验收证据"), defaultPath: document.fileName, filters: [{ name: "JSON", extensions: ["json"] }] });
        if (result.canceled || !result.filePath) return { saved: false };
        const destination = path.join(await fs.realpath(path.dirname(result.filePath)), path.basename(result.filePath));
        assertSupportDestination(realDataRoot, destination); await atomicWrite(destination, document.content); return { saved: true, sha256: document.sha256 };
      }
      case "windows.playbooks.read": return windowsPlaybooks.list();
      case "windows.playbooks.save": return windowsPlaybooks.save(args);
      case "windows.playbooks.archive": return windowsPlaybooks.archive(args);
      case "windows.playbooks.preview": return windowsPlaybooks.preview(args);
      case "windows.playbooks.instantiate": return windowsPlaybooks.instantiate(args);
      case "windows.playbooks.retry": return windowsPlaybooks.retry(args);
      case "windows.playbooks.import": return windowsPlaybooks.import(args);
      case "windows.playbooks.import.preview": {
        const result = await dialog.showOpenDialog(window!, { title: nativeText("导入工作规程"), properties: ["openFile"], filters: [{ name: "Playbook", extensions: ["json"] }] });
        if (result.canceled || !result.filePaths[0]) return null;
        const file = result.filePaths[0], info = await fs.stat(file); if (!info.isFile() || info.size > 2 * 1024 * 1024) throw Error("工作规程文件过大");
        const bytes = await fs.readFile(file); if (bytes.length > 2 * 1024 * 1024) throw Error("工作规程文件过大");
        return windowsPlaybooks.previewImport(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      }
      case "windows.playbooks.export": {
        const document = await windowsPlaybooks.export(args);
        const result = await dialog.showSaveDialog(window!, { title: nativeText("导出工作规程"), defaultPath: "relay-playbook.json", filters: [{ name: "Playbook", extensions: ["json"] }] });
        if (result.canceled || !result.filePath) return { saved: false };
        const destination = path.join(await fs.realpath(path.dirname(result.filePath)), path.basename(result.filePath));
        assertSupportDestination(realDataRoot, destination); await atomicWrite(destination, JSON.stringify(document, null, 2)); return { saved: true };
      }
      case "windows.context.list": return windowsContext.list();
      case "windows.context.note.save": return windowsContext.saveNote(args);
      case "windows.context.archive": return windowsContext.archive(args);
      case "windows.context.preview": return windowsContext.preview(args);
      case "windows.context.capture": return windowsContext.capture(args);
      case "windows.context.pack": return windowsContext.get(idSchema.parse(args));
      case "windows.context.compare": return windowsContext.compare(idSchema.parse(args));
      case "windows.context.search": return windowsContext.search(args);
      case "windows.context.import": return windowsContext.import(args);
      case "windows.context.import.preview": {
        const value = z.object({ projectId: idSchema }).strict().parse(args);
        const result = await dialog.showOpenDialog(window!, { title: nativeText("导入资料包"), properties: ["openFile"], filters: [{ name: "Context package", extensions: ["json"] }] });
        if (result.canceled || !result.filePaths[0]) return null;
        const file = result.filePaths[0], stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw Error("上下文包文件过大");
        const raw = await fs.readFile(file); if (raw.length > 4 * 1024 * 1024) throw Error("上下文包文件过大");
        return windowsContext.previewImport(value.projectId, new TextDecoder("utf-8", { fatal: true }).decode(raw));
      }
      case "windows.context.export": {
        const document = await windowsContext.export(idSchema.parse(args));
        const result = await dialog.showSaveDialog(window!, { title: nativeText("导出资料包"), defaultPath: "relay-context.json", filters: [{ name: "Context package", extensions: ["json"] }] });
        if (result.canceled || !result.filePath) return { saved: false };
        const destination = path.join(await fs.realpath(path.dirname(result.filePath)), path.basename(result.filePath));
        assertSupportDestination(realDataRoot, destination);
        await atomicWrite(destination, JSON.stringify(document, null, 2)); return { saved: true };
      }
      case "windows.system.read": return readWindowsSystem();
      case "windows.health.read": return windowsHealth.read();
      case "windows.settings.save": {
        const result = await windowsSettings.save(args);
        updateWindowsShell();
        return result;
      }
      case "windows.startup.set": return windowsStartup.set(args);
      case "windows.support.preview": return previewWindowsSupport();
      case "windows.support.export": return exportWindowsSupport(z.object({ id: z.string().uuid() }).strict().parse(args).id);
      case "windows.recovery.reload": return windowsRecovery.recover("manual");
      case "windows.shutdown.read": return windowsShutdown.view();
      case "windows.shutdown.retry": {
        if (windowsShutdown.view().state !== "failed") throw Error("当前没有需要重试的退出操作");
        setImmediate(() => app.quit());
        return { requested: true };
      }
      case "windows.notifications.test": {
        const policy = windowsNotificationPolicy(windowsSettings.view().preferences, "attention", new Date(), desktop.data.preferences.notifications);
        if (!policy.allowed) return { delivered: false, reason: policy.reason };
        if (!Notification.isSupported()) return { delivered: false, reason: nativeText("Windows 通知当前不可用") };
        return new Promise<{ delivered: boolean; reason?: string }>(resolve => {
          const notice = new Notification({ title: "Supercode", body: nativeText("这是一条 Windows 测试通知") });
          let settled = false;
          const finish = (delivered: boolean, reason?: string) => {
            if (settled) return; settled = true; clearTimeout(timer);
            notice.removeAllListeners(); resolve({ delivered, ...(reason ? { reason } : {}) });
          };
          const timer = setTimeout(() => finish(false, nativeText("Windows 尚未确认显示通知，请检查系统通知设置")), 5000);
          notice.once("show", () => finish(true));
          notice.once("failed", () => finish(false, nativeText("Windows 未能显示通知，请检查系统通知设置")));
          try { notice.show(); } catch { finish(false, nativeText("Windows 通知当前不可用")); }
        });
      }
      case "windows.preferences.status": return windowsPreferences!.status();
      case "windows.appearance.export": {
        const result = await dialog.showSaveDialog(window!, { title: nativeText("导出外观方案"), defaultPath: "supercode-appearance.json", filters: [{ name: "JSON", extensions: ["json"] }] });
        if (result.canceled || !result.filePath) return { saved: false };
        const destination = path.join(await fs.realpath(path.dirname(result.filePath)), path.basename(result.filePath));
        assertSupportDestination(realDataRoot, destination);
        await atomicWrite(destination, JSON.stringify(windowsPreferences!.exportAppearance(), null, 2));
        return { saved: true };
      }
      case "windows.appearance.preview": {
        const result = await dialog.showOpenDialog(window!, { title: nativeText("选择外观方案"), properties: ["openFile"], filters: [{ name: "JSON", extensions: ["json"] }] });
        if (result.canceled || !result.filePaths[0]) return null;
        return windowsPreferences!.previewAppearance(await readWindowsAppearanceFile(result.filePaths[0]));
      }
      case "windows.appearance.apply": {
        await windowsPreferences!.importAppearance(args);
        applyDesktopPreferences(); scheduler.changed();
        return { status: windowsPreferences!.status(), desktop: desktop.data };
      }
      case "delivery.plans": return deliveryPlans.list();
      case "delivery.plan.save": return deliveryPlans.save(args);
      case "delivery.plan.remove": return deliveryPlans.remove(args);
      case "delivery.plan.apply": {
        const a = z.object({planId: z.string().uuid(), planRevision: z.number().int().nonnegative(),
          targets: z.array(z.object({id: z.string().uuid(), revision: z.number().int().nonnegative()}).strict()).min(1).max(100)
            .refine(v => new Set(v.map(t => t.id)).size === v.length)}).strict().parse(args);
        const plans = await deliveryPlans.list(), plan = plans.items.find(p => p.id === a.planId);
        if (plans.revision !== a.planRevision || !plan) throw Error("验收方案已更改，请刷新后重试。");
        const results = [];
        for (const target of a.targets) {
          try {await scheduler.saveDelivery(target.id, target.revision, plan.checks); results.push({id: target.id, applied: true});}
          catch (error) {results.push({id: target.id, applied: false, issue: redact(error instanceof Error ? error.message : error)});}
        }
        return {results};
      }
      case "delivery.batches": return deliveryBatches.list();
      case "delivery.batch.start": return deliveryBatches.start(args);
      case "delivery.batch.cancel": return deliveryBatches.cancel(idSchema.parse(args));
      case "delivery.batch.export": return deliveryBatches.export(idSchema.parse(args));
      case "vault.list": return vaults.list();
      case "checkpoints.list":return checkpoints.list();
      case "handoffs.list":return handoffs.list();
      case "handoffs.create":return handoffs.create(args);
      case "handoffs.detail":return handoffs.detail(args);
      case "handoffs.graphDetail":return handoffs.graphDetail(args);
      case "handoffs.graphList":return handoffs.graphList(args);
      case "handoffs.graphResolve":return handoffs.graphResolve(args);
      case "handoffs.graphInspect":return handoffs.graphInspect(args);
      case "handoffs.graphAssemble":return handoffs.graphAssemble(args);
      case "handoffs.retry":return handoffs.retry(args);
      case "handoffs.content":return handoffs.content(args);
      case "handoffs.contentResult":return handoffs.contentResult(args);
      case "handoffs.verify":return handoffs.verify(idSchema.parse(args));
      case "handoffs.criteria":return handoffs.configureCriteria(args);
      case "handoffs.review":return handoffs.review(idSchema.parse(args));
      case "handoffs.admit":return handoffs.admit(args);
      case "handoffs.sourcePreview":return handoffs.sourcePreview(args);
      case "handoffs.sourcePreviewDetail":return handoffs.sourcePreviewDetail(args);
      case "handoffs.sourcePrepare":return handoffs.sourcePrepare(args);
      case "handoffs.sourceApply":return handoffs.sourceApply(args);
      case "handoffs.sourceApplicationDetail":return handoffs.sourceApplicationDetail(args);
      case "handoffs.sourceRecover":return handoffs.sourceRecover(args);
      case "handoffs.task":return handoffs.task(idSchema.parse(args));
      case "handoffs.cancel":return handoffs.cancel(idSchema.parse(args));
      case "handoffs.resolve":return handoffs.resolve(args);
      case "handoffs.inspectWorking":return handoffs.inspectWorking(args);
      case "handoffs.recover":return handoffs.recover(idSchema.parse(args));
      case "handoffs.open":{const directory=await handoffs.openDirectory(idSchema.parse(args)),issue=await shell.openPath(directory);if(issue)throw Error(issue);return;}
      case "checkpoints.preview":return checkpoints.preview(args);
      case "checkpoints.capture":return checkpoints.capture(idSchema.parse(args));
      case "checkpoints.detail":return checkpoints.detail(args);
      case "checkpoints.verify":return checkpoints.verify(idSchema.parse(args));
      case "checkpoints.cancel":return checkpoints.cancel(idSchema.parse(args));
      case "checkpoints.linkedReview":return checkpoints.linkedReview(idSchema.parse(args));
      case "checkpoints.restore":return checkpoints.restore(args);
      case "checkpoints.recover":return checkpoints.recover(idSchema.parse(args));
      case "checkpoints.admit":return checkpoints.admit(args);
      case "checkpoints.task":return checkpoints.task(idSchema.parse(args));
      case "checkpoints.open":case "checkpoints.openRestore":{const directory=await checkpoints.openDirectory(idSchema.parse(args),name==="checkpoints.openRestore"),issue=await openLocalPath(directory);if(issue)throw Error(issue);return;}
      case "checkpoints.storage":{const result=await dialog.showOpenDialog(window!,{title:nativeText("选择检查点存储位置"),properties:["openDirectory","createDirectory"]});return result.canceled||!result.filePaths[0]?checkpoints.list():checkpoints.setStorage(result.filePaths[0]);}
      case "operations.read": return {...scheduler.operations(),recording:operationsHistory.view()};
      case "recovery.plan":return scheduler.recoveryPlan();
      case "recovery.inspect":return scheduler.inspectRecovery(z.object({id:z.string().regex(/^[a-f0-9]{64}$/)}).strict().parse(args).id);
      case "operations.history": return operationsHistory.page(args);
      case "operations.request": {
        const a=z.object({jobId:idSchema,id:z.string().min(1).max(200),reviewId:z.string().uuid()}).strict().parse(args);
        return scheduler.reviewApproval(a.jobId,a.id,a.reviewId);
      }
      case "operations.recording.retry": {
        try{await operationsHistory.start(scheduler.operationsObservation());operationsHistory.observe(scheduler.operationsObservation());}catch(error){operationsHistory.pause(error);}return operationsHistory.view();
      }
      case "vault.preview": return vaults.preview(args);
      case "vault.capture": return vaults.capture(args);
      case "vault.detail": return vaults.detail(idSchema.parse(args));
      case "vault.references": return vaults.references(idSchema.parse(args));
      case "vault.verify": return vaults.verify(idSchema.parse(args));
      case "vault.cancel": return vaults.cancel(idSchema.parse(args));
      case "vault.export.recover": return vaults.recoverExport(idSchema.parse(args));
      case "vault.remove": return vaults.remove(idSchema.parse(args));
      case "vault.open": {
        const directory = await vaults.openDirectory(idSchema.parse(args)), issue = await openLocalPath(directory);
        if (issue) throw Error(issue); return true;
      }
      case "vault.storage": {
        if (process.platform !== "win32") throw Error("交付保险库目前仅支持 Windows");
        const result = await dialog.showOpenDialog(window!, {title: nativeText("选择交付保险库存储位置"), properties: ["openDirectory", "createDirectory"]});
        return result.canceled || !result.filePaths[0] ? vaults.list() : vaults.setStorage(result.filePaths[0]);
      }
      case "vault.export": {
        const id = idSchema.parse(args), detail = await vaults.detail(id);
        const name = detail.entry.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 80);
        const result = await dialog.showSaveDialog(window!, {title: nativeText("导出完整交付包"), defaultPath: `${name}-${id.slice(0, 8)}.zip`, filters: [{name: "ZIP / ZIP64", extensions: ["zip"]}]});
        return result.canceled || !result.filePath ? vaults.list() : vaults.export(id, result.filePath);
      }
      case "telegram.read": return telegram.view();
      case "telegram.save": return telegram.save(args);
      case "telegram.discover": {
        const a = z.object({token: z.string().max(150).optional()}).strict().parse(args);
        return telegram.discover(a.token);
      }
      case "telegram.test": return telegram.test(z.object({revision: z.number().int().nonnegative()}).strict().parse(args).revision);
      case "telegram.forget": return telegram.forget(z.object({revision: z.number().int().nonnegative()}).strict().parse(args).revision);
      case "telegram.receipt": {
        const a = z.object({id: z.string().uuid(), action: z.enum(["retry", "cancel"])}).strict().parse(args);
        return telegram.action(a.id, a.action);
      }
      case "cli.status":
        return structuredClone(cliSetup.state);
      case "cli.ensure":
        return cliSetup.ensure();
      case "clipboard.writeText":
        await clipboard.writeText(
          z
            .string()
            .max(8 * 1024 * 1024)
            .parse(args),
        );
        return;
      case "chat.watch": {
        const a = z
          .object({
            id: idSchema.optional(),
            threadId: idSchema.optional(),
            remove: z.boolean().optional(),
          })
          .strict()
          .parse(args);
        const job = store.data.jobs.find((j) => j.id === a.id);
        if (a.threadId) {
          if (!job?.agents?.some((agent) => agent.threadId === a.threadId))
            throw new Error("子代理不属于当前会话");
          if (a.remove) watchedChats.delete(a.threadId);
          else watchedChats.add(a.threadId);
        } else {
          for (const id of watchedChats)
            if (
              !job ||
              (id !== job.id &&
                !job.agents?.some((agent) => agent.threadId === id))
            )
              watchedChats.delete(id);
          if (job) watchedChats.add(job.id);
        }
        return;
      }
      case "catalog.operation": {
        const a = z
          .object({
            method: z.string().max(100),
            params: z.record(z.string(), z.unknown()).default({}),
          })
          .strict()
          .parse(args);
        if (
          !capabilities.some((c) => c.method === a.method) ||
          /^(thread\/|command\/|gitDiff|mcpServer\/tool\/call)/.test(a.method)
        )
          throw new Error("此操作需要打开会话");
        const candidates = routedProviderAccounts(store.data.accounts, "codex");
        const shared = !localCatalogOperation(a.method) && candidates.find(a => a.cockpitCodex && !a.cockpitCodex.managed);
        return catalog.operation(
          a.method,
          a.params,
          localCatalogOperation(a.method)
            ? undefined
            : async (rpc) => {
                if (quitting) throw new Error("正在退出");
                if (shared && shared.cockpitCodex) {
                  verifyCockpitAccount(shared.cockpitCodex, await cockpitIdentity(), await rpc.call("account/read"), shared.cockpitCodex.workspace);
                  return;
                }
                const account = candidates.find(
                  (a) =>
                    a.status === "ready" &&
                    !accounts.busy.has(a.id),
                );
                if (!account) throw new Error("请先添加一个已登录且可用的 Codex 账户");
                const prepared = await accounts.inspect(account.id, false, true);
                await loginCodexWorker(rpc, workerAuthFor(account, prepared.auth));
              },
          shared ? cockpitCodexHome() : undefined,
        );
      }
      case "window.menu": {
        const a = z
          .object({ menu: z.enum(["file", "edit", "view"]).optional() })
          .strict()
          .parse(args || {});
        const menus: Electron.MenuItemConstructorOptions[] = [
          {
            label: nativeText("文件"),
            submenu: [
              { role: "close", label: nativeText("关闭窗口") },
              { role: "quit", label: nativeText("退出") },
            ],
          },
          {
            label: nativeText("编辑"),
            submenu: [
              { role: "undo", label: nativeText("撤销") },
              { role: "redo", label: nativeText("重做") },
              { type: "separator" },
              { role: "cut", label: nativeText("剪切") },
              { role: "copy", label: nativeText("复制") },
              { role: "paste", label: nativeText("粘贴") },
              { role: "selectAll", label: nativeText("全选") },
            ],
          },
          {
            label: nativeText("视图"),
            submenu: [
              { role: "resetZoom", label: nativeText("实际大小") },
              { role: "zoomIn", label: nativeText("放大") },
              { role: "zoomOut", label: nativeText("缩小") },
              { role: "togglefullscreen", label: nativeText("切换全屏") },
            ],
          },
        ];
        const selected = a.menu
          ? menus[{ file: 0, edit: 1, view: 2 }[a.menu]].submenu
          : menus;
        const menu = Menu.buildFromTemplate(
          selected as Electron.MenuItemConstructorOptions[],
        );
        menu.popup({ window });
        return;
      }
      case "templates.list": return templates.list();
      case "templates.save": return templates.save(args);
      case "templates.remove": return templates.remove(args);
      case "desktop.read":
        return desktop.data;
      case "desktop.preferences": {
        if (windowsPreferences) {
          await windowsPreferences.change(args);
          applyDesktopPreferences(); scheduler.changed();
          return desktop.data;
        }
        const previous = structuredClone(desktop.data.preferences);
        Object.assign(
          desktop.data.preferences,
          z
            .object({
              theme: z.enum(["dark", "light", "system"]).optional(),
              language: z
                .enum(["auto", "zh-CN", "zh-TW", "en", "ja"])
                .optional(),
              notifications: z.boolean().optional(),
              startMinimized: z.boolean().optional(),
              closeToTray: z.boolean().optional(),
              preventSleep: z.boolean().optional(),
              privateNotifications: z.boolean().optional(),
              textSize: z.number().int().min(12).max(20).optional(),
              codeSize: z.number().int().min(10).max(20).optional(),
              accent: z
                .string()
                .regex(/^#[a-f0-9]{6}$/i)
                .optional(),
              background: z
                .string()
                .regex(/^#[a-f0-9]{6}$/i)
                .optional(),
              foreground: z
                .string()
                .regex(/^#[a-f0-9]{6}$/i)
                .optional(),
              uiFont: z.string().max(200).optional(),
              codeFont: z.string().max(200).optional(),
              enterSends: z.boolean().optional(),
              followUp: z.enum(["queue", "steer"]).optional(),
              reduceMotion: z.boolean().optional(),
            })
            .strict()
            .parse(args),
        );
        try { await desktop.save(); } catch (error) { desktop.data.preferences = previous; throw error; }
        applyDesktopPreferences();
        scheduler.changed();
        return desktop.data;
      }
      case "project.add":
        return desktop.project(z.string().refine(path.isAbsolute).parse(args));
      case "client.instructions.read":
        return fs
          .readFile(path.join(dataRoot, "cli-profile", "AGENTS.md"), "utf8")
          .catch((e) => {
            if (e.code === "ENOENT") return "";
            throw e;
          });
      case "client.instructions.write": {
        const text = z.string().max(100000).parse(args);
        await fs.mkdir(path.join(dataRoot, "cli-profile"), { recursive: true });
        await fs.writeFile(
          path.join(dataRoot, "cli-profile", "AGENTS.md"),
          text,
          { mode: 0o600 },
        );
        return;
      }
      case "project.update": {
        const a = z
          .object({
            id: idSchema,
            name: z.string().trim().min(1).max(100).optional(),
            pinned: z.boolean().optional(),
            remove: z.boolean().optional(),
          })
          .strict()
          .parse(args);
        const project = desktop.data.projects.find((p) => p.id === a.id);
        if (!project) throw new Error("项目不存在");
        if (a.remove)
          desktop.data.projects = desktop.data.projects.filter(
            (p) => p !== project,
          );
        else
          Object.assign(project, {
            ...(a.name ? { name: a.name } : {}),
            ...(a.pinned !== undefined ? { pinned: a.pinned } : {}),
          });
        await desktop.save();
        return desktop.data;
      }
      case "workspace.files":
      case "workspace.read":
      case "workspace.open":
      case "workspace.reveal":
      case "workspace.diff":
      case "workspace.write": {
        const a = z
          .object({
            cwd: z.string().refine(path.isAbsolute),
            path: z.string().max(32700).default("."),
            staged: z.boolean().optional(),
            text: z
              .string()
              .max(2 * 1024 * 1024)
              .optional(),
            mtime: z.number().optional(),
            expectedHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
          })
          .strict()
          .parse(args);
        if (name === "workspace.files") return desktop.files(a.cwd, a.path);
        if (name === "workspace.read") return desktop.read(a.cwd, a.path);
        if (name === "workspace.diff")
          return desktop.diff(a.cwd, a.path, a.staged);
        if (name === "workspace.write") {
          if (a.text === undefined || a.mtime === undefined)
            throw new Error("缺少文件内容或版本");
          return desktop.write(a.cwd, a.path, a.text, a.mtime, a.expectedHash);
        }
        if (name === "workspace.reveal") {
          if (!isWindows) throw Error("此功能仅支持 Windows");
          return windowsFiles.reveal(await desktop.resolve(a.cwd, a.path));
        }
        return openLocalPath(await desktop.resolve(a.cwd, a.path));
      }
      case "workspace.gitHunk": {
        const a = z.object({
          cwd: z.string().refine(path.isAbsolute),
          path: z.string().min(1).max(32700),
          staged: z.boolean(),
          hunk: z.number().int().min(0).max(100000),
          expectedRevision: z.string().regex(/^[a-f0-9]{64}$/),
          expectedDiff: z.string().max(4 * 1024 * 1024),
        }).strict().parse(args);
        return desktop.gitHunk(a.cwd, a.path, a.staged, a.hunk, a.expectedRevision, a.expectedDiff);
      }
      case "workspace.branchList":
      case "workspace.switchBranch": {
        const a = z
          .object({
            cwd: z.string().refine(path.isAbsolute),
            ref: z.string().max(1000).optional(),
            expectedHead: z.string().max(1200).optional(),
            name: z.string().max(200).optional(),
          })
          .strict()
          .parse(args);
        if (name === "workspace.branchList") return desktop.branchList(a.cwd);
        if (!a.ref || a.expectedHead === undefined)
          throw new Error("请选择分支");
        return desktop.switchBranch(a.cwd, a.ref, a.expectedHead, a.name);
      }
      case "workspace.changes":
      case "workspace.branches":
      case "workspace.worktree":
      case "workspace.git": {
        const a = z
          .object({
            cwd: z.string().refine(path.isAbsolute),
            ref: z.string().max(200).optional(),
            action: z
              .enum(["stage", "unstage", "restore", "commit", "push"])
              .optional(),
            path: z.string().max(32700).optional(),
            message: z.string().max(10000).optional(),
            expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
            expectedDiff: z.string().max(4 * 1024 * 1024).optional(),
          })
          .strict()
          .parse(args);
        if (name === "workspace.changes") return desktop.changes(a.cwd);
        if (name === "workspace.branches") return desktop.branches(a.cwd);
        if (name === "workspace.worktree")
          return desktop.worktree(a.cwd, a.ref);
        if (!a.action) throw new Error("缺少 Git 操作");
        if (!a.expectedRevision)
          throw new Error("Git 状态已变化，请刷新更改列表后重试");
        if (["stage", "unstage", "restore"].includes(a.action) && a.expectedDiff === undefined)
          throw new Error("文件差异已变化，请刷新后重新检查");
        return desktop.gitAction(a.cwd, a.action, a.path, a.message, a.expectedRevision, a.expectedDiff);
      }
      case "terminal.list":
        return terminals.list();
      case "terminal.open": {
        const a = z
          .object({
            cwd: z.string().refine(path.isAbsolute),
            cols: z.number().int().min(10).max(500).default(100),
            rows: z.number().int().min(2).max(200).default(24),
          })
          .strict()
          .parse(args);
        return terminals.open(a.cwd, a.cols, a.rows);
      }
      case "terminal.read":
      case "terminal.write":
      case "terminal.resize":
      case "terminal.close": {
        const a = z
          .object({
            id: idSchema,
            cursor: z.number().int().min(0).optional(),
            text: z.string().max(100000).optional(),
            cols: z.number().int().min(10).max(500).optional(),
            rows: z.number().int().min(2).max(200).optional(),
          })
          .strict()
          .parse(args);
        if (name === "terminal.read") return terminals.read(a.id, a.cursor);
        if (name === "terminal.close") return terminals.close(a.id);
        if (name === "terminal.write")
          return terminals.write(a.id, a.text ?? "");
        return terminals.resize(a.id, a.cols ?? 100, a.rows ?? 24);
      }
      case "schedule.save":
        return schedules.save(scheduleInputSchema.parse(args));
      case "schedule.abandon": {
        const a=scheduleAbandonSchema.parse(args);return schedules.abandonPending(a.id,a.runId);
      }
      case "schedule.remove":
        return schedules.remove(idSchema.parse(args));
      case "schedule.run":
        return schedules.run(idSchema.parse(args));
      case "chat.questions.read": {
        const a = z
          .object({ id: idSchema, before: z.number().int().min(0).optional() })
          .strict()
          .parse(args);
        if (!store.data.jobs.some((job) => job.id === a.id))
          throw Error("会话不存在");
        const result = await scheduler.chats.questions(a.id, a.before);
        const live = new Set(
          scheduler.approvals
            .filter((p) => p.jobId === a.id && p.kind === "input")
            .map((p) => p.historyId),
        );
        return {
          ...result,
          items: result.items.map((item) =>
            item.status === "pending" && !live.has(item.id)
              ? { ...item, status: "expired" }
              : item,
          ),
        };
      }
      case "chat.goal.create": {
        const a = newJobSchema
          .extend({
            mode: z.literal("cli"),
            prompt: goalObjectiveSchema,
            tokenBudget: z
              .number()
              .int()
              .positive()
              .max(Number.MAX_SAFE_INTEGER)
              .nullable(),
            start: z.boolean(),
          })
          .parse(args);
        const { tokenBudget, start, ...input } = a;
        return scheduler.createGoal(input, tokenBudget, start);
      }
      case "chat.goal.read": {
        const a = z.object({ id: idSchema }).strict().parse(args);
        return scheduler.goal(a.id, "thread/goal/get");
      }
      case "chat.goal.update":
        return updateGoal(scheduler,args);
      case "chat.agent.read": {
        const a = z
          .object({
            id: idSchema,
            threadId: idSchema,
            before: z.number().int().min(0).optional(),
          })
          .strict()
          .parse(args);
        const job = store.data.jobs.find((j) => j.id === a.id);
        if (!job?.agents?.some((agent) => agent.threadId === a.threadId))
          throw new Error("该子代理不属于当前会话");
        const page = await scheduler.chats.read(a.threadId, a.before);
        if (!page.total) {
          const file = await findTranscript(
            store.jobHome(job.id),
            a.threadId,
            true,
          ).catch(() => undefined);
          if (file) {
            for await (const item of rolloutRecords(file))
              await scheduler.chats.append(a.threadId, item);
            return scheduler.chats.read(a.threadId, a.before);
          }
        }
        return page;
      }
      case "chat.agent.control": {
        const a = z
          .object({
            id: idSchema,
            threadId: idSchema,
            action: z.enum(["send", "interrupt"]),
            text: z.string().max(100000).optional(),
          })
          .strict()
          .parse(args);
        return scheduler.agentControl(a.id, a.threadId, a.action, a.text);
      }
      case "chat.subagents": {
        const a = z.object({ id: idSchema, argument: z.string().max(1000) }).strict().parse(args);
        return scheduler.subagents(a.id, a.argument);
      }
      case "chat.agent.open": {
        const a = z
          .object({ id: idSchema, threadId: idSchema })
          .strict()
          .parse(args);
        return scheduler.openAgent(a.id, a.threadId);
      }
      case "job.report":
      case "job.report.save": {
        const id = idSchema.parse(args);
        const report = taskReport(scheduler.snapshot(), id, { version: app.getVersion(), platform: process.platform, arch: process.arch, node: process.versions.node });
        if (name === "job.report") return report;
        const result = await dialog.showSaveDialog(window!, { defaultPath: `supercode-${id.slice(0, 8)}-report.json`, filters: [{ name: "JSON", extensions: ["json"] }] });
        if (result.canceled || !result.filePath) return { saved: false };
        await atomicWrite(result.filePath, JSON.stringify(report, null, 2));
        return { saved: true };
      }
      case "chat.export": {
        const id = idSchema.parse(args),
          job = store.data.jobs.find((j) => j.id === id);
        if (!job) throw new Error("会话不存在");
        const result = await dialog.showSaveDialog(window!, {
          defaultPath: `${job.title.replace(/[<>:"/\\|?*]/g, "-")}.md`,
          filters: [{ name: "Markdown", extensions: ["md"] }],
        });
        if (result.canceled || !result.filePath) return;
        const exported = await conversationExport(scheduler.chats,job);
        await atomicWrite(result.filePath,exported.markdown);
        return result.filePath;
      }
      case "chat.source.open": {
        const a = z.object({ id: idSchema }).strict().parse(args);
        const job = store.data.jobs.find((job) => job.id === a.id);
        if (!job?.threadId) throw Error("会话尚无原始记录");
        const file =
          job.historySource?.storage === "sqlite" || job.desktopSync
            ? await exportNativeThread(job.desktopSync?.home || store.jobHome(job.id), job.threadId)
            : await findTranscript(store.jobHome(job.id), job.threadId, true);
        const error = await openLocalPath(file);
        if (error) throw Error(error);
        return;
      }
      case "history.importAll.status":
        return backgroundHistory.progress;
      case "history.sync.status":
        return desktopSync.status();
      case "history.sync.configure": {
        const value = z.object({ enabled: z.boolean(), home: z.string().refine(path.isAbsolute).optional() }).strict().parse(args);
        if (value.enabled && importRunning(backgroundHistory.progress.phase)) throw Error("请等待历史导入结束后启用自动同步");
        return desktopSync.configure(value.enabled, value.home);
      }
      case "history.sync.now":
        await desktopSync.sync();
        return desktopSync.status();
      case "history.importAll.start": {
        const a = z
          .object({
            homes: z
              .array(z.string().refine(path.isAbsolute))
              .max(20)
              .optional(),
          })
          .strict()
          .parse(args || {});
        return backgroundHistory.start(a.homes);
      }
      case "history.importAll.cancel":
        return backgroundHistory.cancel();
      case "history.scan": {
        if (importRunning(backgroundHistory.progress.phase))
          throw Error(nativeText("正在后台导入，请稍后再进行手动导入"));
        const a = z
          .object({
            homes: z
              .array(z.string().refine(path.isAbsolute))
              .max(20)
              .optional(),
          })
          .strict()
          .parse(args ?? {});
        return history.scan(a.homes);
      }
      case "history.import": {
        if (importRunning(backgroundHistory.progress.phase))
          throw Error(nativeText("正在后台导入，请稍后再进行手动导入"));
        const a = z
          .object({
            ids: z.array(z.string().regex(/^[a-f0-9]{64}$/)).optional(),
          })
          .strict()
          .parse(args ?? {});
        const result = await history.import(a.ids);
        scheduler.changed();
        return result;
      }
      case "chat.search": {
        const a = z.object({ id: idSchema, query: z.string().trim().min(1).max(200), offset: z.number().int().min(0).max(10000000).default(0), role: z.enum(["user", "assistant", "tool", "system"]).optional() }).strict().parse(args);
        if (!store.data.jobs.some((j) => j.id === a.id)) throw Error("会话不存在");
        return scheduler.chats.search(a.id, a.query, a.offset, a.role);
      }
      case "chat.searchItem": {
        const a = z.object({ id: idSchema, itemId: z.string().min(1).max(1000) }).strict().parse(args);
        if (!store.data.jobs.some((j) => j.id === a.id)) throw Error("会话不存在");
        const item = await scheduler.chats.item(a.id, a.itemId);
        if (!item) throw Error("消息不存在");
        return { text: item.text.slice(0, 500000), detail: item.detail?.slice(0, 500000), truncated: item.text.length > 500000 || (item.detail?.length || 0) > 500000 };
      }
      case "chat.read": {
        const a = z
          .object({ id: idSchema, before: z.number().int().min(0).optional() })
          .strict()
          .parse(args);
        const job = store.data.jobs.find((j) => j.id === a.id);
        if (!job) throw new Error("会话不存在");
        try {
          await fs.access(scheduler.chats.file(job.id));
        } catch {
          if (job.threadId) {
            const file = await findTranscript(
              store.jobHome(job.id),
              job.threadId,
              true,
            );
            for await (const item of rolloutRecords(file))
              await scheduler.chats.append(job.id, item);
          } else if (job.prompt) await scheduler.chats.user(job.id, job.prompt);
        }
        return scheduler.chats.read(a.id, a.before);
      }
      case "jobs.archive":
        return scheduler.archiveMany(bulkArchiveSchema.parse(args));
      case "jobs.priority":
        return scheduler.priorityMany(bulkPrioritySchema.parse(args));
      case "chat.priority": {
        const a = z.object({ id: idSchema, priority: z.enum(["high", "normal", "low"]) }).strict().parse(args);
        return scheduler.priority(a.id, a.priority);
      }
      case "chat.queue":
        return scheduler.editQueue(z.object({
          id: idSchema, messageId: z.string().uuid(), revision: z.number().int().nonnegative(),
          action: z.enum(["edit", "remove", "up", "down"]), text: z.string().trim().min(1).max(100000).optional(),
        }).strict().parse(args));
      case "chat.submission.identity": return (await followups()).identity;
      case "chat.submit": return (await followups()).submit(args);
      case "chat.submission.cancel": return (await followups()).cancel(args);
      case "chat.creation.submit": return (await creations()).submit(args);
      case "chat.creation.cancel": return (await creations()).cancel(args);
      case "chat.send":
        return scheduler.send(chatSendSchema.parse(args));
      case "chat.switchProvider":
        return scheduler.switchProvider(chatSwitchProviderSchema.parse(args));
      case "chat.serviceTier": {
        const input = chatServiceTierSchema.parse(args);
        return scheduler.serviceTier(input.id, input.serviceTier);
      }
      case "chat.model": {
        const a = z
          .object({
            id: idSchema,
            model: z.string().max(160),
            effort: z.string().max(32),
          })
          .strict()
          .parse(args);
        return scheduler.model(a.id, a.model, a.effort);
      }
      case "chat.assets.list": {
        const a = z.object({ id: idSchema }).strict().parse(args);
        if (!store.data.jobs.some((job) => job.id === a.id))
          throw Error("会话不存在");
        return scheduler.chats.assets(a.id);
      }
      case "chat.asset.read":
      case "chat.asset.open": {
        const a = z
          .object({
            id: idSchema.optional(),
            threadId: idSchema.optional(),
            path: z.string().max(32700),
            thumbnail: z.boolean().optional(),
            cwd: z.string().optional(),
          })
          .strict()
          .parse(args);
        const job = a.id
          ? store.data.jobs.find((job) => job.id === a.id)
          : undefined;
        if (a.id && !job) throw Error("会话不存在");
        if (
          a.threadId &&
          !job?.agents?.some((agent) => agent.threadId === a.threadId)
        )
          throw Error("该子代理不属于当前会话");
        const target = path.resolve(
          job?.cwd || a.cwd || dataRoot,
          normalizeLocalPath(a.path),
        );
        let file: string | undefined;
        for (const root of [
          path.join(dataRoot, "attachments"),
          path.join(dataRoot, "media"),
        ]) {
          try {
            file = await desktop.resolve(root, target);
            break;
          } catch {}
        }
        if (!file && job) {
          const references = [
            ...(job.attachments || []).map((attachment) => attachment.path),
            ...(await scheduler.chats.references(a.threadId || job.id)),
          ];
          if (
            references.some(
              (reference) =>
                path
                  .resolve(job.cwd, normalizeLocalPath(reference))
                  .toLowerCase() === target.toLowerCase(),
            )
          )
            file = await fs.realpath(target);
        }
        if (!file && (job?.cwd || a.cwd))
          file = await desktop.resolve(job?.cwd || a.cwd!, target);
        if (!file) throw Error("附件未授权或已不存在");
        if (name === "chat.asset.open") return openLocalPath(file);
        const value = await desktop.read(
          path.dirname(file),
          path.basename(file),
        );
        if (a.thumbnail && value.kind === "image") {
          const image = nativeImage.createFromDataURL(value.content);
          if (!image.isEmpty()) {
            const size = image.getSize();
            value.content = image
              .resize({
                ...(size.width >= size.height
                  ? { width: Math.min(size.width, 192) }
                  : { height: Math.min(size.height, 192) }),
                quality: "good",
              })
              .toDataURL();
          }
        }
        let projectFile = false;
        if (job?.cwd || a.cwd) {
          try {
            await desktop.resolve(job?.cwd || a.cwd!, file);
            projectFile = true;
          } catch {}
        }
        return { ...value, readOnly: !projectFile };
      }
      case "chat.update": {
        const a = z
          .object({
            id: idSchema,
            title: z.string().trim().min(1).max(120).optional(),
            archived: z.boolean().optional(),
            pinned: z.boolean().optional(),
            cwd: z.string().refine(path.isAbsolute).optional(),
            sandbox: z
              .enum(["workspaceWrite", "readOnly", "dangerFullAccess"])
              .optional(),
            approvalPolicy: z.enum(["on-request", "never"]).optional(),
          })
          .strict()
          .parse(args);
        if (a.cwd === undefined && a.sandbox === undefined && a.approvalPolicy === undefined) { const {id,...patch}=a; return scheduler.metadata(id,patch); }
        const job = store.data.jobs.find((j) => j.id === a.id);
        if (!job) throw new Error("会话不存在");
        if (
          !["completed", "cancelled", "paused", "needs_attention"].includes(
            job.state,
          )
        )
          throw new Error("请先暂停当前会话");
        if (a.cwd && !(await fs.stat(a.cwd)).isDirectory())
          throw new Error("项目目录无效");
        Object.assign(job, a);
        if (a.sandbox !== undefined || a.approvalPolicy !== undefined)
          job.preserveNativePermissions = false;
        await store.save();
        scheduler.changed();
        return;
      }
      case "chat.fork": {
        return scheduler.fork(idSchema.parse(args));
      }
      case "chat.turns": {
        const a = z
          .object({ id: idSchema, cursor: z.string().max(10000).optional() })
          .strict()
          .parse(args);
        return scheduler.turns(a.id, a.cursor);
      }
      case "chat.branchAt": {
        const a = z
          .object({
            id: idSchema,
            beforeTurnId: idSchema.optional(),
            lastTurnId: idSchema.optional(),
          })
          .strict()
          .refine((a) => !!a.beforeTurnId !== !!a.lastTurnId)
          .parse(args);
        return scheduler.fork(a.id, a);
      }
      case "agent.operation": {
        const a = z
          .object({
            id: idSchema,
            method: z.string().max(100),
            params: z.record(z.string(), z.unknown()),
          })
          .strict()
          .parse(args);
        if (JSON.stringify(a.params).length > 200000)
          throw new Error("参数过大");
        return scheduler.operation(a.id, a.method, a.params);
      }
      case "chat.attachments": {
        const r = await dialog.showOpenDialog(window!, {
          title: nativeText("添加图片或项目文件"),
          properties: ["openFile", "multiSelections"],
        });
        return r.canceled ? [] : attachments.files(r.filePaths);
      }
      case "chat.attachments.files": {
        const a = z
          .object({ paths: z.array(z.string().max(32768)).max(20) })
          .strict()
          .parse(args);
        return attachments.files(a.paths);
      }
      case "chat.attachments.upload": {
        const a = z
          .object({
            files: z
              .array(
                z
                  .object({
                    name: z.string().max(255),
                    data: z.string().max(89478488),
                  })
                  .strict(),
              )
              .max(20),
          })
          .strict()
          .parse(args);
        return attachments.upload(a.files);
      }
      case "chat.attachments.clipboard": {
        const items = await clipboard.read();
        for (const item of items) {
          if (item.types.includes("text/uri-list")) {
            const paths = clipboardFilePaths(
              await (await item.getType("text/uri-list")).text(),
            );
            if (paths.length) return attachments.files(paths);
          }
        }
        for (const item of items) {
          if (!item.types.includes("image/png")) continue;
          const image = await item.getType("image/png");
          if (image.size > 64 * 1024 * 1024)
            throw Error("附件内容无效或超过 64 MiB");
          return attachments.upload([
            {
              name: `clipboard-${Date.now()}.png`,
              data: Buffer.from(await image.arrayBuffer()).toString("base64"),
            },
          ]);
        }
        return [];
      }
      case "link.open": {
        const url = new URL(z.string().max(10000).parse(args));
        if (!["http:", "https:"].includes(url.protocol))
          throw new Error("只允许打开 HTTP(S) 链接");
        await shell.openExternal(url.toString());
        return;
      }
      case "session.scan": {
        const input = sessionScanSchema.parse(args ?? {});
        return existing.scan(input.home, input.threadId);
      }
      case "session.inspect":
        return existing.inspect(idSchema.parse(args));
      case "session.attach":
        return existing.attach(sessionAttachSchema.parse(args));
      case "session.handoff":
        return existing.control(idSchema.parse(args), "handoff");
      case "environment.check":
        return checkEnvironment(store.data.settings.cliPath);
      case "health":
        return serviceHealth(scheduler.snapshot());
      case "job.desktop.show":
        return scheduler.showDesktop(idSchema.parse(args));
      case "job.desktop.inspect":
        return scheduler.inspectDesktop(idSchema.parse(args));
      case "job.directory": {
        const job = store.data.jobs.find((j) => j.id === idSchema.parse(args));
        if (!job) throw new Error("任务不存在");
        const error = await openLocalPath(job.cwd);
        if (error) throw new Error(error);
        return;
      }
      case "desktop.detect": {
        if (process.platform !== "win32")
          throw new Error("客户端安装检测需要 Windows");
        const result = await promisify(execFile)(
          path.join(
            process.env.SystemRoot ?? "C:\\Windows",
            "System32",
            "WindowsPowerShell",
            "v1.0",
            "powershell.exe",
          ),
          [
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            path.join(scripts, "desktop-detect.ps1"),
          ],
          {
            windowsHide: true,
            timeout: 15000,
            maxBuffer: 1024 * 1024,
            env: windowsPowerShellEnv(),
          },
        );
        return JSON.parse(result.stdout.replace(/^\uFEFF/, ""));
      }
      case "snapshot":
        return scheduler.snapshot();
      case "delivery.read": return scheduler.readDelivery(idSchema.parse(args));
      case "delivery.run": return scheduler.checkDelivery(idSchema.parse(args));
      case "delivery.cancel": return scheduler.cancelDelivery(idSchema.parse(args));
      case "delivery.repair": return scheduler.deliveryPrompt(idSchema.parse(args));
      case "delivery.save": {
        const value = deliverySaveSchema.parse(args);
        return scheduler.saveDelivery(value.id, value.revision, value.checks);
      }
      case "delivery.export": {
        const id = idSchema.parse(args), job = store.data.jobs.find(j => j.id === id);
        return redactValue({schemaVersion: 1, jobId: id, title: job?.title, workspace: job?.cwd, exportedAt: Date.now(), delivery: scheduler.readDelivery(id)});
      }
      case "job.add":
        return scheduler.add(newJobSchema.parse(args));
      case "workflow.report":
        return workflowReports.preview(idSchema.parse(args));
      case "workflow.report.save": {
        const a = z.object({ previewId: idSchema, format: z.enum(["markdown", "json"]) }).strict().parse(args);
        const content = workflowReports.document(a.previewId, a.format);
        const extension = a.format === "json" ? "json" : "md";
        const result = await dialog.showSaveDialog(window!, {defaultPath:`workflow-handoff.${extension}`,filters:[{name:a.format,extensions:[extension]}]});
        if (result.canceled || !result.filePath) return {saved:false};
        await atomicWrite(result.filePath, content);
        return {saved:true};
      }
      case "workflow.add": {
        const a = z.object({ requestId: idSchema, title: z.string().trim().min(1).max(120), steps: z.array(newJobSchema).min(2).max(12) }).strict().parse(args);
        return scheduler.addWorkflow(a.requestId, a.title, a.steps);
      }
      case "scheduler.projectLimit": {
        const a = z.object({ cwd: z.string().min(1).max(32768), limit: z.number().int().min(1).max(8).nullable() }).strict().parse(args);
        return scheduler.projectLimit(a.cwd, a.limit);
      }
      case "scheduler.dispatch": {
        const a = z.object({ paused: z.boolean(), cwd: z.string().min(1).max(32768).optional() }).strict().parse(args);
        return scheduler.dispatch(a.paused, a.cwd);
      }
      case "job.dependencies": {
        const a = z.object({ id: idSchema, ids: z.array(idSchema).max(20) }).strict().parse(args);
        return scheduler.dependencies(a.id, a.ids);
      }
      case "jobs.control": {
        const a = z.object({ ids: z.array(idSchema).min(1).max(100), action: z.enum(["pause", "resume"]) }).strict().parse(args);
        return scheduler.controlMany(a.ids, a.action);
      }
      case "job.control": {
        const a = controlSchema.parse(args);
        const job = store.data.jobs.find((j) => j.id === a.id);
        if (job?.existing && job.existing.phase !== "managed")
          return existing.control(a.id, a.action);
        return scheduler.control(a.id, a.action);
      }
      case "gemini.status":
      case "antigravity.status": {
        const cliPath=store.data.settings.antigravityCliPath||"agy";
        try{return await probeAntigravityCli(cliPath);}catch(error){return {available:false,cliPath,error:redact(error)};}
      }
      case "gemini.install":
      case "antigravity.install": {
        const cliPath=await installAntigravityCli(dataRoot);
        store.data.settings.antigravityCliPath=cliPath;
        await store.save();scheduler.changed();
        return probeAntigravityCli(cliPath);
      }
      case "provider.models": {
        const input = z.object({provider:z.enum(["codex","gemini"])}).strict().parse(args);
        return scheduler.providerModels(input.provider);
      }
      case "gemini.cockpit.connect": return accounts.gemini.connectCockpit();
      case "codex.cockpit.connect": return accounts.connectCockpit();
      case "codex.cockpit.sync": return accounts.syncCockpit();
      case "codex.cockpit.switch":
        return accounts.switchCockpit(idSchema.parse(args));
      case "account.login": {
        const a = loginSchema.parse(args);
        const login = await accounts.beginLogin(a.label, a.device);
        await openAuth(login.url);
        return login;
      }
      case "account.cancelLogin":
        return accounts.cancelLogin();
      case "account.openLogin":
        if (accounts.loginDisplay) return openAuth(accounts.loginDisplay.url);
        return;
      case "account.import":
      case "account.importLocal": {
        let file = path.join(os.homedir(), ".codex", "auth.json");
        if (name === "account.import") {
          const result = await dialog.showOpenDialog(window!, {
            title: nativeText("导入 Codex 账户备份"),
            properties: ["openFile"],
            filters: [
              { name: "auth.json / 账户备份", extensions: ["json", "jsonl"] },
            ],
          });
          if (result.canceled) return;
          file = result.filePaths[0];
        }
        if ((await fs.stat(file)).size > 2 * 1024 * 1024)
          throw new Error("凭据文件超过 2 MiB");
        return importer.preview(await fs.readFile(file, "utf8"));
      }
      case "account.importCommit": {
        const input = z
          .object({
            id: idSchema,
            indices: z.array(z.number().int().min(0).max(199)).min(1).max(200),
          })
          .strict()
          .parse(args);
        return importer.commit(input.id, input.indices);
      }
      case "account.importCancel":
        return importer.cancel(idSchema.parse(args));
      case "account.refresh": {
        const id = idSchema.parse(args);
        if (scheduler.accountInUse(id)) throw Error("运行中账户由任务自动监控");
        if (
          store.data.jobs.some(
            (j) =>
              j.accountId === id &&
              ["preparing", "running", "pausing"].includes(j.state),
          )
        )
          throw new Error("运行中账户由任务自动监控");
        return (await accounts.inspect(id)).quotas;
      }
      case "account.models":
        return (await accounts.inspect(idSchema.parse(args), true)).models;
      case "account.update": {
        const a = accountSchema.parse(args);
        const target = store.data.accounts.find((x) => x.id === a.id);
        if (!target) throw new Error("账户不存在");
        if (a.enabled !== undefined) {
          target.enabled = a.enabled;
          updateCockpitPriority(store.data.accounts);
        }
        if (a.label) target.label = a.label;
        if (a.expiresAt !== undefined) target.expiresAt = a.expiresAt;
        if (a.limitMode !== undefined) target.limitMode = a.limitMode;
        if (a.fastMode !== undefined) {
          if (providerOf(target) !== "codex")
            throw Error("快速服务层仅适用于 Codex 账户");
          target.fastMode = a.fastMode;
        }
        await store.save();
        scheduler.changed();
        return;
      }
      case "account.remove": {
        const id = idSchema.parse(args);
        if (scheduler.accountInUse(id)) throw Error("请先暂停使用该账户的任务和子代理");
        if (
          store.data.jobs.some(
            (j) =>
              j.accountId === id &&
              (j.recoveryRequired ||
                ["preparing", "running", "pausing", "needs_attention"].includes(
                  j.state,
                )),
          )
        )
          throw new Error("请先暂停使用该账户的任务");
        return accounts.remove(id);
      }
      case "tasks.policy": {
        const a = z
          .object({ maxConcurrentTasks: z.number().int().min(1).max(8) })
          .strict()
          .parse(args);
        Object.assign(store.data.settings, a);
        await store.save();
        scheduler.changed();
        return;
      }
      case "accounts.policy": {
        const a = z
          .object({
            accountSelection: z.enum(["smart", "roundRobin"]).optional(),
            resetWarmupEnabled: z.boolean().optional(),
          })
          .strict()
          .refine((v) => Object.values(v).some((value) => value !== undefined))
          .parse(args);
        Object.assign(store.data.settings, a);
        await store.save();
        scheduler.changed();
        scheduler.warmups.pump();
        return;
      }
      case "accounts.reorder": {
        const ids = z.array(idSchema).parse(args);
        if (
          ids.length !== store.data.accounts.length ||
          new Set(ids).size !== store.data.accounts.length ||
          ids.some((id) => !store.data.accounts.some((a) => a.id === id))
        )
          throw new Error("账户顺序无效");
        store.data.accounts = ids.map(
          (id) => store.data.accounts.find((a) => a.id === id)!,
        );
        updateCockpitPriority(store.data.accounts);
        store.data.cursor = 0;
        await store.save();
        scheduler.changed();
        return;
      }
      case "settings.save":
      {
        const input = settingsSchema.parse(args);
        const changed = input.cliPath !== undefined && input.cliPath !== store.data.settings.cliPath;
        const result = await scheduler.configure(input);
        if (changed) void cliSetup.ensure();
        return result;
      }
      case "choose.directory": {
        const r = await dialog.showOpenDialog(window!, {
          properties: ["openDirectory"],
        });
        return r.canceled ? null : r.filePaths[0];
      }
      case "choose.executable": {
        const r = await dialog.showOpenDialog(window!, {
          properties: ["openFile"],
          filters: [{ name: "Executable", extensions: ["exe", "cmd"] }],
        });
        return r.canceled ? null : r.filePaths[0];
      }
      case "approval.respond":
        return respondApproval(scheduler, args);
      case "data.open":
        await openLocalPath(dataRoot);
        return;
      case "logs.export": {
        if (isWindows) return exportWindowsSupport((await previewWindowsSupport()).id);
        const r = await dialog.showSaveDialog(window!, {
          defaultPath: "supercode-diagnostics.json",
          filters: [{ name: "JSON", extensions: ["json"] }],
        });
        if (r.canceled || !r.filePath) return;
        await fs.writeFile(
          r.filePath,
          JSON.stringify(
            {
              version: app.getVersion(),
              platform: process.platform,
              jobs: store.data.jobs.map(({ prompt, ...j }) => j),
              logs: store.data.logs,
            },
            null,
            2,
          ),
          { mode: 0o600 },
        );
        return;
      }
      default:
        throw new Error("未知命令");
    }
  };
  const server = await startCommandServer(dataRoot, scheduler, command, ["cli.status", "cli.ensure"]);
  startupTrace("create window");
  const available = screen.getPrimaryDisplay().workAreaSize;
  const placement = new WindowPlacement(dataRoot);
  const restored = await placement.read(screen.getAllDisplays().map(d => d.workArea), isWindows ? { width: 900, height: 620 } : undefined);
  window = new BrowserWindow({
    x: restored.x, y: restored.y, width: restored.width, height: restored.height,
    minWidth: Math.min(900, isWindows ? restored.width : available.width),
    minHeight: Math.min(620, isWindows ? restored.height : available.height),
    title: "Supercode",
    ...(isWindows ? { icon: path.join(__dirname, "..", "assets", "relay.png") } : {}),
    autoHideMenuBar: true,
    backgroundColor: "#181818",
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#1f2020", symbolColor: "#b5b5b5", height: 38 },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  if (restored.maximized) window.maximize();
  let placementTimer: ReturnType<typeof setTimeout> | undefined;
  const savePlacement = () => {
    if (!window || window.isDestroyed() || window.isMinimized()) return;
    void placement.save(window.getNormalBounds(),window.isMaximized()).catch(error => scheduler.log(error,"warning"));
  };
  const queuePlacement = () => {clearTimeout(placementTimer);placementTimer=setTimeout(savePlacement,300);};
  window.on("move",queuePlacement); window.on("resize",queuePlacement);
  window.on("maximize",queuePlacement); window.on("unmaximize",queuePlacement);
  window.on("close",savePlacement);
  let displayRepairTimer: ReturnType<typeof setTimeout> | undefined;
  if (isWindows) {
    const repairDisplay = () => {
      if (!window || window.isDestroyed() || window.isMinimized() || quitting) return;
      const current = window.getNormalBounds(), maximized = window.isMaximized();
      const repaired = fitWindow({ ...current, maximized }, screen.getAllDisplays().map(display => display.workArea), { width: 900, height: 620 });
      window.setMinimumSize(Math.min(900, repaired.width), Math.min(620, repaired.height));
      if (["x", "y", "width", "height"].every(key => current[key as keyof typeof current] === repaired[key as keyof typeof current])) return;
      if (maximized) window.unmaximize();
      window.setBounds({ x: repaired.x, y: repaired.y, width: repaired.width, height: repaired.height });
      if (maximized) window.maximize();
      savePlacement();
    };
    const queueDisplayRepair = () => { clearTimeout(displayRepairTimer); displayRepairTimer = setTimeout(repairDisplay, 200); };
    screen.on("display-added", queueDisplayRepair);
    screen.on("display-removed", queueDisplayRepair);
    screen.on("display-metrics-changed", queueDisplayRepair);
    window.on("restore", queueDisplayRepair);
  }
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  applyDesktopPreferences();
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler(
    (_wc, _permission, callback) => callback(false),
  );
  ipcMain.handle("relay:command", async (event, name, args) => {
    if (
      event.sender !== window?.webContents ||
      event.senderFrame !== window.webContents.mainFrame
    )
      throw new Error("Untrusted renderer");
    try {
      return await command(name, args);
    } catch (error) {
      throw new Error(redact(error instanceof Error ? error.message : error));
    }
  });
  await loadRenderer(window, rendererPath);
  startupTrace("renderer ready");
  const showWindow = (id?: string) => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show(); window.focus();
    if (id) window.webContents.send("relay:open-job", id);
  };
  if (isWindows) {
    let recoveryDialog = false;
    const explainRecovery = async (unresponsive: boolean) => {
      if (recoveryDialog || quitting || !window || window.isDestroyed()) return;
      recoveryDialog = true;
      try {
        const capped = windowsRecovery.view().lastReason === "reload-limit";
        const result = await dialog.showMessageBox(window, {
          type: "warning", title: nativeText("Supercode 界面恢复"),
          message: nativeText(capped ? "界面短时间内多次中断，自动重载已暂停。请稍后从 Windows 设置重试，或安全退出后重新打开。" : unresponsive ? "界面暂时无响应。可以继续等待，或仅重新载入界面；后台任务不会重新提交。" : "界面未能恢复，后台任务状态保留。可以重试载入界面，或安全退出。"),
          buttons: capped ? [nativeText("保持后台运行"), nativeText("安全退出")] : [nativeText("重新载入界面"), nativeText("保持后台运行"), nativeText("安全退出")],
          defaultId: capped ? 0 : 1, cancelId: capped ? 0 : 1,
        });
        if (quitting || quitReady) return;
        if (result.response === (capped ? 1 : 2)) app.quit();
        else if (!capped && result.response === 0) await windowsRecovery.recover(unresponsive ? "unresponsive" : "manual");
      } finally { recoveryDialog = false; }
    };
    window.webContents.on("render-process-gone", (_event, details) => {
      if (quitting || quitReady || details.reason === "clean-exit") return;
      scheduler.log("Windows 界面进程中断，正在恢复界面；后台任务不会重新提交。", "warning");
      void windowsRecovery.recover("crashed").then(state => { if (state.state === "attention") return explainRecovery(false); }).catch(error => scheduler.log(error, "warning"));
    });
    window.on("unresponsive", () => {
      windowsRecovery.unresponsive();
      void explainRecovery(true).catch(error => scheduler.log(error, "warning"));
    });
    window.on("responsive", () => windowsRecovery.responsive());
  }
  app.on("second-instance", () => {
    if (isWindows) showWindow();
    else { window?.show(); window?.focus(); }
  });
  app.on("activate", () => isWindows ? showWindow() : window?.show());
  window.on("close", (event) => {
    if (!quitReady) {
      event.preventDefault();
      if (!quitting) {
        if (desktop.data.preferences.closeToTray === false) app.quit();
        else window?.hide();
      }
    }
  });
  const pixels = Buffer.alloc(32 * 32 * 4);
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) {
      const i = (y * 32 + x) * 4;
      const mark =
        (x >= 8 && x <= 11 && y >= 7 && y <= 25) ||
        (x >= 11 && x <= 22 && ((y >= 7 && y <= 10) || (y >= 15 && y <= 18))) ||
        (x >= 20 && x <= 23 && y >= 9 && y <= 16) ||
        (y >= 18 && y <= 25 && x >= y - 3 && x <= y);
      pixels[i] = mark ? 23 : 178;
      pixels[i + 1] = mark ? 29 : 236;
      pixels[i + 2] = mark ? 25 : 169;
      pixels[i + 3] = 255;
    }
  const productIcon = isWindows ? nativeImage.createFromPath(path.join(__dirname, "..", "assets", "relay.png")) : nativeImage.createEmpty();
  const icon = !productIcon.isEmpty() ? productIcon.resize({ width: 32, height: 32 }) : nativeImage.createFromBitmap(pixels, { width: 32, height: 32 });
  tray = new Tray(icon);
  tray.setToolTip("Supercode");
  if (isWindows) {
    const overlay = (kind: "attention" | "paused") => {
      const bitmap = Buffer.alloc(16 * 16 * 4);
      for (let y = 1; y < 15; y++) for (let x = 1; x < 15; x++) {
        if ((x - 7.5) ** 2 + (y - 7.5) ** 2 > 49) continue;
        const index = (y * 16 + x) * 4;
        const mark = kind === "attention" ? x >= 7 && x <= 8 && ((y >= 3 && y <= 8) || (y >= 11 && y <= 12)) : y >= 4 && y <= 11 && ((x >= 4 && x <= 6) || (x >= 9 && x <= 11));
        bitmap[index] = mark ? 255 : kind === "attention" ? 63 : 36;
        bitmap[index + 1] = mark ? 255 : kind === "attention" ? 77 : 166;
        bitmap[index + 2] = mark ? 255 : kind === "attention" ? 231 : 230;
        bitmap[index + 3] = 255;
      }
      return nativeImage.createFromBitmap(bitmap, { width: 16, height: 16 });
    };
    const overlays = { attention: overlay("attention"), paused: overlay("paused") };
    const taskbar = new WindowsTaskbar(value => {
      if (!window || window.isDestroyed()) return;
      window.setProgressBar(value.progress, { mode: value.mode });
      window.setOverlayIcon(value.overlay === "none" ? null : overlays[value.overlay], nativeText(value.overlay === "attention" ? "有任务需要处理" : value.overlay === "paused" ? "新任务调度已暂停或任务已暂停" : ""));
    });
    const actions = new WindowsTrayActions({ snapshot: () => scheduler.snapshot(),
      closing: () => quitting || windowsShutdown.view().state === "failed", dispatch: paused => scheduler.dispatch(paused), open: showWindow,
      changed: () => updateWindowsShell() });
    let menuSignature = "", shellRetryAt = 0;
    updateWindowsShell = (snapshot = scheduler.snapshot()) => {
      if (!tray || tray.isDestroyed() || Date.now() < shellRetryAt) return;
      try {
      const presence = windowsPresence(snapshot), shutdown = windowsShutdown.view(), recovery = windowsRecovery.view();
      const items = windowsTrayItems(snapshot, quitting || shutdown.state === "failed", actions.busy, nativeText);
      const progress = shutdown.state === "running" ? `${nativeText("应用正在安全退出")} · ${shutdown.current || ""}` : shutdown.state === "failed" ? nativeText("安全退出尚未完成") : "";
      const signature = JSON.stringify([items, progress, recovery.state, recovery.reloads, desktop.data.preferences.language, windowsSettings.view().preferences.taskbarProgress]);
      if (signature !== menuSignature) {
        const menu: Electron.MenuItemConstructorOptions[] = items.map(item => ({ label: item.label, enabled: item.enabled,
          ...(item.action ? { click: () => { void actions.execute(item.action!).catch(error => { scheduler.log(error, "warning"); dialog.showErrorBox(nativeText("操作未完成"), redact(error)); }); } } : {}) }));
        if (recovery.state !== "healthy") menu.push({ label: nativeText("重新载入界面"), enabled: !quitting && recovery.state !== "recovering", click: () => {
          void windowsRecovery.recover("manual").then(state => {
            if (state.state === "attention") dialog.showErrorBox(nativeText("Supercode 界面恢复"), nativeText("界面尚未恢复。短时间内最多重载三次，请稍后重试或安全退出。"));
          }).catch(error => scheduler.log(error, "warning"));
        } });
        if (progress) menu.push({ label: progress, enabled: false });
        menu.push({ type: "separator" }, { label: nativeText(shutdown.state === "failed" ? "重试安全退出" : "暂停受管任务 / 监控并退出"), enabled: !quitting, click: () => app.quit() });
        tray.setContextMenu(Menu.buildFromTemplate(menu));
        tray.setToolTip(progress ? `Supercode · ${progress}` : `Supercode · ${nativeText("运行中")} ${presence.active} · ${nativeText("需要处理")} ${presence.attention}`);
        menuSignature = signature;
      }
      taskbar.update(presence, !quitting && windowsSettings.view().preferences.taskbarProgress);
      } catch (error) {
        // Native UI failures must not interrupt scheduler snapshots or create a
        // tight error/log/snapshot loop. Retry naturally after a short cooldown.
        shellRetryAt = Date.now() + 30_000;
        scheduler.log(error, "warning");
      }
    };
  }
  applyDesktopPreferences();
  tray.on("double-click", () => isWindows ? showWindow() : window?.show());
  if (!desktop.data.preferences.startMinimized && !(isWindows && process.argv.includes(START_HIDDEN_ARGUMENT))) window.show();
  app.on("before-quit", (event) => {
    if (!quitReady) {
      event.preventDefault();
      if (quitting) return;
      quitting = true;
      if (isWindows) {
        clearTimeout(placementTimer); clearTimeout(displayRepairTimer); savePlacement();
        updateWindowsShell();
        void windowsShutdown.run([
          { id: "schedules", run: () => schedules.shutdown() },
          { id: "windows-routines", run: () => windowsRoutines.shutdown() },
          { id: "windows-blueprints", run: () => windowsBlueprints.shutdown() },
          { id: "windows-verification", run: () => windowsVerification.shutdown() },
          { id: "windows-work-actions", run: () => windowsWorkActions.shutdown() },
          { id: "windows-work-batches", run: () => windowsWorkBatches.shutdown() },
          { id: "windows-storage", run: () => windowsStorage.shutdown() },
          { id: "windows-feedback", run: () => windowsFeedback.shutdown() },
          { id: "windows-migration", run: () => windowsMigration.shutdown() },
          { id: "windows-migration-writer", run: () => windowsMigrationWriter.shutdown() },
          { id: "windows-milestones", run: () => windowsMilestones.shutdown() },
          { id: "windows-deliveries", run: () => windowsDeliveries.shutdown() },
          { id: "windows-baselines", run: () => windowsBaselines.drain() },
          { id: "windows-traceability", run: () => windowsTraceability.drain() },
          { id: "windows-run-comparisons", run: () => windowsRunComparisons.drain() },
          { id: "windows-continuity", run: () => windowsContinuity.drain() },
          { id: "windows-evidence-search", run: () => windowsEvidenceSearch.drain() },
          { id: "windows-consistency", run: () => windowsConsistency.drain() },
          { id: "windows-navigation", run: () => windowsNavigation.drain() },
          { id: "windows-workviews", run: () => windowsWorkviews.drain() },
          { id: "windows-playbooks", run: () => windowsPlaybooks.drain() },
          { id: "windows-project-setup", run: () => windowsProjectSetup.drain() },
          { id: "windows-workbench", run: () => windowsWorkbench.shutdown() },
          { id: "windows-context", run: () => windowsContext.drain() },
          { id: "sessions", run: () => existing.shutdown() },
          { id: "delivery-batches", run: () => deliveryBatches.shutdown() },
          { id: "vault", run: () => vaults.shutdown() },
          { id: "checkpoints", run: () => checkpoints.shutdown() },
          { id: "scheduler", run: () => scheduler.shutdown() },
          { id: "windows-project-budgets", run: () => windowsProjectBudgets.shutdown() },
          { id: "terminals", run: () => terminals.shutdown() },
          { id: "catalog", run: () => catalog.shutdown() },
          { id: "account-import", run: () => importer.drain() },
          { id: "history-import", run: () => backgroundHistory.shutdown() },
          { id: "delivery-plans", run: () => deliveryPlans.drain() },
          { id: "notifications", run: () => telegram.shutdown() },
          { id: "cli", run: () => cliSetup.shutdown() },
          { id: "operations-history", run: () => operationsHistory.shutdown() },
          { id: "windows-settings", run: () => windowsSettings.drain() },
          { id: "desktop-preferences", run: async () => { await windowsPreferences?.drain(); await placement.drain(); } },
          { id: "command-server", run: async () => { server.close(); } },
        ]).then(() => {
          if (sleepBlocker !== undefined) { powerSaveBlocker.stop(sleepBlocker); sleepBlocker = undefined; }
          if (restartAfterShutdown) app.relaunch();
          quitReady = true; app.quit();
        }).catch(error => {
          quitting = false;
          updateWindowsShell();
          const status = windowsShutdown.view();
          dialog.showErrorBox(nativeText("安全退出尚未完成"), `${nativeText("未强制结束进程。请检查退出进度，处理问题后重试安全退出。")}\n${status.failed || ""}\n${redact(error)}`);
          showWindow();
        });
        return;
      }
      void existing
        .shutdown()
        .then(() => schedules.shutdown())
        .then(() =>
          Promise.all([
            cliSetup.shutdown(),
            telegram.shutdown(),
            deliveryPlans.drain(),
            deliveryBatches.shutdown(),
            vaults.shutdown(),
            checkpoints.shutdown(),
            handoffs.shutdown(),
            importer.drain(),
            backgroundHistory.shutdown(),
            desktopSync.shutdown(),
            scheduler.shutdown(),
            terminals.shutdown(),
            catalog.shutdown(),
          ]),
        )
        .then(() => {
          return operationsHistory.shutdown();
        })
        .then(() => {
          server.close();
          quitReady = true;
          app.quit();
        })
        .catch((error) => {
          quitting = false;
          telegram.resume();
          deliveryBatches.resume();
          vaults.resume();
          checkpoints.resume();
          handoffs.resume();
          existing.start();
          schedules.start();
          catalog.resume();
          terminals.resume();
          dialog.showErrorBox("任务尚未安全停止", redact(error));
          window?.show();
        });
    }
  });
  powerMonitor.on("resume", () => {
    scheduler.log("系统已唤醒，重新核实额度与连接");
    for (const j of store.data.jobs)
      if (j.state === "waiting") j.nextWakeAt = Date.now();
    scheduler.changed();
    void schedules.tick().catch((error) => scheduler.log(error, "warning"));
    if (isWindows) void windowsRoutines.tick().catch(error => scheduler.log(error, "warning"));
  });
  if (isWindows) {
    const monitor = setInterval(() => void autoSyncCockpit(), 5000);
    monitor.unref();
    app.once("will-quit", () => clearInterval(monitor));
  }
  scheduler.start();
  schedules.start();
  if (isWindows) windowsRoutines.start();
  existing.start();
  void cliSetup.ensure().then(async () => {
    if (process.argv.includes("--connect-cockpit")) {
      await Promise.allSettled([accounts.connectCockpit(), accounts.gemini.connectCockpit()].map(task =>
        task.catch(error => scheduler.log(error, "warning"))));
    }
  }).catch(error => scheduler.log(error, "warning"));
  if (!process.argv.includes("--connect-cockpit")) void accounts.gemini.reconnectCockpit().catch(error => scheduler.log(error, "warning"));
}
async function openAuth(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    !["auth.openai.com", "chatgpt.com", "accounts.google.com"].includes(url.hostname)
  )
    throw new Error("登录链接不是官方 HTTPS 地址");
  await shell.openExternal(url.toString());
}
