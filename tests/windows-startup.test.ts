import { expect, it, vi } from "vitest";
import { WindowsStartup, WINDOWS_APP_ID, START_HIDDEN_ARGUMENT, type StartupAdapter } from "../src/main/windows-startup";

const executable = "C:\\Program Files\\Supercode\\Supercode.exe";
function fixture(mode: "installed" | "portable" | "development" | "unpacked" = "installed") {
  let entry: any;
  const adapter: StartupAdapter = {
    get: vi.fn(() => ({ openAtLogin: !!entry, executableWillLaunchAtLogin: !!entry?.enabled, launchItems: entry ? [{ ...entry, scope: "user" }] : [] })),
    set: vi.fn(value => { entry = value.openAtLogin ? { ...value } : undefined; }),
  };
  return { service: new WindowsStartup({ platform: "win32", mode, executable, adapter }), adapter, replace: (value: any) => { entry = value; } };
}
it("registers the installed executable with a dedicated hidden-launch argument and verifies actual OS state", () => {
  const f = fixture();
  expect(f.service.read().enabled).toBe(false);
  expect(f.service.set({ enabled: true, launchHidden: true })).toMatchObject({ enabled: true, launchHidden: true, registered: true });
  expect(f.adapter.set).toHaveBeenCalledWith({ name: WINDOWS_APP_ID, path: executable, args: [START_HIDDEN_ARGUMENT], openAtLogin: true, enabled: true });
  expect(f.service.set({ enabled: false, launchHidden: true })).toMatchObject({ enabled: false, registered: false });
});
it.each(["portable", "development", "unpacked"] as const)("never registers a %s executable", mode => {
  const f = fixture(mode);
  expect(f.service.read().supported).toBe(false);
  expect(() => f.service.set({ enabled: true, launchHidden: false })).toThrow();
  expect(f.adapter.set).not.toHaveBeenCalled();
});
it("shows an entry disabled in Windows Startup apps without claiming it is enabled", () => {
  const f = fixture();
  f.replace({ name: WINDOWS_APP_ID, path: executable, args: [], enabled: false });
  expect(f.service.read()).toMatchObject({ enabled: false, registered: true, blockedBySystem: true });
});
it("rolls back when Windows does not accept a setting", () => {
  const f = fixture();
  vi.mocked(f.adapter.set).mockImplementation(() => {});
  expect(() => f.service.set({ enabled: true, launchHidden: true })).toThrow("未确认生效");
  expect(f.adapter.set).toHaveBeenLastCalledWith(expect.objectContaining({ openAtLogin: false }));
});
it("ignores another program or machine entry and rejects unknown input fields", () => {
  const f = fixture();
  f.replace({ name: "Another app", path: executable, args: [], enabled: true });
  expect(f.service.read().registered).toBe(false);
  expect(() => f.service.set({ enabled: true, launchHidden: true, path: "evil.exe" })).toThrow();
});
