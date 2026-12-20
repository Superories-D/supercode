import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { WindowsWorkviews } from "../src/main/windows-workviews";
import { clearCapturedWorkviewRequest, createWindowsWorkviewQueue } from "../src/renderer/windows-workview-queue";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))); });

it("serializes concurrent surface preferences and successful visits using current durable revisions", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-navigation-queue-")); roots.push(root);
  const store = new WindowsWorkviews(root, { platform: "win32" }), queue = createWindowsWorkviewQueue();
  const requests: { command: string; payload: Record<string, unknown> }[] = [];
  await Promise.all(Array.from({ length: 12 }, (_, index) => queue.run(async () => {
    const latest = await store.read();
    const command = index % 2 ? "windows.workviews.navigator.visit" : "windows.workviews.navigator.preferences";
    const payload = { requestId: randomUUID(), expectedRevision: latest.revision, ...(index % 2
      ? { target: { kind: "screen", screen: index % 4 === 1 ? "portfolio" : "work" }, label: `Opened ${index}`, detail: "Acknowledged destination" }
      : { query: `Query ${index}`, group: "all" }) };
    requests.push({ command, payload }); return store.handle(command, payload);
  })));
  await queue.idle();
  const current = await store.read(); expect(current.revision).toBe(12); expect(current.history).toHaveLength(6); expect(current.navigator.query).toBe("Query 10");
  expect(requests.map(value => value.payload.expectedRevision)).toEqual(Array.from({ length: 12 }, (_, index) => index));
  const original = requests[1]; expect((await store.handle(original.command, original.payload)).revision).toBe(12); expect((await store.read()).history).toHaveLength(6);
});

it("settles a failed operation without silently replaying it or blocking an explicit later operation", async () => {
  const queue = createWindowsWorkviewQueue(), called: string[] = [];
  const rejected = queue.run(async () => { called.push("original"); throw Error("Unconfirmed write"); });
  const observed = rejected.catch(error => error.message);
  const read = queue.run(async () => { called.push("explicit-read"); return "retained"; });
  expect(await observed).toBe("Unconfirmed write"); expect(await read).toBe("retained"); await queue.idle(); expect(called).toEqual(["original", "explicit-read"]);
});

function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
}

it("queues explicit reconfirmation before a later lost-reply write and preserves that write's original recovery envelope", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-navigation-reconfirm-")); roots.push(root);
  const store = new WindowsWorkviews(root, { platform: "win32" }), queue = createWindowsWorkviewQueue(), storage = memoryStorage(), key = "pending";
  const original = JSON.stringify({ requestId: randomUUID(), reason: "user chose to abandon after rereading" }); storage.setItem(key, original);
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  let reloadStarted!: () => void; const started = new Promise<void>(resolve => { reloadStarted = resolve; });
  const reconfirm = queue.run(async () => { await store.read(); reloadStarted(); await held; return clearCapturedWorkviewRequest(storage, key, original); });
  await started;
  const payload = { requestId: randomUUID(), expectedRevision: 0, query: "Preserve this pending request", group: "all" };
  const encoded = JSON.stringify({ command: "windows.workviews.navigator.preferences", payload });
  const write = queue.run(async () => { storage.setItem(key, encoded); await store.handle("windows.workviews.navigator.preferences", payload); throw Error("Reply lost after commit"); }).catch(error => error.message);
  expect(storage.getItem(key)).toBe(original); release();
  expect(await reconfirm).toBe("cleared"); expect(await write).toBe("Reply lost after commit");
  expect(storage.getItem(key)).toBe(encoded); expect((await store.read()).revision).toBe(1); expect(queue.wasAcknowledged(payload.requestId)).toBe(false);
  const receipt = await queue.run(() => store.handle("windows.workviews.navigator.preferences", payload)); queue.acknowledge(payload.requestId);
  expect(receipt.revision).toBe(1); expect(queue.wasAcknowledged(payload.requestId)).toBe(true); expect((await store.read()).navigator.query).toBe(payload.query);
});

it("never clears a newer pending request after capturing an earlier recovery target, and retains corrupt original bytes before abandonment", async () => {
  const queue = createWindowsWorkviewQueue(), storage = memoryStorage(), key = "pending";
  const old = '{"requestId":"old"}', newer = '{"requestId":"new","payload":"frozen"}'; storage.setItem(key, old);
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  const busy = queue.run(() => held);
  const nextWrite = queue.run(async () => { storage.setItem(key, newer); });
  const captured = storage.getItem(key);
  const delayedReconfirm = queue.run(async () => clearCapturedWorkviewRequest(storage, key, captured));
  release(); await busy; await nextWrite;
  expect(await delayedReconfirm).toBe("changed"); expect(storage.getItem(key)).toBe(newer);
  expect(clearCapturedWorkviewRequest(storage, key, null)).toBe("changed"); expect(storage.getItem(key)).toBe(newer);
  const corrupt = "not-json: retain exact original bytes"; storage.setItem(key, corrupt);
  expect(clearCapturedWorkviewRequest(storage, key, corrupt, "retained-original")).toBe("cleared");
  expect(storage.getItem("retained-original")).toBe(corrupt); expect(storage.getItem(key)).toBeNull();
});
