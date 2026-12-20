import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import type { AuthCache } from "./accounts";
import type { Rpc } from "./rpc";
import type { WorkerAuth } from "./worker";

export interface CockpitIdentity { owner: string; email: string; generation?: number }

export function cockpitCodexHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
}

// Cockpit's projection records identity and generation metadata only.
export async function cockpitIdentity(home = cockpitCodexHome()): Promise<CockpitIdentity> {
  const file = path.join(home, ".cockpit_codex_auth.json");
  const stat = await fs.stat(file).catch(() => undefined);
  if (!stat?.isFile() || stat.size > 65536) throw Error("请先在 Cockpit 将登录应用到当前 Codex 配置");
  const value = JSON.parse(await fs.readFile(file, "utf8"));
  const owner = value.credential_account_id ?? value.account_id;
  const email = value.credential_email ?? value.email;
  if (value.writer !== "cockpit" || typeof owner !== "string" || !owner || typeof email !== "string" || !email)
    throw Error("Cockpit 登录标记无效");
  const generation = value.credential_token_generation ?? value.token_generation;
  return { owner, email, ...(Number.isSafeInteger(generation) && generation >= 0 ? { generation } : {}) };
}

export function verifyCockpitAccount(expected: CockpitIdentity, current: CockpitIdentity, read: any, workspace?: string) {
  if (expected.owner !== current.owner || expected.email.toLowerCase() !== current.email.toLowerCase() ||
      read?.account?.type !== "chatgpt" || read.account.email?.toLowerCase() !== current.email.toLowerCase() ||
      (workspace && workspace !== read.workspaceRouting?.chatgptAccountId))
    throw Error("Cockpit 当前登录已变化，请在账户设置重新连接");
}

type SharedIdentity = CockpitIdentity & { workspace?: string };

// Only the account probe opens the native profile. The short-lived access
// token passes through stdio to a managed worker, never through the vault.
export async function cockpitSession(
  rpc: Pick<Rpc, "call">,
  expected: SharedIdentity,
  refreshToken: boolean,
): Promise<AuthCache> {
  const status = await rpc.call("getAuthStatus", { includeToken: true, refreshToken });
  if (!["chatgpt", "chatgptAuthTokens"].includes(status?.authMethod) ||
      typeof status?.authToken !== "string" || !status.authToken)
    throw Error("原生 Codex 未提供可共享的 ChatGPT 登录，请检查 Cockpit 登录和 CLI 版本");
  const read = await rpc.call("account/read", { refreshToken: false });
  verifyCockpitAccount(expected, await cockpitIdentity(), read, expected.workspace);
  const workspace = read.workspaceRouting?.chatgptAccountId;
  if (typeof workspace !== "string" || !workspace)
    throw Error("无法确认 Cockpit 对应的 ChatGPT 工作区，请更新原生 Codex CLI");
  return { tokens: { access_token: status.authToken, id_token: "", account_id: workspace } };
}

export async function loginCodexWorker(rpc: Pick<Rpc, "call">, auth: WorkerAuth) {
  const { cockpitCodex, accessToken, chatgptAccountId, chatgptPlanType } = auth;
  await rpc.call("account/login/start", {
    type: "chatgptAuthTokens", accessToken, chatgptAccountId, chatgptPlanType,
  });
  if (cockpitCodex) {
    const read = await rpc.call("account/read", { refreshToken: false });
    verifyCockpitAccount(cockpitCodex, cockpitCodex.managed ? cockpitCodex : await cockpitIdentity(), read, chatgptAccountId);
  }
}
