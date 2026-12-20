import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { Account, Quota, WindowQuota } from "../shared/types";
import { cockpitIdentity, type CockpitIdentity } from "./cockpit-codex";

const execute = promisify(execFile);
const ownerId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_:.\-]{0,199}$/);
const display = z.string().trim().max(256).refine(s => !/[\x00-\x1f]/.test(s));
const directorySchema = z.array(z.object({
  id: ownerId, email: display, name: display.nullish(), plan: display.nullish(),
})).max(5000);
const statusSchema = z.object({ boundAccountId: ownerId.nullish() });
type Entry = z.infer<typeof directorySchema>[number] & { workspace?: string; generation?: number };
type SessionBridge = {
  resolve(owner: string, email: string, useSession: boolean): {
    workspace: string; generation: number; expired: boolean; access?: string;
  } | undefined | null;
  canRefresh(): boolean;
};

function localPlugin(): SessionBridge {
  const root = process.env.LOCALAPPDATA;
  if (process.platform === "win32" && root && path.isAbsolute(root)) {
    // The optional native bridge is installed independently of Supercode.
    for (const product of ["Supercode", "Codex Relay"]) {
      try {
        return require(path.join(root, product, "integrations", "cockpit-session-v1.node"));
      } catch { /* A missing add-on must not prevent startup. */ }
    }
  }
  throw Error("同步全部账户需另行安装兼容的 Cockpit 本地会话组件");
}
type Command = (args: string[], timeout: number) => Promise<unknown>;
export type CockpitDirectory = {
  rows: Entry[];
  current?: CockpitIdentity;
  quotas: Map<string, Quota>;
};

async function cliLocation() {
  if (process.platform !== "win32") return;
  for (const base of [process.env.LOCALAPPDATA, process.env.ProgramFiles]) {
    if (!base || !path.isAbsolute(base)) continue;
    const file = path.join(base, "Cockpit Tools", "cockpit-cli-bundled.exe");
    if ((await fs.lstat(file).catch(() => undefined))?.isFile()) return file;
  }
}

async function command(args: string[], timeout: number) {
  const cli = await cliLocation();
  if (!cli) throw Error("找不到 Cockpit Tools 桌面版自带的 CLI");
  try {
    const { stdout } = await execute(cli, [...args, "--json"], {
      timeout, windowsHide: true, encoding: "utf8", maxBuffer: 4 * 1024 * 1024,
    });
    return JSON.parse(stdout);
  } catch {
    // Never copy CLI stderr, command arguments or malformed replies into logs.
    throw Error("无法连接 Cockpit Tools，请确认桌面端已打开并支持账户管理");
  }
}

function windowQuota(raw: any): WindowQuota | null {
  if (!Number.isFinite(raw?.remainingPercent) || raw.remainingPercent < 0 || raw.remainingPercent > 100) return null;
  return {
    usedPercent: 100 - raw.remainingPercent,
    windowDurationMins: Number.isSafeInteger(raw.windowMinutes) && raw.windowMinutes > 0 ? raw.windowMinutes : null,
    resetsAt: Number.isFinite(raw.resetAt) && raw.resetAt > 0 ? raw.resetAt * 1000 : null,
  };
}

function cachedQuota(row: Entry, result: any): Quota | undefined {
  const q = result?.quota;
  if (result?.accountId !== row.id || result.platform !== "codex" || q?.status !== "available" ||
      !Number.isSafeInteger(q.updatedAt) || q.updatedAt <= 0) return;
  const primary = windowQuota(q.data?.hourly), secondary = windowQuota(q.data?.weekly);
  if (!primary && !secondary) return;
  return { limitId: "codex", observedAt: q.updatedAt * 1000, primary, secondary,
    reached: [primary, secondary].some(w => w?.usedPercent === 100) };
}

export class CockpitTools {
  constructor(
    private readonly invoke: Command = command,
    private readonly projection: () => Promise<CockpitIdentity> = cockpitIdentity,
    private readonly plugin: () => SessionBridge = localPlugin,
  ) {}

  static async installed() { return !!(await cliLocation()); }

  async read(includeQuota = false): Promise<CockpitDirectory> {
    let online = true;
    let data: unknown;
    try {
      data = await this.invoke(["account", "list", "codex"], 6000);
    } catch {
      // The bundled CLI can still list local account metadata offline.
      online = false;
      data = await this.invoke(["list", "codex"], 4000);
    }
    const parsed = directorySchema.safeParse(data);
    if (!parsed.success || new Set(parsed.data.map(row => row.id)).size !== parsed.data.length)
      throw Error("Cockpit Tools 账户目录无效，已保留上次同步结果");
    const bridge = this.plugin();
    const rows: Entry[] = parsed.data.map(row => {
      const info = bridge.resolve(row.id, row.email, false);
      return info ? { ...row, workspace: info.workspace, generation: info.generation } : row;
    });
    const quotas = new Map<string, Quota>();
    if (online && includeQuota) {
      // Cached quota reads do not request a refresh or trigger automatic switching.
      const pending = [...rows];
      const deadline = Date.now() + 8000;
      const readNext = async () => {
        while (pending.length && Date.now() < deadline) {
          const row = pending.shift()!;
          const result = await this.invoke(["account", "quota", "codex", row.id], 2500).catch(() => undefined);
          const q = cachedQuota(row, result);
          if (q) quotas.set(row.id, q);
        }
      };
      await Promise.all(Array.from({ length: Math.min(3, rows.length) }, readNext));
    }
    const projected = await this.projection().catch(() => undefined);
    const status = statusSchema.safeParse(online
      ? await this.invoke(["account", "codex-status"], 4000)
      : { boundAccountId: projected?.owner });
    if (!status.success) throw Error("无法核实 Cockpit 当前 Codex 账户");
    const bound = rows.find(row => row.id === status.data.boundAccountId);
    const current = bound && projected && projected.owner === bound.id &&
      projected.email.toLowerCase() === bound.email.toLowerCase() ? projected : undefined;
    return { rows, current, quotas };
  }

