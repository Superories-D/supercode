import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { Accounts } from "../src/core/accounts";
import { CockpitTools, reconcileCockpit, updateCockpitPriority } from "../src/core/cockpit-tools";
import { Store } from "../src/core/store";
import { eligible } from "../src/core/quota";
import { routedProviderAccounts } from "../src/shared/providers";
import type { Account } from "../src/shared/types";

const email = "shared@example.test";
const rows = ["codex_000001", "codex_000002"].map((id, index) => ({
  id, email, plan: "team", name: "Workspace " + index, tags: [], extra: "do-not-copy",
}));
const unavailable = () => { throw Error("No credential vault access expected"); };
// Never open an installed CLI, even if a directory entry is misrouted.
vi.mock("../src/core/rpc", () => ({
  Rpc: { open: vi.fn(async () => { throw Error("Unexpected native CLI"); }), assertHomeIdle: vi.fn(async () => {}) },
}));

function fixture() {
  const store = new Store("unused");
  vi.spyOn(store, "save").mockResolvedValue(undefined);
  const calls: string[][] = [];
  const state = {
    rows: [...rows], projected: 0, bound: 0, offline: false, canRefresh: true,
    workspaces: ["workspace-a", "workspace-b"], generation: [3, 5], expired: [false, false],
  };
  const resolve = vi.fn((owner: string, requestedEmail: string, useSession: boolean) => {
    const i = rows.findIndex(row => row.id === owner && row.email === requestedEmail);
    if (i < 0) return undefined;
    return {
      workspace: state.workspaces[i], generation: state.generation[i], expired: state.expired[i],
      ...(useSession ? { access: "synthetic-access-" + i + "-" + state.generation[i] } : {}),
    };
  });
  const invoke = async (args: string[]) => {
    calls.push(args);
    if (args[0] === "list") return state.rows;
    if (state.offline) throw Error("offline");
    if (args[1] === "list") return state.rows;
    if (args[1] === "codex-status") return { boundAccountId: rows[state.bound].id };
    if (args[1] !== "quota") throw Error("Unexpected command");
    if (args.includes("--refresh")) {
      const i = rows.findIndex(row => row.id === args[3]);
      state.expired[i] = false;
      state.generation[i]++;
    }
    return {
      accountId: args[3], platform: "codex",
      quota: { status: "available", updatedAt: Math.floor(Date.now() / 1000), data: {
        hourly: { remainingPercent: 92, windowMinutes: 300, resetAt: 1876000000 },
      } },
    };
  };
  const tools = new CockpitTools(invoke, async () => ({
    owner: rows[state.projected].id, email, generation: state.generation[state.projected],
  }), () => ({ resolve, canRefresh: () => state.canRefresh }));
  const accounts = new Accounts(store, { encrypt: unavailable, decrypt: unavailable }, () => {}, undefined, tools);
  return { accounts, tools, state, calls, resolve, store };
}

