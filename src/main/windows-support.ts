import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Snapshot } from "../shared/types";
import type { WindowsAbout, WindowsHealth, WindowsRecoveryView, WindowsShutdownView } from "../shared/windows-system";

export interface WindowsSupportInput {
  snapshot: Snapshot;
  about: WindowsAbout;
  health: WindowsHealth;
  recovery: WindowsRecoveryView;
  shutdown: WindowsShutdownView;
}
const count = (value: number) => Number.isSafeInteger(value) && value >= 0 ? value : 0;
const version = (value: string) => /^\d+(?:\.\d+){0,3}(?:[-+][a-zA-Z0-9.-]{1,60})?$/.test(value) ? value : "unavailable";
const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T) => allowed.includes(value as T) ? value as T : fallback;
const stateNames = ["queued", "preparing", "running", "pausing", "rotating", "waiting", "watching", "paused", "needs_attention", "completed", "cancelled"] as const;
const healthIds = new Set(["platform", "cli", "encryption", "native-host", "data-store", "disk", "renderer", "build", "settings"]);
const recoveryReasons = ["crashed", "unresponsive", "manual", "responsive", "reload-limit", "reload-failed", "shutdown", "none"] as const;
const shutdownSteps = ["sessions", "schedules", "cli", "notifications", "delivery-plans", "delivery-batches", "vault", "checkpoints", "account-import", "history-import", "scheduler", "terminals", "catalog", "operations-history", "windows-settings", "command-server", "desktop-preferences"] as const;

/** Construct from individual fields; never sanitize and serialize a raw snapshot. */
export function buildWindowsSupportReport(input: WindowsSupportInput, now = Date.now()) {
  const { snapshot, about, health, recovery, shutdown } = input;
  const states = Object.fromEntries(stateNames.map(state => [state, snapshot.jobs.filter(job => job.state === state).length]));
  const accountStates = Object.fromEntries(["ready", "unknown", "limited", "reauth", "offline"].map(state => [state, snapshot.accounts.filter(account => account.status === state).length]));
  return {
    schemaVersion: 1,
    generatedAt: new Date(now).toISOString(),
    privacy: { taskContent: false, accountIdentities: false, paths: false, rawLogs: false,
      excluded: ["prompts", "messages", "titles", "task-identifiers", "workspace-paths", "attachments", "account-identities", "credentials", "raw-errors", "raw-logs"] },
    environment: {
      appVersion: version(about.appVersion), sourceVersion: version(about.sourceVersion),
      platform: pick(about.platform, ["win32", "linux", "darwin", "unknown"], "unknown"),
      arch: pick(about.arch, ["x64", "arm64", "ia32", "unknown"], "unknown"),
      osRelease: version(about.osRelease), electron: version(about.electron), chromium: version(about.chromium), node: version(about.node),
      mode: pick(about.mode, ["installed", "portable", "unpacked", "development"], "development"),
      ...(about.build && /^[a-f0-9]{64}$/.test(about.build.source) ? { sourceFingerprint: about.build.source } : {}),
    },
    health: health.checks.filter(check => healthIds.has(check.id)).map(check => ({ id: check.id, status: pick(check.status, ["ok", "warning", "error"], "warning") })),
    memory: { processBytes: count(health.memory.processBytes), freeSystemBytes: count(health.memory.freeSystemBytes), totalSystemBytes: count(health.memory.totalSystemBytes) },
    ...(health.disk ? { disk: { availableBytes: count(health.disk.availableBytes) } } : {}),
    tasks: {
      total: snapshot.jobs.length, states,
      recovering: snapshot.jobs.filter(job => job.recoveryRequired).length,
      queuedMessages: snapshot.jobs.reduce((sum, job) => sum + (job.queuedMessages?.length || 0), 0),
      deliveryBlocked: snapshot.jobs.filter(job => job.delivery?.blockedCompletion).length,
      pendingApprovals: snapshot.approvals.length,
    },
    accounts: { total: snapshot.accounts.length, enabled: snapshot.accounts.filter(account => account.enabled).length, states: accountStates },
    dispatch: { paused: !!snapshot.dispatch?.paused, heldProjects: snapshot.dispatch?.projects.length || 0 },
    logs: { retained: snapshot.logs.length, warnings: snapshot.logs.filter(log => log.level === "warning").length, errors: snapshot.logs.filter(log => log.level === "error").length },
    recovery: { state: pick(recovery.state, ["healthy", "recovering", "attention"], "attention"), reloads: count(recovery.reloads), reason: pick(recovery.lastReason, recoveryReasons, "none") },
    shutdown: {
      state: pick(shutdown.state, ["idle", "running", "failed", "complete"], "idle"),
      completed: shutdown.completed.filter(step => shutdownSteps.includes(step as typeof shutdownSteps[number])),
      ...(shutdown.current && shutdownSteps.includes(shutdown.current as typeof shutdownSteps[number]) ? { current: shutdown.current } : {}),
      ...(shutdown.failed && shutdownSteps.includes(shutdown.failed as typeof shutdownSteps[number]) ? { failed: shutdown.failed } : {}),
    },
  };
}
export type WindowsSupportReport = ReturnType<typeof buildWindowsSupportReport>;
export interface WindowsSupportPreview { id: string; createdAt: number; expiresAt: number; report: WindowsSupportReport }
export class WindowsSupportReports {
  private previews = new Map<string, WindowsSupportPreview>();
  constructor(private now = Date.now) {}
  preview(input: WindowsSupportInput): WindowsSupportPreview {
    const now = this.now();
    for (const [id, preview] of this.previews) if (preview.expiresAt <= now) this.previews.delete(id);
    while (this.previews.size >= 4) this.previews.delete(this.previews.keys().next().value!);
    const preview = { id: randomUUID(), createdAt: now, expiresAt: now + 15 * 60_000, report: buildWindowsSupportReport(input, now) };
    this.previews.set(preview.id, preview);
    return structuredClone(preview);
  }
  read(id: string): WindowsSupportReport {
    const preview = this.previews.get(id);
    if (!preview || preview.expiresAt <= this.now()) throw Error("诊断预览已过期，请重新生成后导出。");
    return structuredClone(preview.report);
  }
}
export function assertSupportDestination(dataRoot: string, file: string) {
  const relative = path.relative(path.resolve(dataRoot), path.resolve(file));
  if (!relative || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative)))
    throw Error("请将诊断报告保存到应用数据目录之外，避免覆盖配置。");
}
