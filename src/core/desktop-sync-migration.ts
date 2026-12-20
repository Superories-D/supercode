import { DatabaseSync } from "node:sqlite";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { NativeThread } from "./native-history";
import { rolloutIsPrefix } from "./desktop-sync-storage";

const quote = (value: string) => `"${value.replace(/"/g, '""')}"`;
const tables = (db: DatabaseSync) => db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => String(row.name));

// Publish history first, metadata last. An interrupted migration is retried
// idempotently; an existing canonical thread is never replaced by a snapshot.
export async function publishNativeThread(source: NativeThread, destination: string) {
  const stateFile = path.join(destination, path.basename(source.state));
  await fs.access(stateFile);
  const state = new DatabaseSync(stateFile);
  const localState = new DatabaseSync(source.state, { readOnly: true });
  let localHistory: DatabaseSync | undefined, history: DatabaseSync | undefined;
  try {
    state.exec("PRAGMA busy_timeout=1000");
    if (!tables(state).includes("threads")) throw Error("Desktop database schema is not initialized");
    const exists = state.prepare("SELECT id,rollout_path FROM threads WHERE id=?").get(source.entry.threadId);
    if (exists && !(await rolloutIsPrefix(source.row.rollout_path, String(exists.rollout_path))))
      throw Error("两端原始会话已分叉，请先处理会话冲突");
    if (source.history) {
      localHistory = new DatabaseSync(source.history, { readOnly: true });
      const target = path.join(destination, path.basename(source.history));
      await fs.access(target);
      history = new DatabaseSync(target);
      history.exec("PRAGMA busy_timeout=1000");
      history.exec("BEGIN IMMEDIATE");
      try {
        for (const table of tables(localHistory)) {
          const columns = localHistory.prepare(`PRAGMA table_info(${quote(table)})`).all();
          if (!columns.some(column => column.name === "thread_id")) continue;
          if (!tables(history).includes(table)) throw Error(`Unsupported history table: ${table}`);
          const targetColumns = history.prepare(`PRAGMA table_info(${quote(table)})`).all().map(column => column.name);
          const names = columns.map(column => String(column.name));
          if (names.some(name => !targetColumns.includes(name))) throw Error(`Incompatible history schema: ${table}`);
          const keys = columns.filter(column => Number(column.pk) > 0).map(column => String(column.name));
          if (!keys.length) throw Error(`History table has no identity: ${table}`);
          const find = history.prepare(`SELECT * FROM ${quote(table)} WHERE ${keys.map(key => `${quote(key)}=?`).join(" AND ")}`);
          const insert = history.prepare(`INSERT INTO ${quote(table)} (${names.map(quote)}) VALUES (${names.map(() => "?")})`);
          for (const row of localHistory.prepare(`SELECT * FROM ${quote(table)} WHERE thread_id=?`).iterate(source.entry.threadId)) {
            const previous = find.get(...keys.map(key => row[key]));
            if (previous) {
              // Projection offsets may differ after the native backend has
              // rebuilt its cache; message identity and content must agree.
              if (table === "thread_items" && previous.item_json !== row.item_json)
                throw Error("两端已有不同的消息版本，请先处理会话冲突");
              continue;
            }
            if (exists) throw Error("Supercode 副本含桌面端没有的历史，请先处理会话冲突");
            insert.run(...names.map(name => row[name]));
          }
        }
        history.exec("COMMIT");
      } catch (error) {
        history.exec("ROLLBACK");
        throw error;
      }
    }
    if (exists) return;
    await fs.access(source.row.rollout_path);
    state.exec("BEGIN IMMEDIATE");
    try {
      for (const table of ["threads", "thread_dynamic_tools", "thread_attachments"]) {
        if (!tables(localState).includes(table)) continue;
        const columns = localState.prepare(`PRAGMA table_info(${quote(table)})`).all().map(row => String(row.name));
        const targetColumns = state.prepare(`PRAGMA table_info(${quote(table)})`).all().map(row => row.name);
        if (columns.some(name => !targetColumns.includes(name))) throw Error(`Incompatible thread schema: ${table}`);
        const key = table === "threads" ? "id" : "thread_id";
        const insert = state.prepare(`INSERT OR IGNORE INTO ${quote(table)} (${columns.map(quote)}) VALUES (${columns.map(() => "?")})`);
        for (const row of localState.prepare(`SELECT * FROM ${quote(table)} WHERE ${key}=?`).iterate(source.entry.threadId)) {
          if (table === "threads") {
            row.project_id = null;
            row.thread_section_id = null;
          }
          insert.run(...columns.map(name => row[name]));
        }
      }
      state.exec("COMMIT");
    } catch (error) {
      state.exec("ROLLBACK");
      throw error;
    }
  } finally {
    history?.close();
    localHistory?.close();
    localState.close();
    state.close();
  }
}
