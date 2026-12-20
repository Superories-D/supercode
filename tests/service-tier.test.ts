import { afterEach, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Scheduler } from "../src/core/scheduler";
import { Store } from "../src/core/store";
import { serviceTierFor } from "../src/core/provider-routing";
import { accountSchema, chatServiceTierSchema } from "../src/main/validation";
import type { Account, Job } from "../src/shared/types";

const account = (provider: "codex" | "gemini", fastMode?: boolean): Account => ({
  id: randomUUID(),
  provider,
  ...(fastMode === undefined ? {} : { fastMode }),
  identity: "identity",
  label: "Account",
  email: "account@example.test",
  plan: "plus",
  enabled: true,
  status: "ready",
  quotas: {},
  blockedUntil: null,
  failureCount: 0,
});

const job = (root: string, provider: "codex" | "gemini" = "codex"): Job => ({
  id: randomUUID(),
  provider,
  title: "Service tier fixture",
  prompt: "Test the persisted service tier",
  cwd: root,
  mode: "cli",
  model: "",
  effort: "",
  bucket: provider === "codex" ? "codex" : "gemini:model",
  state: "paused",
  rotations: 0,
  createdAt: Date.now(),
  updatedAt: Date.now(),
  approvalPolicy: "on-request",
  sandbox: "workspaceWrite",
});

it("resolves the selected Codex account preference only when a chat has no override", () => {
  expect(serviceTierFor(account("codex", true), {})).toBe("fast");
  expect(serviceTierFor(account("codex", true), { serviceTier: "default" })).toBe("default");
  expect(serviceTierFor(account("codex", false), {})).toBe("default");
  expect(serviceTierFor(account("gemini", true), { serviceTier: "fast" })).toBeUndefined();
});

it("validates account and conversation service-tier commands", () => {
  const id = randomUUID();
  expect(accountSchema.parse({ id, fastMode: true })).toMatchObject({ id, fastMode: true });
  expect(chatServiceTierSchema.parse({ id, serviceTier: "fast" })).toMatchObject({ id, serviceTier: "fast" });
  expect(chatServiceTierSchema.parse({ id, serviceTier: "auto" })).toMatchObject({ id, serviceTier: "auto" });
  expect(chatServiceTierSchema.safeParse({ id, serviceTier: "priority" }).success).toBe(false);
});

it("persists a chat override and removes it for automatic account selection", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-service-tier-"));
  const store = new Store(root);
  const noWorker = () => {
    throw Error("Service-tier changes must not start a worker");
  };
  const scheduler = new Scheduler(
    store,
    { busy: new Set(), cancelLogin: async () => {} } as any,
    { cli: noWorker, desktop: noWorker },
  );
  scheduler.runtimeReady = () => false;
  const codex = job(root);
  const gemini = job(root, "gemini");
  store.data.jobs.push(codex, gemini);
  try {
    await scheduler.serviceTier(codex.id, "fast");
    expect(codex.serviceTier).toBe("fast");
    expect((await scheduler.serviceTier(codex.id, "default")).serviceTier).toBe("default");

    const reloaded = new Store(root);
    await reloaded.load();
    expect(reloaded.data.jobs.find(item => item.id === codex.id)?.serviceTier).toBe("default");

    await scheduler.serviceTier(codex.id, "auto");
    expect(codex.serviceTier).toBeUndefined();
    await expect(scheduler.serviceTier(gemini.id, "fast")).rejects.toThrow("Codex");
  } finally {
    await scheduler.shutdown();
    await fs.rm(root, { recursive: true, force: true });
  }
});
