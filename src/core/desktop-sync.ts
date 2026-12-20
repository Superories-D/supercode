import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID, createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import type { Job, ChatItem } from "../shared/types";
import { Store } from "./store";
import { Scheduler } from "./scheduler";
import { Rpc } from "./rpc";
import { nativeCatalog } from "./native-history";
import { protocolItem, rolloutRecords } from "./chat";
import { linkHistoryHome } from "./desktop-sync-storage";
import { publishNativeThread } from "./desktop-sync-migration";
import { redact } from "./redact";

export class DesktopSync {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private closing = false;
  private fingerprints = new Map<string, string>();
  private sourceStamps = new Map<string, string>();
  private issues: { id: string; message: string }[] = [];
  private lastSyncedAt?: number;
  private rpc?: Rpc;
  private rpcHome?: string;
  constructor(private store: Store, private scheduler: Scheduler) {}

  status() {
    return {
      enabled: this.store.data.desktopSync?.enabled ?? false,
      home: this.store.data.desktopSync?.home || process.env.CODEX_HOME || path.join(os.homedir(), ".codex"),
      running: !!this.running,
      lastSyncedAt: this.lastSyncedAt,
      linked: this.store.data.jobs.filter(job => job.desktopSync).length,
      issues: this.issues,
    };
  }
  start() {
    this.timer = setInterval(() => void this.sync(), 3000);
    this.timer.unref();
    void this.sync();
  }
  async configure(enabled: boolean, home?: string) {
    const selected = await fs.realpath(home || this.status().home);
    await fs.mkdir(this.store.root, { recursive: true });
    const relative = path.relative(await fs.realpath(this.store.root), selected);
    if (!relative || (!relative.startsWith("..") && !path.isAbsolute(relative)))
      throw Error("请选择 Codex 桌面端的数据目录");
    if (this.store.data.jobs.some(job => job.desktopSync && job.desktopSync.home !== selected))
      throw Error("已有聊天连接到其他 Codex 数据目录");
    await this.scheduler.synchronizeHistory(async () => {
      const previous = this.store.data.desktopSync;
      this.store.data.desktopSync = { enabled, home: selected };
      try { await this.store.save(); }
      catch (error) { this.store.data.desktopSync = previous; throw error; }
      this.scheduler.changed();
    });
    await this.sync();
    return this.status();
  }
  private async backend(home: string) {
    if (this.rpc && this.rpcHome === home) return this.rpc;
    await this.rpc?.close();
    const runtime = path.join(this.store.root, "runtime", "desktop-sync");
    await Rpc.assertHomeIdle(runtime);
    await linkHistoryHome(runtime, home);
    this.rpc = await Rpc.open(this.store.data.settings.cliPath, runtime);
    this.rpcHome = home;
    this.rpc.on("request", message => this.rpc?.reject(message.id!, "Synchronization does not execute tools"));
    this.rpc.on("disconnected", () => { this.rpcHome = undefined; });
    return this.rpc;
  }
  async prepare(job: Job) {
    const config = this.store.data.desktopSync;
    const home = job.desktopSync?.home || (config?.enabled ? config.home : undefined);
    if (!home || job.mode !== "cli") return;
    const runtime = this.store.jobHome(job.id);
    await Rpc.assertHomeIdle(runtime);
    if (!job.desktopSync && job.threadId) {
      await this.backend(home);
      const local = (await nativeCatalog(runtime).catch(error => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      }))?.threads.find(thread => thread.entry.threadId === job.threadId);
      if (local) await publishNativeThread(local, home);
      else if (job.importedRollout) {
        // A legacy rollout is registered by the native backend on first resume.
        // Keep its original path so a crash cannot strand the source history.
        await fs.access(job.importedRollout);
      } else throw Error("找不到可同步的原始会话记录");
    }
    await linkHistoryHome(runtime, home);
    job.desktopSync ||= { home, title: "", archived: false };
    await this.store.save();
  }
  sync(): Promise<void> {
    if (this.running) return this.running;
    if (this.closing || !this.store.data.desktopSync?.enabled) return Promise.resolve();
    this.running = this.scheduler.synchronizeHistory(idle => this.reconcile(idle))
      .catch(error => { this.issues = [{ id: "sync", message: redact(error) }]; })
      .finally(() => { this.running = undefined; });
    return this.running;
  }
  private async reconcile(idle: (job: Job) => boolean) {
    const home = this.store.data.desktopSync!.home;
    const rpc = await this.backend(home);
    const issues: { id: string; message: string }[] = [];
    for (const job of this.store.data.jobs) {
      if (job.desktopSync || !idle(job) || job.mode !== "cli") continue;
      try { await this.prepare(job); }
      catch (error) { issues.push({ id: job.id, message: redact(error) }); }
    }
    const catalog = await nativeCatalog(home);
    if (!catalog) throw Error("未找到 Codex 聊天数据库");
    for (const source of catalog.threads) {
      if (this.closing) break;
      try {
        let job = this.store.data.jobs.find(job => job.threadId === source.entry.threadId && job.desktopSync?.home === home);
        if (!job) {
          // Never attach a failed or divergent migration to the canonical
          // thread simply because its old snapshot retained the same ID.
          if (this.store.data.jobs.some(job => job.threadId === source.entry.threadId)) continue;
          const entry = source.entry;
          job = {
            id: randomUUID(), threadId: entry.threadId, title: entry.title,
            prompt: "", cwd: entry.cwd, projectCwd: entry.projectCwd,
            mode: "cli", model: source.row.model || "", effort: source.row.reasoning_effort || "",
            bucket: "codex", state: "completed", interactive: true, archived: entry.archived,
            historySource: { threadId: entry.threadId, source: entry.source, storage: "sqlite", issue: entry.issue },
            desktopSync: { home, title: entry.title, archived: !!entry.archived },
            rotations: 0, createdAt: Number(source.row.created_at_ms || source.row.created_at * 1000 || entry.updatedAt),
            updatedAt: entry.updatedAt, approvalPolicy: "on-request", sandbox: "workspaceWrite",
          };
          await linkHistoryHome(this.store.jobHome(job.id), home);
          this.store.data.jobs.push(job);
          await this.store.save();
        }
        const baseline = job.desktopSync!;
        if (job.title !== baseline.title) {
          await rpc.call("thread/name/set", { threadId: job.threadId, name: job.title });
        } else job.title = source.entry.title;
        if (!!job.archived !== baseline.archived) {
          await rpc.call(job.archived ? "thread/archive" : "thread/unarchive", { threadId: job.threadId });
        } else job.archived = source.entry.archived;
        job.desktopSync = { home, title: job.title, archived: !!job.archived };
        if (!idle(job)) continue;
        const stat = await fs.stat(source.row.rollout_path).catch(() => undefined);
        const stamp = `${source.entry.updatedAt}:${stat?.size}:${stat?.mtimeMs}`;
        if (this.sourceStamps.get(job.id) === stamp) continue;
        const items: ChatItem[] = [];
        if (source.row.history_mode === "paginated") {
          if (!source.history) throw Error("Codex 分页消息数据库缺失");
          const db = new DatabaseSync(source.history, { readOnly: true });
          try {
            db.exec("PRAGMA busy_timeout=1000");
            for (const row of db.prepare("SELECT turn_id,item_id,created_at_ms,item_json FROM thread_items WHERE thread_id=? ORDER BY rollout_ordinal").iterate(source.entry.threadId)) {
              const item = protocolItem(JSON.parse(String(row.item_json)), `${row.turn_id}:${row.item_id}`);
              item.turnId = String(row.turn_id);
              item.at = Number(row.created_at_ms);
              items.push(item);
              if (items.length % 100 === 0) await new Promise<void>(resolve => setImmediate(resolve));
            }
          } finally { db.close(); }
        } else {
          for await (const item of rolloutRecords(source.row.rollout_path, 128 * 1024 * 1024)) items.push(item);
        }
        const fingerprint = createHash("sha256").update(JSON.stringify(items)).digest("hex");
        if (this.fingerprints.get(job.id) !== fingerprint) {
          await this.scheduler.chats.hydrate(job.id, items, true);
          this.fingerprints.set(job.id, fingerprint);
          job.updatedAt = Math.max(job.updatedAt, source.entry.updatedAt);
          this.scheduler.emit("chatChanged", job.id);
        }
        this.sourceStamps.set(job.id, stamp);
      } catch (error) { issues.push({ id: source.entry.threadId, message: redact(error) }); }
    }
    await this.store.save();
    this.issues = issues;
    this.lastSyncedAt = Date.now();
    this.scheduler.changed();
  }
  async shutdown() {
    this.closing = true;
    clearInterval(this.timer);
    await this.running;
    await this.rpc?.close();
  }
}
