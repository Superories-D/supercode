import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { GeminiAccounts } from "../src/core/gemini-accounts";
import { probeCockpitAntigravity } from "../src/core/cockpit-antigravity";
import { Store } from "../src/core/store";
import type { Account, Job } from "../src/shared/types";

vi.mock("../src/core/cockpit-antigravity", () => ({ probeCockpitAntigravity: vi.fn() }));

const probe = vi.mocked(probeCockpitAntigravity);
const network = vi.fn(() => { throw Error("Unexpected network request"); });
const model = (id: string) => ({ id, model: id, displayName: id, description: "", defaultReasoningEffort: "", supportedReasoningEfforts: [] });
let store: Store;
let gemini: GeminiAccounts;

beforeEach(async () => {
  vi.stubGlobal("fetch", network.mockClear());
  store = new Store(await fs.mkdtemp(path.join(os.tmpdir(), "supercode-agy-")));
  store.data.settings.antigravityCliPath = "mock-agy";
  probe.mockReset().mockResolvedValue([model("first")]);
  gemini = new GeminiAccounts(store, vi.fn());
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await gemini.drain();
  await fs.rm(store.root, { recursive: true, force: true });
  expect(network).not.toHaveBeenCalled();
});

describe("native Antigravity accounts", () => {
  it("has no OAuth callback or import entry points", () => {
    expect(gemini).not.toHaveProperty("beginLogin");
    expect(gemini).not.toHaveProperty("import");
    expect(gemini.cockpitStatus()).toEqual({ connected: false });
  });

  it.each(["auth", "inspect", "refreshTokens"] as const)("rejects a non-shared account on %s before any probe", async method => {
    store.data.accounts.push({ id: "legacy", provider: "gemini", gemini: { runtime: "antigravity" } } as Account);
    await expect(gemini[method]("legacy")).rejects.toMatchObject({ kind: "auth" });
    expect(probe).not.toHaveBeenCalled();
    expect(await fs.readdir(store.root)).toEqual([]);
  });

  it("keeps only ACP metadata and returns an empty worker credential envelope", async () => {
    const account = await gemini.connectCockpit(" My CLI ");
    expect(probe).toHaveBeenCalledWith("mock-agy", path.join(store.root, "cockpit-antigravity", account.id));
    expect(account).toMatchObject({ label: "My CLI", status: "ready", quotas: {}, modelAccess: { ids: ["first"], complete: true } });
    expect(gemini.cockpitStatus()).toMatchObject({ connected: true, ready: true, enabled: true });
    expect(await gemini.auth(account.id)).toEqual({
      provider: "gemini", gemini: { runtime: "antigravity", authSource: "cockpit", access_token: "" },
      tokens: { access_token: "", id_token: "" },
    });
    expect(probe).toHaveBeenCalledOnce();
    expect(JSON.stringify(store.data.accounts)).not.toMatch(/access_token|refresh_token|id_token/);
    await expect(fs.access(path.join(store.root, "vault"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refreshes through the native session and replaces old model permissions", async () => {
    const account = await gemini.connectCockpit();
    probe.mockResolvedValueOnce([model("second")]);
    expect((await gemini.refreshTokens(account.id)).gemini.authSource).toBe("cockpit");
    expect(account.modelAccess?.ids).toEqual(["second"]);
    expect(account.gemini?.models).toEqual([model("second")]);
    expect(account.quotas).toEqual({});
  });

  it("serializes simultaneous connections into a single account", async () => {
    const [a, b] = await Promise.all([gemini.connectCockpit("first"), gemini.connectCockpit("second")]);
    expect(a).toBe(b);
    expect(a.label).toBe("second");
    expect(store.data.accounts).toHaveLength(1);
  });

  it("leaves a failed initial connection unregistered", async () => {
    probe.mockRejectedValueOnce(Error("offline"));
    await expect(gemini.connectCockpit()).rejects.toThrow("offline");
    expect(store.data.accounts).toEqual([]);
  });

  it("distinguishes native authentication failures from temporary failures and recovers", async () => {
    const account = await gemini.connectCockpit();
    probe.mockRejectedValueOnce(Object.assign(Error("signed out"), { kind: "auth" })).mockRejectedValueOnce(Error("offline"));
    await expect(gemini.inspect(account.id)).rejects.toThrow("signed out");
    expect(account).toMatchObject({ status: "reauth", blockedUntil: null });
    await expect(gemini.inspect(account.id)).rejects.toThrow("offline");
    expect(account.status).toBe("offline");
    expect(account.blockedUntil).toBeGreaterThan(Date.now());
    await gemini.reconnectCockpit();
    expect(account).toMatchObject({ status: "ready", blockedUntil: null, failureCount: 0 });
    expect(account.lastError).toBeUndefined();
  });

  it("does not change or remove a shared profile while its task is active", async () => {
    const account = await gemini.connectCockpit();
    store.data.jobs.push({ accountId: account.id, state: "running" } as Job);
    await gemini.reconnectCockpit();
    await expect(gemini.connectCockpit()).rejects.toThrow("暂停");
    await expect(gemini.remove(account.id)).rejects.toThrow("暂停");
    expect(probe).toHaveBeenCalledOnce();
  });

  it("removes only the worker profile and account on disconnect", async () => {
    const account = await gemini.connectCockpit();
    const profile = path.join(store.root, "cockpit-antigravity", account.id);
    await fs.mkdir(profile, { recursive: true });
    await gemini.remove(account.id);
    await expect(fs.access(profile)).rejects.toMatchObject({ code: "ENOENT" });
    expect(gemini.cockpitStatus()).toEqual({ connected: false });
  });

  it("drains pending probes and rejects new connections during shutdown", async () => {
    const pending = gemini.connectCockpit();
    await gemini.drain();
    await expect(pending).resolves.toMatchObject({ status: "ready" });
    await expect(gemini.connectCockpit()).rejects.toThrow("shutting down");
    expect(probe).toHaveBeenCalledOnce();
  });
});