describe("Cockpit Tools directory", () => {
  it("routes all managed IDs with distinct workspaces, without copying credentials or switching profiles", async () => {
    const {store, accounts, calls, resolve} = fixture();
    expect(await accounts.syncCockpit()).toEqual({ count: 2, current: 1 });
    const [a, b] = store.data.accounts;
    expect(a.id).not.toBe(b.id);
    expect(a.label).not.toBe(b.label);
    expect(a.cockpitCodex).toMatchObject({ current: true, workspace: "workspace-a", generation: 3 });
    expect(b.cockpitCodex).toMatchObject({ current: false, workspace: "workspace-b", generation: 5 });
    expect(b.quotas.codex.primary?.usedPercent).toBe(8);
    expect(b.quotas.codex.primary?.resetsAt).toBe(1876000000000);
    expect(eligible(b, "codex", Date.now())).toBe(true);
    expect(routedProviderAccounts(store.data.accounts, "codex")).toEqual([a, b]);
    expect(routedProviderAccounts(store.data.accounts, "codex", "desktop")).toEqual([]);
    expect(resolve.mock.calls.every(([, , session]) => !session)).toBe(true);
    expect(JSON.stringify(store.data)).not.toMatch(/do-not-copy|synthetic-access/);
    expect(calls.flat()).not.toContain("--refresh");
    expect(calls.flat()).not.toContain("switch");
    await expect(accounts.remove(b.id)).rejects.toThrow();
  });

  it("keeps a linked card's preferences, a manual fallback and history across removal and return", async () => {
    const { tools } = fixture();
    const old = { id: "linked", label: "keep", email, enabled: false, fastMode: true,
      cockpitCodex: { owner: rows[0].id, email, workspace: "workspace-a" }, quotas: {} } as Account;
    const pool = [old];
    const directory = await tools.read();
    reconcileCockpit(pool, directory);
    expect(pool).toHaveLength(2);
    expect(pool[0]).toMatchObject({ id: "linked", label: "keep", fastMode: true, enabled: false,
      cockpitCodex: { managed: true, workspace: "workspace-a" } });
    const local = { id: "manual", email, identity: "workspace-c", enabled: true } as Account;
    pool.push(local);
    expect(routedProviderAccounts(pool, "codex")).toEqual([pool[1], local]);
    expect(reconcileCockpit(pool, directory).changed).toBe(false);
    reconcileCockpit(pool, { rows: [], quotas: new Map() });
    expect(old.cockpitCodex?.missing).toBe(true);
    expect(routedProviderAccounts(pool, "codex")).toEqual([local]);
    reconcileCockpit(pool, directory);
    expect(pool[0]).toMatchObject({ id: "linked", enabled: false, fastMode: true });
    expect(local).toEqual({ id: "manual", email, identity: "workspace-c", enabled: true });
  });

  it("honors local reordering and disables duplicate manual credentials only for the same workspace", async () => {
    const { accounts, store, state, calls } = fixture();
    state.projected = state.bound = 1;
    const duplicate = { id: "duplicate", email, identity: "workspace-a", enabled: true } as Account;
    const manual = { id: "manual", email, identity: "workspace-c", enabled: true } as Account;
    store.data.accounts.push(duplicate, manual);
    await accounts.syncCockpit(false);
    const [b, a] = store.data.accounts;
    expect(b.cockpitCodex).toMatchObject({ workspace: "workspace-b", current: true });
    expect(routedProviderAccounts(store.data.accounts, "codex")).toEqual([b, a, manual]);
    store.data.accounts = [a, b, duplicate, manual];
    expect(updateCockpitPriority(store.data.accounts)).toBe(true);
    await accounts.syncCockpit(false);
    expect(a.cockpitCodex?.current).toBe(true);
    expect(b.cockpitCodex?.current).toBe(false);
    expect(routedProviderAccounts(store.data.accounts, "codex")).toEqual([a, b, manual]);
    a.enabled = false;
    updateCockpitPriority(store.data.accounts);
    expect(b.cockpitCodex?.current).toBe(true);
    expect(calls.flat()).not.toContain("switch");
  });

  it("moves a managed account first inside Relay during active work and keeps priority across sync", async () => {
    const { store, accounts, state, calls } = fixture();
    await accounts.syncCockpit(false);
    const [a, b] = store.data.accounts;
    a.fastMode = true;
    a.status = "ready";
    store.data.jobs.push({ id: "running", accountId: a.id, state: "running" } as typeof store.data.jobs[number]);
    await accounts.switchCockpit(b.id);
    expect(store.data.accounts.map(row => row.id)).toEqual([b.id, a.id]);
    expect(store.data.jobs[0]).toMatchObject({ accountId: a.id, state: "running" });
    expect(a.cockpitCodex?.current).toBe(false);
    expect(b.cockpitCodex?.current).toBe(true);
    expect(state.projected).toBe(0);
    await accounts.syncCockpit(false);
    expect(routedProviderAccounts(store.data.accounts, "codex")).toEqual([b, a]);
    expect(b.cockpitCodex?.current).toBe(true);
    expect(a).toMatchObject({ fastMode: true, status: "ready" });
    state.projected = state.bound = 1;
    await accounts.syncCockpit(false);
    state.projected = state.bound = 0;
    state.generation[0]++;
    await accounts.syncCockpit(false);
    expect(a.cockpitCodex?.generation).toBe(4);
    expect(b.cockpitCodex?.current).toBe(true);
    expect(store.data.accounts.map(row => row.id)).toEqual([b.id, a.id]);
    expect(calls.flat()).not.toContain("switch");
    expect(calls.flat()).not.toContain("quota");
  });

  it("reads the latest session for a nonpreferred ID and rejects stale generations or another workspace", async () => {
    const { accounts, store, state, calls, resolve } = fixture();
    await accounts.syncCockpit(false);
    const b = store.data.accounts[1];
    state.generation[1] = 9;
    await expect(accounts.refreshTokens(b.id)).resolves.toEqual({
      tokens: { access_token: "synthetic-access-1-9", account_id: "workspace-b", id_token: "" },
    });
    expect(resolve).toHaveBeenCalledWith(rows[1].id, email, true);
    expect(b.cockpitCodex?.generation).toBe(9);
    state.generation[1] = 8;
    await expect(accounts.refreshTokens(b.id)).rejects.toThrow();
    state.generation[1] = 10;
    state.workspaces[1] = "workspace-a";
    await expect(accounts.refreshTokens(b.id)).rejects.toThrow();
    expect(b.cockpitCodex).toMatchObject({ generation: 9, workspace: "workspace-b" });
    expect(JSON.stringify(store.data)).not.toContain("synthetic-access");
    expect(calls.flat()).not.toContain("--refresh");
    expect(calls.flat()).not.toContain("switch");
  });

  it("refreshes only an expired session with permission, rereads the new generation and shares overlapping requests", async () => {
    const { accounts, store, state, calls } = fixture();
    await accounts.syncCockpit(false);
    const b = store.data.accounts[1];
    state.expired[1] = true;
    state.canRefresh = false;
    await expect(accounts.refreshTokens(b.id)).rejects.toThrow();
    expect(calls.flat()).not.toContain("--refresh");
    state.canRefresh = true;
    const fresh = await Promise.all([accounts.refreshTokens(b.id), accounts.refreshTokens(b.id)]);
    expect(fresh.map(v => v.tokens.access_token)).toEqual(["synthetic-access-1-6", "synthetic-access-1-6"]);
    expect(calls.filter(args => args.includes("--refresh"))).toEqual([
      ["account", "quota", "codex", rows[1].id, "--refresh"],
    ]);
    expect(b.cockpitCodex?.generation).toBe(6);
    expect(calls.flat()).not.toContain("switch");
    expect(JSON.stringify(store.data)).not.toContain("synthetic-access");
  });

  it("preserves priority offline, rejects disabled or missing entries and rejects malformed directories", async () => {
    const { accounts, tools, store, state, calls } = fixture();
    await accounts.syncCockpit(false);
    const [a, b] = store.data.accounts;
    b.enabled = false;
    await expect(accounts.switchCockpit(b.id)).rejects.toThrow();
    b.enabled = true;
    state.offline = true;
    expect((await accounts.syncCockpit()).count).toBe(2);
    await accounts.switchCockpit(b.id);
    expect(store.data.accounts[0].id).toBe(b.id);
    state.offline = false;
    state.bound = 1;
    expect((await tools.read()).current).toBeUndefined();
    state.rows = [rows[0], rows[0]];
    await expect(accounts.syncCockpit()).rejects.toThrow("目录");
    expect(store.data.accounts[0].id).toBe(b.id);
    state.rows = [rows[0]];
    await accounts.syncCockpit(false);
    expect(b.cockpitCodex?.missing).toBe(true);
    await expect(accounts.switchCockpit(b.id)).rejects.toThrow();
    expect(routedProviderAccounts(store.data.accounts, "codex")).toEqual([a]);
    expect(calls.flat()).not.toContain("switch");
  });

  it("only changes the accounts field during an offline, single-instance import", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-cockpit-"));
    try {
      const store = new Store(root);
      const initial = {version:1, jobs:[{id:"existing",state:"running"}],settings:{custom:1},
        logs:[], accounts:[], future:{preserve:true}};
      const file = path.join(root,"state.json");
      await fs.writeFile(file,JSON.stringify(initial));
      await store.load({accountsOnly:true});
      reconcileCockpit(store.data.accounts, await fixture().tools.read());
      await store.save();
      const saved = JSON.parse(await fs.readFile(file,"utf8"));
      expect(saved.accounts).toHaveLength(2);
      expect({...saved,accounts:[]}).toEqual(initial);
      expect(JSON.parse(await fs.readFile(path.join(root,"state.previous.json"),"utf8"))).toEqual(initial);
    } finally { await fs.rm(root,{recursive:true,force:true}); }
  });
});
