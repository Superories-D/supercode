import { workerAuthFor } from "./provider-routing";
import { CockpitTools, reconcileCockpit, updateCockpitPriority, type CockpitDirectory } from "./cockpit-tools";
import { cockpitCodexHome, cockpitIdentity, cockpitSession, loginCodexWorker, verifyCockpitAccount } from "./cockpit-codex";
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Account, Quota, ModelAccess } from "../shared/types";
import { modelAccess } from "../shared/model-access";
import { Store, atomicWrite } from "./store";
import { Rpc } from "./rpc";
import { errorKind, hasQuotaEvidence, isExhausted, parseQuotas, reconcileModelQuotaFailures } from "./quota";
import { redact } from "./redact";
import { ProcessSafetyError } from "./process-safety-error";
import {GeminiAccounts} from "./gemini-accounts";
import {providerOf, type GeminiCredentials, type Provider} from "../shared/providers";
export interface Cipher {
  encrypt(value: string): Buffer;
  decrypt(value: Buffer): string;
}
export interface AuthCache {
  provider?: Provider;
  gemini?: GeminiCredentials;
  auth_mode?: string;
  tokens: {
    id_token: string;
    access_token: string;
    refresh_token?: string;
    account_id?: string;
  };
  last_refresh?: string;
}
function claims(token: string): any {
  try {
    const value = JSON.parse(
      Buffer.from(token.split(".")[1], "base64url").toString(),
    );
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : {};
  } catch {
    return {};
  }
}
export function parseAuth(text: string): {
  auth: AuthCache;
  identity: string;
  userIdentity?: string;
  email: string;
  plan: string;
} {
  let auth: any;
  try {
    auth = JSON.parse(text);
  } catch {
    throw new Error("认证文件不是有效 JSON");
  }
  if (!auth || typeof auth !== "object" || Array.isArray(auth))
    throw new Error("认证文件必须为对象");
  if (
    auth.OPENAI_API_KEY ||
    auth.api_key ||
    (auth.auth_mode &&
      !["chatgpt", "chatgptAuthTokens"].includes(auth.auth_mode)) ||
    typeof auth.tokens?.access_token !== "string" ||
    !auth.tokens.access_token ||
    typeof auth.tokens?.id_token !== "string" ||
    (auth.tokens?.refresh_token !== undefined &&
      typeof auth.tokens.refresh_token !== "string")
  )
    throw new Error(
      "仅支持官方 ChatGPT auth.json；API Key 和未知凭据格式不参与订阅额度轮换",
    );
  const id = claims(auth.tokens.id_token);
  const access = claims(auth.tokens.access_token);
  const info =
    id["https://api.openai.com/auth"] ??
    access["https://api.openai.com/auth"] ??
    {};
  const identity = auth.tokens.account_id ?? info.chatgpt_account_id;
  if (typeof identity !== "string" || !identity)
    throw new Error("认证缓存缺少 ChatGPT account_id");
  auth.tokens.account_id = identity;
  auth.auth_mode = "chatgpt";
  return {
    auth,
    identity,
    userIdentity: [
      id.sub,
      access.sub,
      info.chatgpt_user_id,
      access["https://api.openai.com/auth"]?.chatgpt_user_id,
      id.email,
      access["https://api.openai.com/profile"]?.email,
    ].find((value) => typeof value === "string" && value.length > 0),
    email: String(
      id.email ??
        access["https://api.openai.com/profile"]?.email ??
        "ChatGPT account",
    ),
    plan: String(info.chatgpt_plan_type ?? "unknown"),
  };
}
export function accountMatches(
  account: Pick<Account, "identity" | "userIdentity"> | undefined,
  parsed: { identity?: string; userIdentity?: string },
) {
  return (
    !!account &&
    account.identity === parsed.identity &&
    account.userIdentity === parsed.userIdentity
  );
}
export function matchesAuth(
  account: Pick<Account, "identity" | "userIdentity"> | undefined,
  auth: AuthCache,
) {
  return accountMatches(account, parseAuth(JSON.stringify(auth)));
}
export class Accounts {
  readonly gemini: GeminiAccounts;
  quotaObserved?: (
    account: Account,
    previous: Record<string, Quota>,
    fresh: Record<string, Quota>,
  ) => void;
  private locks = new Map<string, Promise<unknown>>();
  private refreshing = new Map<string, Promise<AuthCache>>();
  private login?: {
    id: string;
    rpc: Rpc;
    loginId: string;
    timer: NodeJS.Timeout;
  };
  loginDisplay?: { accountId: string; url: string; code?: string };
  loginError?: string;
  loginResult?: { accountId: string; email: string; updated: boolean };
  busy = new Set<string>();
  constructor(
    private store: Store,
    private cipher: Cipher,
    private changed: () => void,
    _request?: typeof fetch,
    private readonly cockpit = new CockpitTools(),
  ) { this.gemini = new GeminiAccounts(store, changed); }
  private async applyCockpitDirectory(directory: CockpitDirectory) {
    const { changed, count, current } = reconcileCockpit(this.store.data.accounts, directory);
    if (changed) {
      await this.store.save();
      this.changed();
    }
    return { count, current };
  }
  syncCockpit(includeQuota = true) {
    return this.serial("$cockpit-codex", async () =>
      this.applyCockpitDirectory(await this.cockpit.read(includeQuota)));
  }
  switchCockpit(id: string) {
    return this.serial("$cockpit-codex", async () => {
      const directory = await this.cockpit.read(false);
      const pool = this.store.data.accounts;
      const target = pool.find(a => a.id === id);
      const link = target?.cockpitCodex;
      if (!target?.enabled || !link?.managed || link.missing)
        throw Error("请先同步并启用目标 Cockpit 账户");
      // Workers are pinned to their own session. Reread the authoritative
      // generations before moving priority without touching their profiles.
      reconcileCockpit(pool, directory);
      if (target.cockpitCodex?.missing) {
        await this.store.save();
        this.changed();
        throw Error("目标账户不可用，请重新同步");
      }
      pool.unshift(...pool.splice(pool.indexOf(target), 1));
      updateCockpitPriority(pool);
      this.store.data.cursor = 0;
      await this.store.save();
      this.changed();
    });
  }
  private profileLock(id: string) {
    return this.store.data.accounts.find(a => a.id === id)?.cockpitCodex ? "$cockpit-codex" : id;
  }
  async connectCockpit() {
    const result = await this.serial("$cockpit-codex", async () => {
      const marker = await cockpitIdentity();
      const existing = this.store.data.accounts.find(a => a.cockpitCodex?.owner === marker.owner);
      if (existing?.cockpitCodex?.managed) {
        if (existing.cockpitCodex.missing) throw Error("请先同步 Cockpit 账户");
        existing.enabled = true;
        updateCockpitPriority(this.store.data.accounts);
        await this.store.save();
        this.changed();
        return existing;
      }
      const id = existing?.id ?? randomUUID();
      const home = this.store.profileHome(id);
      await fs.mkdir(home, {recursive:true});
      const rpc = await Rpc.open(this.store.data.settings.cliPath, home, 30000, {}, cockpitCodexHome());
      let read;
      try {
        read = await rpc.call("account/read", {refreshToken:false});
        verifyCockpitAccount(marker, await cockpitIdentity(), read, existing?.cockpitCodex?.workspace);
      } finally { await rpc.close(); }
      const account: Account = existing ?? {id, identity:"cockpit:" + marker.owner, userIdentity:marker.owner,
        label:"Cockpit · " + marker.email, email:marker.email, plan:read.account.planType, enabled:true,
        status:"unknown", quotas:{}, failureCount:0, blockedUntil:null};
      account.cockpitCodex = {...marker, workspace:read.workspaceRouting?.chatgptAccountId};
      for (const prior of this.store.data.accounts) if (prior.cockpitCodex && prior.id !== id) {
        if (prior.cockpitCodex.managed) prior.cockpitCodex.current = false;
        else prior.enabled = false;
      }
      account.enabled = true;
      if (!existing) this.store.data.accounts.push(account);
      await this.store.save();
      this.changed();
      return account;
    });
    await this.inspect(result.id,true);
    return result;
  }
  private available(id: string) {
    if (this.busy.has(id)) throw new Error("该账户由客户端独占，暂停后再操作");
    if (!this.store.data.accounts.some((a) => a.id === id))
      throw new Error("账户不存在");
  }
  async migrateIdentities() {
    let changed = false;
    for (const account of this.store.data.accounts) {
      if (providerOf(account) === "gemini") continue;
      if (account.userIdentity) continue;
      try {
        const parsed = parseAuth(
          this.cipher.decrypt(await fs.readFile(this.vault(account.id))),
        );
        if (parsed.identity === account.identity && parsed.userIdentity) {
          account.userIdentity = parsed.userIdentity;
          changed = true;
        }
      } catch {
        /* An unreadable vault remains available for explicit reauthentication. */
      }
    }
    if (changed) await this.store.save();
  }
  private assertExternalRefreshIdle() {
    if (
      this.store.data.jobs.some(
        (j) =>
          j.existing &&
          j.existing.phase !== "managed" &&
          !["completed", "cancelled"].includes(j.state),
      )
    )
      throw new Error(
        "原 Codex 实例仍负责登录刷新；请先交接或取消接入，再手动刷新账户",
      );
  }
  async drain() {
    await this.gemini.drain();
    for (;;) {
      const pending = [...this.locks.values()];
      await Promise.allSettled(pending);
      if ([...this.locks.values()].every((p) => pending.includes(p))) return;
    }
  }
  async acquireDesktop(id: string): Promise<AuthCache> {
    return this.serial(id, async () => {
      this.available(id);
      const home = this.store.profileHome(id);
      await this.stage(id, home);
      const auth = parseAuth(
        await fs.readFile(path.join(home, "auth.json"), "utf8"),
      ).auth;
      await this.put(id, auth);
      await fs.rm(path.join(home, "auth.json"), { force: true });
      this.busy.add(id);
      return auth;
    });
  }
  private vault(id: string) {
    return path.join(this.store.root, "vault", `${id}.vault`);
  }
  async auth(id: string): Promise<AuthCache> {
    if (this.isGemini(id)) return this.gemini.auth(id);
    return parseAuth(this.cipher.decrypt(await fs.readFile(this.vault(id))))
      .auth;
  }
  async put(id: string, auth: AuthCache) {
    await atomicWrite(
      this.vault(id),
      this.cipher.encrypt(JSON.stringify(auth)),
    );
  }
  private async stage(id: string, home: string) {
    await Rpc.assertHomeIdle(home);
    let auth = await this.auth(id);
    // A crash may happen after Codex rotates its refresh token and before the
    // encrypted vault is updated. Recover the owned, newer file before staging.
    try {
      const pending = parseAuth(
        await fs.readFile(path.join(home, "auth.json"), "utf8"),
      ).auth;
      if (
        !accountMatches(
          parseAuth(JSON.stringify(auth)),
          parseAuth(JSON.stringify(pending)),
        )
      )
        throw new Error("残留凭据与账户身份不匹配");
      if (
        !Number.isFinite(Date.parse(pending.last_refresh ?? "")) ||
        Date.parse(pending.last_refresh ?? "") >=
          Date.parse(auth.last_refresh ?? "1970-01-01")
      ) {
        auth = pending;
        await this.put(id, auth);
      }
    } catch (error: any) {
      if (error.code !== "ENOENT") throw error;
    }
    await atomicWrite(path.join(home, "auth.json"), JSON.stringify(auth));
  }
  async refreshTokens(id: string): Promise<AuthCache> {
    if (this.isGemini(id)) return this.gemini.refreshTokens(id);
    this.assertExternalRefreshIdle();
    if (this.busy.has(id)) throw new Error("客户端负责刷新该账户");
    const pending = this.refreshing.get(id);
    if (pending) return pending;
    const task = this.serial(this.profileLock(id), async () => {
      this.assertExternalRefreshIdle();
      this.available(id);
      const home = this.store.profileHome(id);
      const shared = this.store.data.accounts.find(a => a.id === id)?.cockpitCodex;
      if (shared) {
        if (shared.managed) {
          const auth = await this.cockpit.session(shared);
          await this.store.save();
          this.changed();
          return auth;
        }
        const probe = await Rpc.open(this.store.data.settings.cliPath, home, 30000, {}, cockpitCodexHome());
        try {
          verifyCockpitAccount(shared, await cockpitIdentity(), await probe.call("account/read", { refreshToken: false }), shared.workspace);
          return await cockpitSession(probe, shared, true);
        } finally { await probe.close(); }
      }
      await this.stage(id, home);
      let rpc: Rpc | undefined;
      try {
        rpc = await Rpc.open(this.store.data.settings.cliPath, home);
        const result = await rpc.call(
          "account/read",
          { refreshToken: true },
          8000,
        );
        if (result.account?.type !== "chatgpt")
          throw new Error("Please sign in");
        await rpc.close();
        rpc = undefined;
        const fresh = parseAuth(
          await fs.readFile(path.join(home, "auth.json"), "utf8"),
        ).auth;
        if (
          !matchesAuth(
            this.store.data.accounts.find((a) => a.id === id),
            fresh,
          )
        )
          throw new Error("刷新后账户身份不匹配");
        await this.put(id, fresh);
        this.store.data.accounts.find((a) => a.id === id)!.modelAccess =
          undefined;
        this.store.data.accounts.find((a) => a.id === id)!.modelDenials =
          undefined;
        await fs.rm(path.join(home, "auth.json"), { force: true });
        return fresh;
      } finally {
        if (rpc) {
          try {
            await rpc.close();
          } catch (error) {
            throw new ProcessSafetyError(
              "刷新凭据后未能确认受管进程停止",
              error,
            );
          }
        }
      }
    });
    this.refreshing.set(id, task);
    const release = () => {
      if (this.refreshing.get(id) === task) this.refreshing.delete(id);
    };
    void task.then(release, release);
    return task;
  }
  private serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.locks.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(fn);
    this.locks.set(id, next);
    const release = () => {
      if (this.locks.get(id) === next) this.locks.delete(id);
    };
    void next.then(release, release);
    return next;
  }
  import(text: string, label?: string): Promise<Account> {
    const parsed = parseAuth(text);
    return this.serial(
      `identity:${JSON.stringify([parsed.identity, parsed.userIdentity])}`,
      () => this.importOnce(parsed, label),
    );
  }
  private async importOnce(
    parsed: ReturnType<typeof parseAuth>,
    label?: string,
  ): Promise<Account> {
    await this.migrateIdentities();
    let account = this.store.data.accounts.find((a) =>
      accountMatches(a, parsed),
    );
    if (
      account &&
      (this.busy.has(account.id) ||
        this.store.data.jobs.some(
          (job) =>
            job.accountId === account!.id &&
            (job.recoveryRequired ||
              ["preparing", "running", "pausing", "rotating"].includes(
                job.state,
              )),
        ))
    )
      throw new Error("该账户正在执行任务；暂停后再更新凭据");
    if (!account) {
      account = {
        id: randomUUID(),
        identity: parsed.identity,
        userIdentity: parsed.userIdentity,
        email: parsed.email,
        plan: parsed.plan,
        label: label || parsed.email,
        enabled: true,
        status: "unknown",
        quotas: {},
        blockedUntil: null,
        failureCount: 0,
        modelAccess: undefined,
        modelDenials: undefined,
      };
      await this.put(account.id, parsed.auth);
      this.store.data.accounts.push(account);
    } else {
      await this.serial(account.id, async () => {
        this.available(account!.id);
        if (
          this.store.data.jobs.some(
            (job) =>
              job.accountId === account!.id &&
              (job.recoveryRequired ||
                ["preparing", "running", "pausing", "rotating"].includes(
                  job.state,
                )),
          )
        )
          throw new Error("请先暂停使用此账户的任务，再更新凭据");
        const home = this.store.profileHome(account!.id);
        await Rpc.assertHomeIdle(home);
        await this.put(account!.id, parsed.auth);
        // An explicit new login supersedes an old, abandoned refresh cache.
        await fs.rm(path.join(home, "auth.json"), { force: true });
      });
      Object.assign(account, {
        email: parsed.email,
        plan: parsed.plan,
        status: "unknown",
        quotas: {},
        blockedUntil: null,
        failureCount: 0,
        lastError: undefined,
        modelAccess: undefined,
        modelDenials: undefined,
      });
      if (label) account.label = label;
    }
    await this.store.save();
    this.changed();
    return account;
  }
  // One refresh-token authority per account. Runtime workers receive external access tokens.
  async inspect(
    id: string,
    forceRefresh = false,
    forWorker = false,
  ): Promise<{
    auth: AuthCache;
    quotas: Record<string, Quota>;
    models: any[];
    modelAccess?: ModelAccess;
  }> {
    if (this.isGemini(id)) {
      const previous = this.store.data.accounts.find(a => a.id === id)!.quotas;
      const result = await this.gemini.inspect(id, forceRefresh);
      this.quotaObserved?.(this.store.data.accounts.find(a => a.id === id)!, previous, result.quotas);
      return result;
    }
    this.assertExternalRefreshIdle();
    if (this.busy.has(id))
      throw new Error("客户端正在使用该账户，监控改由客户端凭据执行");
    return this.serial(this.profileLock(id), async () => {
      this.assertExternalRefreshIdle();
      this.available(id);
      const account = this.store.data.accounts.find((a) => a.id === id);
      if (!account) throw new Error("账户不存在");
      const link = account.cockpitCodex;
      if (link?.missing) throw Error("请重新同步 Cockpit 账户");
      const native = link && !link.managed;
      const home = this.store.profileHome(id);
      await fs.mkdir(home, { recursive: true, mode: 0o700 });
      if (!account.cockpitCodex) await this.stage(id, home);
      let rpc: Rpc | undefined;
      let processUncertain = false;
      try {
        const managed = link?.managed ? await this.cockpit.session(link) : undefined;
        rpc = await Rpc.open(this.store.data.settings.cliPath, home, 30000, {}, native ? cockpitCodexHome() : undefined);
        if (managed) await loginCodexWorker(rpc, workerAuthFor(account, managed));
        const read = await rpc.call("account/read", {
          refreshToken: account.cockpitCodex ? false : forceRefresh,
        });
        if (read.account?.type !== "chatgpt")
          throw new Error("Please sign in: ChatGPT account unavailable");
        if (native && account.cockpitCodex) {
          verifyCockpitAccount(account.cockpitCodex, await cockpitIdentity(), read, account.cockpitCodex.workspace);
          account.cockpitCodex.workspace ??= read.workspaceRouting?.chatgptAccountId;
        }
        account.email = read.account.email ?? account.email;
        if (read.account.planType && read.account.planType !== account.plan) {
          account.modelAccess = undefined;
          account.modelDenials = undefined;
        }
        account.plan = read.account.planType ?? account.plan;
        const raw = await rpc.call("account/rateLimits/read");
        const quotas = parseQuotas(raw);
        if (!Object.keys(quotas).length)
          throw new Error("服务器没有返回订阅额度，保持未知状态");
        const models: any[] = [];
        let cursor: string | null = null;
        const cursors = new Set<string>();
        let complete = false;
        if (forceRefresh)
          do {
            const page: any = await rpc.call("model/list", {
              limit: 100,
              ...(cursor ? { cursor } : {}),
            });
            if (!Array.isArray(page.data))
              throw Error("模型目录格式无效，请稍后重试");
            models.push(...page.data);
            cursor = page.nextCursor ?? null;
            complete = !cursor;
            if (cursor && cursors.has(cursor)) break;
            if (cursor) cursors.add(cursor);
          } while (cursor && models.length < 1000);
        const previous = account.quotas;
        const now = Date.now();
        reconcileModelQuotaFailures(account, "codex:", () => quotas.codex, now);
        account.quotas = quotas;
        account.status = Object.values(quotas).some(isExhausted)
          ? "limited"
          : Object.values(quotas).some(hasQuotaEvidence)
            ? "ready"
            : "unknown";
        account.failureCount = 0;
        account.lastError = undefined;
        if (
          (account.blockedUntil ?? 0) <= Date.now() ||
          account.status === "ready"
        )
          account.blockedUntil = null;
        const session = forWorker && link
          ? managed ?? await cockpitSession(rpc, link, false) : undefined;
        await rpc.close();
        rpc = undefined;
        const auth = account.cockpitCodex ? session ?? {tokens:{access_token:"", id_token:""}} : parseAuth(
          await fs.readFile(path.join(home, "auth.json"), "utf8"),
        ).auth;
        if (!account.cockpitCodex && !matchesAuth(account, auth))
          throw new Error("凭据身份不匹配，拒绝写回");
        if (forceRefresh)
          account.modelAccess = modelAccess(models, Date.now(), complete);
        this.quotaObserved?.(account, previous, quotas);
        return { auth, quotas, models, modelAccess: account.modelAccess };
      } catch (error) {
        processUncertain = error instanceof ProcessSafetyError;
        const kind = errorKind(error);
        account.status = kind === "auth" ? "reauth" : "offline";
        account.failureCount++;
        account.lastError = redact(
          error instanceof Error ? error.message : error,
        );
        account.blockedUntil =
          Date.now() +
          Math.min(300_000, 15_000 * 2 ** Math.min(account.failureCount, 4));
        throw error;
      } finally {
        if (rpc) await rpc.close();
        if (!processUncertain && !account.cockpitCodex) {
          // Never remove a rotated refresh token until its encrypted write succeeds.
          const latest = parseAuth(
            await fs.readFile(path.join(home, "auth.json"), "utf8"),
          ).auth;
          if (!matchesAuth(account, latest))
            throw new Error("凭据身份变化，保留原始文件等待检查");
          await this.put(id, latest);
          await fs.rm(path.join(home, "auth.json"), { force: true });
        }
        await this.store.save();
        this.changed();
      }
    });
  }
  beginLogin(label: string, device: boolean) {
    return this.serial("$login", () => this.beginLoginOnce(label, device));
  }
  private async beginLoginOnce(label: string, device: boolean) {
    await this.cancelLoginOnce();
    this.loginError = undefined;
    this.loginResult = undefined;
    const id = randomUUID();
    const home = this.store.profileHome(id);
    await fs.mkdir(home, { recursive: true, mode: 0o700 });
    const rpc = await Rpc.open(this.store.data.settings.cliPath, home);
    let early: any;
    const finish = (event: any) =>
      void this.serial("$login", () =>
        this.finishLogin(event, label, rpc),
      ).catch((error) => {
        this.loginDisplay = undefined;
        this.loginError = redact(error);
        this.changed();
      });
    rpc.on("account/login/completed", (event: any) => {
      if (this.login?.rpc !== rpc) {
        early = event;
        return;
      }
      finish(event);
    });
    try {
      const result = await rpc.call("account/login/start", {
        type: device ? "chatgptDeviceCode" : "chatgpt",
      });
      this.login = {
        id,
        rpc,
        loginId: result.loginId,
        timer: setTimeout(
          () =>
            void this.serial("$login", () => this.cancelLoginOnce(rpc)).catch(
              () => {},
            ),
          15 * 60_000,
        ),
      };
      this.loginDisplay = {
        accountId: id,
        url: result.authUrl ?? result.verificationUrl,
        code: result.userCode,
      };
      const display = this.loginDisplay;
      this.changed();
      if (early) finish(early);
      return display;
    } catch (error) {
      await rpc.close();
      throw error;
    }
  }
  private async finishLogin(event: any, label: string, rpc: Rpc) {
    const login = this.login;
    if (
      !login ||
      login.rpc !== rpc ||
      (event.loginId && event.loginId !== login.loginId)
    )
      return;
    let imported = false;
    clearTimeout(login.timer);
    this.login = undefined;
    this.loginDisplay = undefined;
    try {
      if (!event.success) throw new Error(event.error ?? "登录未完成");
      await login.rpc.close();
      const text = await fs.readFile(
        path.join(this.store.profileHome(login.id), "auth.json"),
        "utf8",
      );
      await this.migrateIdentities();
      const parsed = parseAuth(text);
      const updated = this.store.data.accounts.some((a) =>
        accountMatches(a, parsed),
      );
      const account = await this.import(text, label);
      imported = true;
      this.loginResult = {
        accountId: account.id,
        email: account.email,
        updated,
      };
      this.changed();
      await this.inspect(account.id).catch(() => {});
    } finally {
      await login.rpc.close();
      if (imported || !event.success)
        await fs.rm(this.store.profileHome(login.id), {
          recursive: true,
          force: true,
        });
      this.changed();
    }
  }
  cancelLogin() {
    return this.serial("$login", () => this.cancelLoginOnce());
  }
  private async cancelLoginOnce(expected?: Rpc) {
    const login = this.login;
    if (expected && login?.rpc !== expected) return;
    this.login = undefined;
    this.loginDisplay = undefined;
    if (login) {
      clearTimeout(login.timer);
      await login.rpc
        .call("account/login/cancel", { loginId: login.loginId })
        .catch(() => {});
      await login.rpc.close();
      await fs.rm(this.store.profileHome(login.id), {
        recursive: true,
        force: true,
      });
    }
    this.changed();
  }
  async remove(id: string) {
    if (this.busy.has(id)) throw new Error("该账户正在使用");
    if (this.isGemini(id)) return this.gemini.remove(id);
    await this.serial(this.profileLock(id), async () => {
      this.available(id);
      const link = this.store.data.accounts.find(a => a.id === id)?.cockpitCodex;
      if (link?.managed && !link.missing) throw Error("请在 Cockpit Tools 中移除该账户，或关闭参与接力");
      await Rpc.assertHomeIdle(this.store.profileHome(id));
      await fs.rm(this.vault(id), { force: true });
      await fs.rm(this.store.profileHome(id), { recursive: true, force: true });
      this.store.data.accounts = this.store.data.accounts.filter(
        (a) => a.id !== id,
      );
      await this.store.save();
      this.changed();
    });
  }
  private isGemini(id: string) {
    return this.store.data.accounts.some(account => account.id === id && providerOf(account) === "gemini");
  }
}
