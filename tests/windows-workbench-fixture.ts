import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import { Store } from "../src/core/store";
import { Scheduler } from "../src/core/scheduler";
import type { Worker, WorkerContext, Outcome } from "../src/core/worker";
import type { Account, NewJob } from "../src/shared/types";
import { windowsWorkItemContentSchema, windowsProjectContentSchema, type WindowsPlanAdmission } from "../src/shared/windows-workbench";

export class WorkbenchWorker extends EventEmitter implements Worker {
  started = false;
  settle!: (outcome: Outcome) => void;
  done = new Promise<Outcome>(resolve => { this.settle = resolve; });
  constructor(readonly context: WorkerContext) { super(); }
  async start() { await this.context.checkpoint(randomUUID(), randomUUID()); this.started = true; }
  async stop() { this.settle({ kind: "interrupted" }); }
  async close() {}
  async quota() { return {}; }
  respond() {}
}
export async function workbenchScheduler(root: string) {
  const store = new Store(root); await store.load(); store.data.settings.resetWarmupEnabled = false;
  store.data.accounts = ["first", "second", "third"].map(id => ({ id, identity: id, label: id, email: `${id}@invalid.test`, plan: "plus", enabled: true, status: "ready", blockedUntil: null, failureCount: 0,
    quotas: { codex: { limitId: "codex", primary: { usedPercent: 0, windowDurationMins: 300, resetsAt: Date.now() + 3600000 }, secondary: null, observedAt: Date.now(), reached: false } } } satisfies Account));
  const workers: WorkbenchWorker[] = [];
  const accounts = { busy: new Set(), cancelLogin: async () => {}, inspect: vi.fn(async (id: string) => {
    const account = store.data.accounts.find(account => account.id === id)!; account.quotas.codex.observedAt = Date.now();
    return { auth: { tokens: { access_token: "synthetic-no-network" } }, quotas: account.quotas, models: [] };
  }) };
  const factory = (context: WorkerContext) => { const worker = new WorkbenchWorker(context); workers.push(worker); return worker; };
  const scheduler = new Scheduler(store, accounts as any, { cli: factory, desktop: factory });
  scheduler.runtimeReady = () => false;
  return { store, scheduler, workers, tick: () => (scheduler as any).tick() as Promise<void>, async close() {
    for (const worker of workers) worker.settle({ kind: "interrupted" }); await scheduler.shutdown();
  } };
}
export const projectContent = (cwd: string) => windowsProjectContentSchema.parse({ name: "Windows application", cwd, description: "A real project goal", instructions: "Keep user decisions explicit" });
export const itemContent = (projectId: string, steps = 1) => windowsWorkItemContentSchema.parse({
  projectId, title: "Ship a reviewed result", brief: "Build the requested result, then verify it", scope: ["Requested workspace only"], exclusions: ["No automatic publication"],
  criteria: [{ id: randomUUID(), kind: "manual", text: "User can complete the intended workflow", required: true }],
  steps: Array.from({ length: steps }, (_, index) => ({ id: randomUUID(), title: `Stage ${index + 1}`, prompt: `Implement stage ${index + 1}`, dependsOn: [], criteria: [], gate: "automatic", access: "workspaceWrite" })),
});
export const planInput = (cwd: string): NewJob => ({ title: "Implementation", prompt: "Implement and explain the result", cwd, mode: "cli", model: "", effort: "medium", bucket: "codex", sandbox: "workspaceWrite", approvalPolicy: "on-request", interactive: true });
export const planBinding = (count: number): WindowsPlanAdmission => ({ workItemId: randomUUID(), runId: randomUUID(), stepIds: Array.from({ length: count }, () => randomUUID()), gates: Array.from({ length: count }, () => "automatic"), limit: 3, priority: "normal" });
export const waitFor = async (condition: () => boolean) => { await vi.waitFor(() => { if (!condition()) throw Error("Condition not reached"); }, { timeout: 5000, interval: 5 }); };
