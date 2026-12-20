import type { GeminiRpc } from "./gemini-rpc";

export function sharedSignInRequired() {
  return Object.assign(Error("请先在本机 agy 登录，再接入 Antigravity 共享登录"), { kind: "auth" });
}

/** The native agy process owns sign-in and renewal. Never initiate an interactive ACP login. */
export async function initializeAntigravity(rpc: GeminiRpc) {
  const initialized = await rpc.call("initialize", {
    protocolVersion: 1,
    clientInfo: { name: "codex-relay", title: "Supercode", version: "0.1.0" },
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, auth: { terminal: false } },
  });
  if (initialized?.agentInfo?.name && initialized.agentInfo.name !== "Antigravity ACP Server")
    throw Error("请选择新 Antigravity CLI 的原生 agy 程序");
  if (!Array.isArray(initialized?.authMethods) || !initialized.authMethods.some((method: { id?: unknown } | null) => method?.id === "oauth-personal"))
    throw sharedSignInRequired();
  rpc.notify("initialized", {});
  return initialized;
}
