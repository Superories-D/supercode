import type {Account, Job, Settings} from "../shared/types";
import {modelQuotaKey, providerOf, providerBucket} from "../shared/providers";
import type {Outcome, WorkerAuth} from "./worker";
import type {AuthCache} from "./accounts";
import {denyModel} from "../shared/model-access";
import {recordModelQuotaFailure, resetDeadline} from "./quota";

export function providerCli(account:Account,settings:Settings):string {
  if (providerOf(account)==="codex") return settings.cliPath;
  return settings.antigravityCliPath||"agy";
}

// Chat choices are durable overrides. Without one, keep Codex's ordinary
// behavior unless the selected account explicitly prefers the fast tier.
export function serviceTierFor(account: Pick<Account, "provider" | "fastMode">, job: Pick<Job, "serviceTier">): string | undefined {
  if (providerOf(account) !== "codex") return undefined;
  return job.serviceTier ?? (account.fastMode ? "fast" : "default");
}

export function workerAuthFor(account: Account, auth: AuthCache): WorkerAuth {
  if (providerOf(account) === "gemini") {
    if (!auth.gemini) throw Error("Gemini 凭据缺失，请重新登录 Google 账户");
    return {provider: "gemini", accessToken: auth.tokens.access_token, chatgptAccountId: account.identity,
      chatgptPlanType: account.plan, gemini: {...auth.gemini, access_token: auth.tokens.access_token, refresh_token: undefined}};
  }
  if (account.cockpitCodex) {
    const workspace = auth.tokens.account_id;
    if (!workspace || !auth.tokens.access_token ||
        (account.cockpitCodex.workspace && account.cockpitCodex.workspace !== workspace))
      throw Error("Cockpit 登录与当前工作区不匹配，请重新连接");
    return { cockpitCodex: account.cockpitCodex, accessToken: auth.tokens.access_token,
      chatgptAccountId: workspace, chatgptPlanType: account.plan };
  }
  return {accessToken: auth.tokens.access_token, chatgptAccountId: account.identity, chatgptPlanType: account.plan};
}
export function normalizeProviderJob<T extends Pick<Job,"provider"|"model"|"bucket"|"mode">>(job: T): T {
  if (providerOf(job) === "gemini" && job.mode !== "cli") throw Error("Gemini 账户仅支持 Gemini CLI 会话");
  if (providerOf(job) === "gemini" && !job.model.trim()) throw Error("请先刷新 Google 账户并选择具体的 Gemini 模型");
  return {...job, bucket: providerBucket(providerOf(job), job.model, job.bucket)};
}
// Execution quota failures are persisted only per (account, model) so other
// models on the same account stay independently schedulable and configured order
// is never mutated. Credentials and shared server windows are preserved.
export function recordProviderOutcome(account: Account, job: Job, outcome: Outcome, now = Date.now(), retryMs = 60_000) {
  if (outcome.kind === "modelUnavailable") denyModel(account, outcome.model || job.model, now);
  if (outcome.kind !== "quota") return;
  const provider = providerOf(account);
  const targetModel = outcome.model || job.model;
  const key = modelQuotaKey(provider, targetModel, job.bucket);
  const bucket = providerBucket(provider, targetModel, job.bucket);
  const baseline = account.quotas[bucket] ?? account.quotas[job.bucket];
  const until = resetDeadline(baseline, now, retryMs);
  recordModelQuotaFailure(account, key, until, now, baseline);
  if (provider !== "gemini") return;
  account.quotas[bucket] = {
    ...baseline,
    limitId: bucket,
    observedAt: now,
    reached: true,
    primary: baseline?.primary || null,
    secondary: baseline?.secondary || null,
  };
  const others = Object.entries(account.quotas).filter(([k]) => k.startsWith("gemini:")).map(([, q]) => q);
  const available = others.find(q => !q.reached && [q.primary, q.secondary].some(w => w && w.usedPercent < 100));
  if (available) { account.quotas.gemini = {...available, limitId: "gemini"}; account.status = "ready"; }
  else { account.quotas.gemini = {...account.quotas[bucket], limitId: "gemini"}; account.status = "limited"; }
}
