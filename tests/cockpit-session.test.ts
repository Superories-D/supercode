import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Accounts } from "../src/core/accounts";
import { cockpitSession, loginCodexWorker } from "../src/core/cockpit-codex";
import { workerAuthFor } from "../src/core/provider-routing";
import { Rpc } from "../src/core/rpc";
import { Store } from "../src/core/store";
import type { Account } from "../src/shared/types";

const marker = { owner: "shared", email: "test@example.test", workspace: "workspace" };
const read = { account: { type: "chatgpt", email: marker.email }, workspaceRouting: { chatgptAccountId: marker.workspace } };
const status = { authMethod: "chatgpt", authToken: "ephemeral" };
let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-cockpit-test-"));
  vi.stubEnv("CODEX_HOME", root);
  await fs.writeFile(path.join(root, ".cockpit_codex_auth.json"), JSON.stringify({
    writer: "cockpit", account_id: marker.owner, email: marker.email,
  }));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

it("keeps native credentials out of the managed history and vault, including on refresh", async () => {
  const store = new Store(path.join(root, "managed"));
  const account = { id: randomUUID(), identity: "cockpit:shared", enabled: true, email: marker.email,
    plan: "plus", cockpitCodex: marker, quotas: {}, failureCount: 0 } as Account;
  store.data.accounts.push(account);
  vi.spyOn(store, "save").mockResolvedValue(undefined);
  const unexpected = () => { throw Error("no vault access"); };
  const accounts = new Accounts(store, { encrypt: unexpected, decrypt: unexpected }, () => {});
  const call = vi.fn(async (method: string, _params?: unknown) => {
    if (method === "account/read") return read;
    if (method === "getAuthStatus") return status;
    if (method === "account/rateLimits/read") return { rateLimits: { limitId: "codex", primary: { usedPercent: 12, windowDurationMins: 300 } } };
    throw Error(method);
  });
  const close = vi.fn(async () => {});
  vi.spyOn(Rpc, "open").mockResolvedValue({ call, close } as unknown as Rpc);
  await accounts.inspect(account.id);
  expect(call.mock.calls.some(([m]) => m === "getAuthStatus")).toBe(false);
  const prepared = await accounts.inspect(account.id, false, true);
  const auth = workerAuthFor(account, prepared.auth);
  expect(auth.chatgptAccountId).toBe(marker.workspace);
  expect(auth.accessToken).toBe(status.authToken);
  expect(prepared.auth.tokens.refresh_token).toBeUndefined();
  expect(Rpc.open).toHaveBeenCalledWith(expect.any(String), store.profileHome(account.id), 30000, {}, root);
  const worker = { call: vi.fn(async (_method: string, _params?: unknown) => read) };
  await loginCodexWorker(worker, auth);
  expect(worker.call.mock.calls[0]).toEqual(["account/login/start", {
    type: "chatgptAuthTokens", accessToken: status.authToken,
    chatgptAccountId: marker.workspace, chatgptPlanType: "plus",
  }]);
  expect(await accounts.refreshTokens(account.id)).toEqual(prepared.auth);
  expect(call).toHaveBeenCalledWith("getAuthStatus", { includeToken: true, refreshToken: true });
  expect(close).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(store.data)).not.toContain(status.authToken);
  expect(await fs.readdir(store.profileHome(account.id))).not.toContain("auth.json");
});

it("rejects missing access, API keys and a workspace change during handoff", async () => {
  for (const wrong of [{ ...status, authToken: null }, { ...status, authMethod: "apikey" }]) {
    await expect(cockpitSession({ call: async () => wrong }, marker, false)).rejects.toThrow("ChatGPT");
  }
  const switched = { ...read, workspaceRouting: { chatgptAccountId: "different" } };
  const call = vi.fn().mockResolvedValueOnce(status).mockResolvedValueOnce(switched);
  await expect(cockpitSession({ call }, marker, false)).rejects.toThrow("重新连接");
  await expect(loginCodexWorker({ call: async () => switched }, {
    cockpitCodex: marker, chatgptAccountId: marker.workspace, chatgptPlanType: "plus", accessToken: status.authToken,
  })).rejects.toThrow("重新连接");
});
