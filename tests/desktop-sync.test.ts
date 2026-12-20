import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { EventEmitter } from "node:events";
import { Store } from "../src/core/store";
import { Chats } from "../src/core/chat";
import { Rpc } from "../src/core/rpc";
import { DesktopSync } from "../src/core/desktop-sync";
import { nativeCatalog } from "../src/core/native-history";
import { publishNativeThread } from "../src/core/desktop-sync-migration";
import { sharedHistoryHome } from "../src/core/desktop-sync-storage";

let root: string, home: string, store: Store, sync: DesktopSync, scheduler: any;
async function database(directory: string) {
  await fs.mkdir(directory, { recursive: true });
  const db = new DatabaseSync(path.join(directory, "state_5.sqlite"));
  db.exec("CREATE TABLE threads(id TEXT PRIMARY KEY,rollout_path TEXT,source TEXT,cwd TEXT,title TEXT,name TEXT,history_mode TEXT,created_at_ms INTEGER,updated_at_ms INTEGER,archived INTEGER)");
  db.close();
  const history = new DatabaseSync(path.join(directory, "thread_history_1.sqlite"));
  history.exec("CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,item_id TEXT,rollout_ordinal INTEGER,created_at_ms INTEGER,item_json TEXT,PRIMARY KEY(thread_id,turn_id,item_id))");
  history.close();
}
async function thread(directory: string, id = randomUUID()) {
  const rollout = path.join(directory, `${id}.jsonl`);
  await fs.writeFile(rollout, "fixture\n");
  const db = new DatabaseSync(path.join(directory, "state_5.sqlite"));
  db.prepare("INSERT INTO threads VALUES(?,?,?,?,?,?,?,?,?,?)").run(id, rollout, "cli", root, "Original", null, "paginated", 1, 2, 0);
  db.close();
  message(directory, id, "one", "First answer");
  return id;
}
function message(directory: string, id: string, item: string, text: string) {
  const db = new DatabaseSync(path.join(directory, "thread_history_1.sqlite"));
  db.prepare("INSERT OR REPLACE INTO thread_items VALUES(?,?,?,?,?,?)").run(id, "turn", item, item === "one" ? 1 : 2, Date.now(), JSON.stringify({ id: item, type: "agentMessage", text }));
  db.close();
  const state = new DatabaseSync(path.join(directory, "state_5.sqlite"));
  state.prepare("UPDATE threads SET updated_at_ms=updated_at_ms+1 WHERE id=?").run(id);
  state.close();
}
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-desktop-sync-"));
  home = path.join(root, "codex");
  await database(home);
  store = new Store(path.join(root, "relay"));
  scheduler = Object.assign(new EventEmitter(), {
    chats: new Chats(store.root), changed: vi.fn(),
    synchronizeHistory: async (action: any) => action((job: any) => job.state !== "running"),
  });
  vi.spyOn(Rpc, "assertHomeIdle").mockResolvedValue();
  vi.spyOn(Rpc, "open").mockImplementation(async () => Object.assign(new EventEmitter(), {
    close: vi.fn(async () => {}), reject: vi.fn(),
    call: vi.fn(async (method, params) => {
      const db = new DatabaseSync(path.join(home, "state_5.sqlite"));
      try {
        if (method === "thread/name/set") db.prepare("UPDATE threads SET name=? WHERE id=?").run(params.name, params.threadId);
        else db.prepare("UPDATE threads SET archived=? WHERE id=?").run(method === "thread/archive" ? 1 : 0, params.threadId);
        return {};
      } finally { db.close(); }
    }),
  }) as any);
  sync = new DesktopSync(store, scheduler);
});
afterEach(async () => {
  await sync.shutdown();
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});
it("discovers chats, refreshes messages, writes titles and archives, and resumes without duplicates", async () => {
  const id = await thread(home);
  await sync.configure(true, home);
  expect(sync.status().issues).toEqual([]);
  const job = store.data.jobs[0];
  expect(job.threadId).toBe(id);
  expect(await sharedHistoryHome(store.jobHome(job.id))).toBe(await fs.realpath(home));
  expect((await scheduler.chats.read(job.id)).items.map((item: any) => item.text)).toEqual(["First answer"]);
  message(home, id, "two", "Desktop update");
  await sync.sync();
  expect((await scheduler.chats.read(job.id)).items.map((item: any) => item.text)).toEqual(["First answer", "Desktop update"]);
  job.title = "Relay title"; job.archived = true;
  await sync.sync();
  expect((await nativeCatalog(home))!.threads[0].entry).toMatchObject({ title: "Relay title", archived: true });
  const db = new DatabaseSync(path.join(home, "state_5.sqlite"));
  db.prepare("UPDATE threads SET name=?,archived=0 WHERE id=?").run("Desktop title", id);
  db.close();
  await sync.sync();
  expect(job).toMatchObject({ title: "Desktop title", archived: false });
  await sync.shutdown();
  const loaded = new Store(store.root); await loaded.load(); store.data = loaded.data;
  sync = new DesktopSync(store, scheduler);
  await sync.sync();
  expect(store.data.jobs).toHaveLength(1);
  expect(store.data.jobs[0].id).toBe(job.id);
});
it("retries a failed metadata write and defers updates while Relay owns the chat", async () => {
  await thread(home); await sync.configure(true, home);
  const job = store.data.jobs[0]; job.title = "Pending title";
  const rpc = (sync as any).rpc;
  rpc.call.mockRejectedValueOnce(Error("database busy"));
  await sync.sync(); expect(sync.status().issues).toHaveLength(1);
  expect(job.desktopSync!.title).toBe("Original");
  await sync.sync(); expect(sync.status().issues).toEqual([]);
  expect(job.desktopSync!.title).toBe("Pending title");
  job.state = "running"; message(home, job.threadId!, "two", "Later");
  await sync.sync(); expect((await scheduler.chats.read(job.id)).items).toHaveLength(1);
  job.state = "completed"; await sync.sync(); expect((await scheduler.chats.read(job.id)).items).toHaveLength(2);
});
it("publishes an independent native history idempotently and refuses divergent histories", async () => {
  const local = path.join(root, "local"); await database(local);
  const id = await thread(local);
  const source = (await nativeCatalog(local))!.threads[0];
  await publishNativeThread(source, home);
  await publishNativeThread(source, home);
  expect((await nativeCatalog(home))!.threads).toHaveLength(1);
  message(local, id, "one", "Different answer");
  await expect(publishNativeThread(source, home)).rejects.toThrow("冲突");
  await sync.configure(true, home);
  expect((await scheduler.chats.read(store.data.jobs[0].id)).items[0].text).toBe("First answer");
});
it("keeps automatic sync disabled until configured and persists that choice", async () => {
  await thread(home); await sync.sync(); expect(store.data.jobs).toHaveLength(0);
  await sync.configure(true, home); await sync.configure(false, home);
  await thread(home); await sync.sync(); expect(store.data.jobs).toHaveLength(1);
  const loaded = new Store(store.root); await loaded.load(); expect(loaded.data.desktopSync?.enabled).toBe(false);
});
it("fails closed when the shared history directory disappears after linking", async () => {
  await thread(home); await sync.configure(true, home);
  const runtime = store.jobHome(store.data.jobs[0].id);
  await fs.rename(home, `${home}-moved`);
  await expect(sharedHistoryHome(runtime)).rejects.toThrow();
});
