import { expect, it } from "vitest";
import { windowsCommandAllowedAfterShutdownFailure as allowed } from "../src/main/windows-command-policy";
it.each(["chat.agent.open", "chat.fork", "chat.branchAt", "chat.goal.update", "chat.send", "chat.submit", "chat.creation.submit", "schedule.save", "schedule.run", "workspace.write", "terminal.open", "terminal.write", "catalog.operation", "desktop.preferences", "windows.settings.save", "windows.startup.set", "windows.appearance.apply", "future.mutation"])("blocks %s after a partial failed shutdown", name => {
  expect(allowed(name, {})).toBe(false);
});
it("keeps inspection, safe export, stop/cancel and retry available without admitting resume", () => {
  for (const name of ["windows.system.read", "windows.support.preview", "windows.support.export", "windows.shutdown.retry", "snapshot", "operations.read", "chat.read", "workspace.read", "data.open", "clipboard.writeText", "terminal.close", "account.cancelLogin", "history.importAll.cancel", "delivery.cancel"])
    expect(allowed(name)).toBe(true);
  for (const name of ["job.control", "jobs.control"]) {
    expect(allowed(name, { action: "pause" })).toBe(true);
    expect(allowed(name, { action: "cancel" })).toBe(true);
    expect(allowed(name, { action: "resume" })).toBe(false);
    expect(allowed(name, null)).toBe(false);
  }
});
