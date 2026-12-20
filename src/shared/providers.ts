import { z } from "zod";
import type { Account, Job } from "./types";

export const providerSchema = z.enum(["codex", "gemini"]);
export type Provider = z.infer<typeof providerSchema>;
export const providerOf = (value: {provider?: Provider}) => value.provider || "codex";
export function routedProviderAccounts(accounts: readonly Account[], provider: Provider, mode: Job["mode"] = "cli") {
  const enabled = accounts.filter(account => providerOf(account) === provider && account.enabled);
  if (mode === "desktop") return enabled.filter(account => !account.cockpitCodex);
  // The legacy single-login connection remains exclusive, including when
  // offline. The managed directory is a pool ordered entirely inside Relay.
  const shared = enabled.find(a => (a.cockpitCodex && !a.cockpitCodex.managed) ||
    a.gemini?.authSource === "cockpit");
  if (shared) return [shared];
  const active = enabled.filter(a => !a.cockpitCodex?.missing);
  // Don't run a second refresh chain for an already-linked subscription.
  const linked = new Set(active.filter(a => a.cockpitCodex?.workspace)
    .map(a => JSON.stringify([a.email.toLowerCase(), a.cockpitCodex!.workspace])));
  return active.filter(a => a.cockpitCodex || !linked.has(JSON.stringify([a.email.toLowerCase(), a.identity])));
}
export const providerLabel = (provider: Provider) => provider === "gemini" ? "Antigravity CLI (Gemini)" : "Codex";
export type GeminiRuntime = "gemini-cli" | "antigravity";
// Cockpit owns the native sign-in and token rotation. Relay only asks the
// official agy process to use that already-established local credential.
export type GeminiAuthSource = "cockpit";
export function providerBucket(provider: Provider, model = "", bucket = "codex") {
  return provider === "gemini" ? (model ? `gemini:${model}` : "gemini") : bucket.startsWith("gemini") ? "codex" : bucket;
}
export function modelQuotaKey(provider: Provider, model = "", bucket = "codex") {
  const trimmed = model.trim();
  if (provider === "gemini") return trimmed ? `gemini:${trimmed}` : "gemini";
  return trimmed ? `codex:${trimmed}` : bucket.startsWith("gemini") ? "codex" : bucket;
}
export interface GeminiCredentials {
  runtime?: GeminiRuntime;
  authSource?: GeminiAuthSource;
  access_token: string;
  refresh_token?: string;
  expiry_date?: number;
  id_token?: string;
  token_type?: string;
  scope?: string;
  projectId?: string;
  email?: string;
  userTier?: string;
}
// One quota window from the SAME account snapshot. Fractions are remaining/1,
// not usage. `unknown` means the server omitted the window duration and the
// account has no explicit limitMode; it is never guessed to be five-hour.
export interface ModelQuotaWindow {
  kind: "fiveHour" | "weekly" | "other" | "unknown";
  minutes?: number;
  bucketId?: string;
  remainingFraction?: number;
  resetsAt: number | null;
}
// Anonymous quota evidence for one model. `bestSupportingAccount` means every
// quota value below comes from the single account Relay ranked best for this
// model; percentages are never summed across accounts. Codex windows belong to
// the account and are shared by all Codex models (`sharedAcrossModels`).
// Antigravity quota summaries also expose shared pool windows (`poolId`).
// Legacy Gemini/Antigravity quota without summary is reported per model.
// Absent values are unknown.
export interface ModelQuotaSummary {
  scope: "bestSupportingAccount";
  source: "codexAccountWindows" | "geminiModel" | "antigravityQuotaSummary";
  sharedAcrossModels?: boolean;
  poolId?: string;
  status: "available" | "limited" | "unknown";
  supportingAccounts: number;
  quotaUsableAccounts: number;
  observedAt: number | null;
  // True when inspection failed and this summary comes from a private last-known snapshot.
  stale?: true;
  remainingFraction?: number;
  resetsAt?: number | null;
  windows?: ModelQuotaWindow[];
  missingWindows?: ModelQuotaWindow["kind"][];
  unlimited?: true;
}
export interface ProviderModel {
  id: string;
  model: string;
  displayName: string;
  description: string;
  provider?: Provider;
  isDefault?: boolean;
  hidden?: boolean;
  defaultReasoningEffort: string;
  supportedReasoningEfforts: {reasoningEffort: string; description: string}[];
  availability?: "available" | "limited" | "unknown";
  remainingFraction?: number;
  resetsAt?: number | null;
  quota?: ModelQuotaSummary;
}
