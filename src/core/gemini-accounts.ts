import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Account, Quota } from "../shared/types";
import type { GeminiCredentials, ProviderModel } from "../shared/providers";
import { modelAccess } from "../shared/model-access";
import type { Store } from "./store";
import { redact } from "./redact";
import { sharedSignInRequired } from "./gemini-api";
import { probeCockpitAntigravity } from "./cockpit-antigravity";

type GeminiAuth = { provider: "gemini"; gemini: GeminiCredentials; tokens: { access_token: ""; id_token: "" } };
type Inspection = { auth: GeminiAuth; quotas: Record<string, Quota>; models: ProviderModel[] };

export class GeminiAccounts {
  private pending = Promise.resolve();
  private draining = false;

  constructor(private store: Store, private changed: () => void) {}

  private account(id: string) {
    const value = this.store.data.accounts.find(a => a.id === id && a.provider === "gemini");
    if (!value) throw new Error("Gemini account not found");
    return value;
  }

  private cockpitHome(id: string) { return path.join(this.store.root, "cockpit-antigravity", id); }
  private sharedAccount() {
    return this.store.data.accounts.find(value => value.provider === "gemini" && value.gemini?.authSource === "cockpit");
  }
  private hasActiveWork(id: string) {
    return this.store.data.jobs.some(job => job.accountId === id &&
      (job.recoveryRequired || ["preparing", "running", "pausing", "rotating"].includes(job.state)));
  }

  // There is one native sign-in. Connecting, probing and removing its private
  // ACP profile must not race or leave two CLI processes using the same home.
  private serial<T>(work: () => Promise<T>): Promise<T> {
    if (this.draining) return Promise.reject(Error("Antigravity is shutting down"));
    const next = this.pending.then(work);
    this.pending = next.then(() => {}, () => {});
    return next;
  }

  private cockpitAuth(account: Account): GeminiAuth {
    if (account.gemini?.authSource !== "cockpit") throw sharedSignInRequired();
    // The common worker interface requires token fields. Native agy receives
    // only the source selection and looks up its own sign-in.
    return { provider: "gemini", gemini: { runtime: "antigravity", authSource: "cockpit", access_token: "" }, tokens: { access_token: "", id_token: "" } };
  }

  cockpitStatus() {
    const account = this.sharedAccount();
    return account ? { connected: true, accountId: account.id, ready: account.status === "ready", enabled: account.enabled, status: account.status, issue: account.lastError } : { connected: false };
  }

  async auth(id: string): Promise<GeminiAuth> {
    return this.serial(async () => this.cockpitAuth(this.account(id)));
  }

  async refreshTokens(id: string): Promise<GeminiAuth> {
    return (await this.inspect(id)).auth;
  }

  private async probe(id: string) {
    return probeCockpitAntigravity(this.store.data.settings.antigravityCliPath || "agy", this.cockpitHome(id));
  }

  private updateCatalog(account: Account, models: ProviderModel[]) {
    const observedAt = Date.now();
    account.gemini = { runtime: "antigravity", authSource: "cockpit", models, observedAt };
    account.modelAccess = modelAccess(models, observedAt, true);
    // ACP reports available models. The native client owns quota and identity.
    account.quotas = {};
    account.plan = "Antigravity CLI";
    account.email = "agy shared sign-in";
    account.status = "ready";
    account.failureCount = 0;
    account.blockedUntil = null;
    account.lastError = undefined;
  }

  async inspect(id: string, _forceRefresh = false): Promise<Inspection> {
    return this.serial(async () => {
      const account = this.account(id);
      const auth = this.cockpitAuth(account);
      let models: ProviderModel[];
      try {
        models = await this.probe(id);
      } catch (error) {
        const message = redact(error instanceof Error ? error.message : error, 1000);
        account.failureCount = (account.failureCount ?? 0) + 1;
        account.lastError = message;
        const reauth = (error as { kind?: unknown } | null)?.kind === "auth" || /auth(?:entication)?|sign-in|login|oauth/i.test(message);
        account.status = reauth ? "reauth" : "offline";
        account.blockedUntil = reauth ? null : Date.now() + Math.min(300_000, 15_000 * 2 ** Math.min(account.failureCount - 1, 4));
        await this.store.save();
        this.changed();
        throw error;
      }
      this.updateCatalog(account, models);
      await this.store.save();
      this.changed();
      return { auth, quotas: account.quotas, models };
    });
  }

  async connectCockpit(label?: string): Promise<Account> {
    return this.serial(async () => {
      let account = this.sharedAccount();
      if (account && this.hasActiveWork(account.id)) throw Error("请先暂停使用 Antigravity 共享登录的任务，再重新接入当前登录");
      const accountId = account?.id ?? randomUUID();
      const models = await this.probe(accountId);
      if (!account) {
        account = {
          id: accountId,
          identity: "cockpit:antigravity",
          email: "agy shared sign-in",
          label: label?.trim() || "Antigravity · agy",
          plan: "Antigravity CLI",
          enabled: true,
          status: "ready",
          quotas: {},
          blockedUntil: null,
          failureCount: 0,
          provider: "gemini",
        };
        this.store.data.accounts.push(account);
      }
      if (label?.trim()) account.label = label.trim();
      account.enabled = true;
      this.updateCatalog(account, models);
      await this.store.save();
      this.changed();
      return account;
    });
  }

  async reconnectCockpit() {
    const account = this.sharedAccount();
    if (!account?.enabled || this.hasActiveWork(account.id)) return;
    await this.inspect(account.id, true);
  }

  async remove(id: string) {
    return this.serial(async () => {
      const account = this.account(id);
      if (this.hasActiveWork(id)) throw Error("请先暂停使用该账户的任务");
      this.store.data.accounts.splice(this.store.data.accounts.indexOf(account), 1);
      if (account.gemini?.authSource === "cockpit") await fs.rm(this.cockpitHome(id), { recursive: true, force: true });
      else await fs.rm(path.join(this.store.root, "vault", `${id}.gemini.vault`), { force: true });
      await this.store.save();
      this.changed();
      return account;
    });
  }

  async drain() {
    this.draining = true;
    await this.pending;
  }
}
