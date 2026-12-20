/** A partially completed shutdown is inspection/stop/retry only. Unknown future
 * commands fail closed so they cannot reopen a service that already stopped. */
const inspectionCommands = new Set([
  "snapshot", "desktop.read", "cli.status", "window.menu", "clipboard.writeText", "data.open", "link.open",
  "windows.system.read", "windows.health.read", "windows.shutdown.read", "windows.shutdown.retry",
  "windows.workbench.read", "windows.workbench.item.read", "windows.workbench.item.history", "windows.workbench.run.pause",
  "windows.context.list", "windows.context.pack", "windows.context.compare", "windows.context.search", "windows.context.export",
  "windows.verification.read", "windows.verification.detail", "windows.verification.compare", "windows.verification.export", "windows.verification.cancel", "windows.verification.recover",
  "windows.playbooks.read", "windows.playbooks.export",
  "windows.projectSetup.read", "windows.blueprints.read", "windows.storage.read", "windows.storage.cancel",
  "windows.feedback.read", "windows.feedback.detail", "windows.feedback.verify", "windows.feedback.exportStatus", "windows.feedback.exportFeedback", "windows.feedback.cancel",
  "windows.migration.read", "windows.migration.detail", "windows.migration.verify", "windows.migration.history", "windows.migration.cancel",
  "windows.workActions.read", "windows.workviews.read", "windows.workviews.reload", "windows.routines.read", "windows.routines.export",
  "windows.workBatches.read", "windows.baselines.read", "windows.baselines.detail", "windows.baselines.compare", "windows.baselines.export",
  "windows.evidenceSearch.read", "windows.evidenceSearch.query", "windows.evidenceSearch.page", "windows.evidenceSearch.detail", "windows.evidenceSearch.export",
  "windows.traceability.read", "windows.traceability.inspect", "windows.traceability.export", "windows.projectBudgets.read", "windows.continuity.read", "windows.continuity.reload",
  "windows.runComparisons.read", "windows.runComparisons.preview", "windows.runComparisons.export", "windows.runComparisons.rework",
  "windows.consistency.read", "windows.consistency.scan", "windows.consistency.export", "windows.navigation.catalog", "windows.navigation.resolve",
  "windows.verification.rescan", "windows.deliveries.read", "windows.deliveries.detail", "windows.deliveries.verify", "windows.deliveries.compare", "windows.deliveries.diff", "windows.deliveries.cancel",
  "windows.milestones.read", "windows.milestones.detail", "windows.milestones.verify", "windows.milestones.readiness", "windows.milestones.compare", "windows.milestones.cancel",
  "windows.support.preview", "windows.support.export", "windows.preferences.status", "windows.recovery.reload", "logs.export",
  "operations.read", "operations.history", "recovery.plan", "recovery.inspect", "telegram.read",
  "delivery.read", "delivery.plans", "delivery.batches", "delivery.batch.export", "delivery.export",
  "vault.list", "vault.detail", "vault.references", "vault.open",
  "checkpoints.list", "checkpoints.detail", "checkpoints.linkedReview", "checkpoints.open", "checkpoints.openRestore",
  "templates.list", "history.importAll.status", "session.inspect",
  "chat.read", "chat.search", "chat.searchItem", "chat.turns", "chat.questions.read", "chat.watch",
  "chat.assets.list", "chat.asset.read", "chat.asset.open", "chat.source.open", "job.directory", "job.report", "job.report.save",
  "workflow.report", "workflow.report.save", "terminal.list", "terminal.read",
  "terminal.close", "account.cancelLogin", "history.importAll.cancel", "delivery.cancel", "delivery.batch.cancel", "vault.cancel", "checkpoints.cancel",
  "workspace.files", "workspace.read", "workspace.open", "workspace.reveal", "workspace.diff", "workspace.changes", "workspace.branches", "workspace.branchList",
]);
export function windowsCommandAllowedAfterShutdownFailure(name: string, args?: unknown): boolean {
  if (inspectionCommands.has(name)) return true;
  if ((name === "job.control" || name === "jobs.control") && args && typeof args === "object" && !Array.isArray(args)) {
    const action = (args as { action?: unknown }).action;
    return action === "pause" || action === "cancel";
  }
  return false;
}
