import { expect, it } from "vitest";
import { WindowsRuntimeHealth, readWindowsBuildInfo, type WindowsHealthOptions } from "../src/main/windows-health";
const options: WindowsHealthOptions = {
  root: "PRIVATE_DATA_ROOT", nativeHostFile: "PRIVATE_HOST_PATH", buildManifestFile: "PRIVATE_MANIFEST_PATH",
  about: { appVersion: "0.7.0-beta.1", sourceVersion: "0.7.0-beta.1-source", platform: "win32", arch: "x64", osRelease: "10.0.26100", electron: "44.7.0", chromium: "138.0.0", node: "24.0.0", mode: "installed" },
  encrypted: () => true, cli: () => ({ phase: "ready" }), recovery: () => ({ state: "healthy", reloads: 0, updatedAt: 1 }),
};
const probe = {
  readFile: async () => JSON.stringify({ source: "a".repeat(64), version: "0.7.0-beta.1", createdAt: "2026-11-05T00:00:00.000Z", products: [{ name: "PRIVATE_PATH" }], secrets: "PRIVATE_TOKEN" }),
  stat: async () => ({ isFile: () => true, size: 1024 }), access: async () => {}, disk: async () => 2 * 1024 ** 3,
  memory: () => ({ processBytes: 100, freeSystemBytes: 200, totalSystemBytes: 300 }),
};
it("reports observed readiness with bounded version provenance and no private locations", async () => {
  const service = new WindowsRuntimeHealth(options, probe, () => 1000), health = await service.read(), about = await service.about();
  expect(health.checks.every(check => check.status === "ok")).toBe(true);
  expect(health.checkedAt).toBe(1000);
  expect(about.build?.source).toBe("a".repeat(64));
  expect(JSON.stringify({ health, about })).not.toContain("PRIVATE");
});
it("reports missing components, encryption failures and low disk without exposing raw errors", async () => {
  const service = new WindowsRuntimeHealth({ ...options, encrypted: () => false, cli: () => ({ phase: "error" }) }, {
    ...probe, stat: async () => { throw Error("PRIVATE_FAILURE"); }, access: async () => { throw Error("PRIVATE_FAILURE"); }, disk: async () => 10 * 1024 ** 2,
  });
  const health = await service.read();
  for (const id of ["cli", "encryption", "native-host", "data-store", "disk"]) expect(health.checks.find(check => check.id === id)?.status).toBe("error");
  expect(JSON.stringify(health)).not.toContain("PRIVATE");
});
it("does not claim Windows runtime verification on another platform", async () => {
  const health = await new WindowsRuntimeHealth({ ...options, about: { ...options.about, platform: "linux" } }, probe).read();
  expect(health.checks.find(check => check.id === "platform")?.status).toBe("warning");
  expect(health.checks.find(check => check.id === "native-host")?.status).toBe("warning");
});
it("rejects oversized, malformed or untrusted build identifiers", async () => {
  expect(await readWindowsBuildInfo("x", { ...probe, stat: async () => ({ isFile: () => true, size: 3 * 1024 ** 2 }) })).toBeUndefined();
  expect(await readWindowsBuildInfo("x", { ...probe, readFile: async () => JSON.stringify({ source: "PRIVATE", version: "0.7.0", createdAt: "today" }) })).toBeUndefined();
  expect(await readWindowsBuildInfo("x", { ...probe, readFile: async () => "not json" })).toBeUndefined();
});
it("surfaces pending CLI, renderer recovery and settings issues and handles unavailable disk statistics", async () => {
  const health = await new WindowsRuntimeHealth({ ...options, cli: () => ({ phase: "installing" }), recovery: () => ({ state: "recovering", reloads: 1, updatedAt: 1 }), settingsIssue: () => "PRIVATE_FAILURE" }, { ...probe, disk: async () => Number.NaN }).read();
  for (const id of ["cli", "renderer", "settings", "disk"]) expect(health.checks.find(check => check.id === id)?.status).toBe("warning");
  expect(health.disk).toBeUndefined(); expect(JSON.stringify(health)).not.toContain("PRIVATE");
});