  // Only Cockpit may rotate a refresh token. Always re-resolve the account
  // from its authority on a hand-off, including retries from a running worker.
  async session(link: NonNullable<Account["cockpitCodex"]>) {
    if (!link.managed || link.missing) throw Error("Cockpit 账户不可用，请重新同步");
    const bridge = this.plugin();
    const read = () => {
      const result = bridge.resolve(link.owner, link.email, true);
      if (!result?.workspace || (link.workspace && link.workspace !== result.workspace))
        throw Error("Cockpit 工作区不匹配，请重新同步");
      if (!Number.isSafeInteger(result.generation) || result.generation < (link.generation ?? 0))
        throw Error("Cockpit 凭据版本已回退，请重新同步");
      return result;
    };
    let latest = read();
    if (latest.expired && bridge.canRefresh()) {
      // The official desktop owns the inter-process locks and persists the
      // entire rotated chain before completing this operation.
      await this.invoke(["account", "quota", "codex", link.owner, "--refresh"], 45000);
      const refreshed = read();
      if (refreshed.generation < latest.generation || refreshed.workspace !== latest.workspace)
        throw Error("Cockpit 刷新结果与原账户不一致");
      latest = refreshed;
    }
    if (latest.expired || !latest.access) throw Error("Please sign in: 请在 Cockpit Tools 中刷新该账户");
    link.workspace = latest.workspace;
    link.generation = latest.generation;
    return { tokens: { access_token: latest.access, id_token: "", account_id: latest.workspace } };
  }
}

export function updateCockpitPriority(accounts: Account[]) {
  const first = accounts.find(a => a.enabled && (!a.provider || a.provider === "codex") && !a.cockpitCodex?.missing);
  let changed = false;
  for (const a of accounts) if (a.cockpitCodex?.managed && a.cockpitCodex.current !== (a === first)) {
    a.cockpitCodex.current = a === first;
    changed = true;
  }
  return changed;
}

export function reconcileCockpit(accounts: Account[], directory: CockpitDirectory) {
  const existing = new Map(accounts.filter(a => a.cockpitCodex).map(a => [a.cockpitCodex!.owner, a]));
  const seen = new Set<string>();
  const { rows, quotas } = directory;
  const added: Account[] = [];
  let changed = false;
  for (const row of rows) {
    seen.add(row.id);
    let account = existing.get(row.id);
    const label = "Cockpit · " + (row.name || row.email || "Codex") + " · " + row.id.slice(-6);
    if (!account) {
      account = { id: randomUUID(), identity: "cockpit:" + row.id, userIdentity: row.id,
        label, email: row.email, plan: row.plan || "unknown", enabled: true,
        status: "unknown", quotas: {}, blockedUntil: null, failureCount: 0 };
      added.push(account);
      changed = true;
    }
    const before = JSON.stringify(account);
    const old = account.cockpitCodex;
    if (old && (old.email.toLowerCase() !== row.email.toLowerCase() ||
        (old.workspace && row.workspace && old.workspace !== row.workspace) ||
        (old.generation ?? 0) > (row.generation ?? old.generation ?? 0))) {
      // A recycled ID or stale authority must never take over an existing job.
      seen.delete(row.id);
      continue;
    }
    if (old?.missing || (old && old.generation !== row.generation && account.status === "reauth")) {
      account.status = "unknown";
      account.lastError = undefined;
      account.blockedUntil = null;
      account.failureCount = 0;
    }
    account.cockpitCodex = { owner: row.id, email: row.email, managed: true, current: old?.current ?? false,
      generation: row.generation ?? old?.generation, workspace: row.workspace ?? old?.workspace };
    account.email = row.email;
    if (row.plan && account.plan === "unknown") account.plan = row.plan;
    const quota = quotas.get(row.id);
    if (quota && quota.observedAt > (account.quotas.codex?.observedAt ?? 0))
      account.quotas = { ...account.quotas, codex: quota };
    if (JSON.stringify(account) !== before) changed = true;
  }
  if (!existing.size) {
    const native = added.findIndex(a => a.cockpitCodex?.owner === directory.current?.owner);
    if (native > 0) added.unshift(...added.splice(native, 1));
    accounts.unshift(...added);
  } else accounts.push(...added);
  for (const [owner, account] of existing) {
    const meta = account.cockpitCodex!;
    if (!meta.managed || seen.has(owner) || meta.missing) continue;
    meta.current = false;
    meta.missing = true;
    account.status = "unknown";
    account.quotas = {};
    account.modelAccess = undefined;
    changed = true;
  }
  changed = updateCockpitPriority(accounts) || changed;
  return { changed, count: rows.length, current: accounts.some(a => a.cockpitCodex?.current) ? 1 : 0 };
}
