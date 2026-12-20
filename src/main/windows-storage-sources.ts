import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { windowsDeliveryStateSchema } from "../shared/windows-deliveries";
import { packageStateSchema } from "../shared/windows-packages";
import { type WindowsStorageProtection } from "../shared/windows-storage";
import { sha256 } from "./vault-bundle";
import { workbenchFingerprint } from "./windows-workbench-store";

export const STORAGE_OWNERS = ["windows-deliveries", "windows-milestone-releases", "windows-project-backups", "windows-external-reviews"] as const;
export const STORAGE_PERMANENT = ["windows-consistency", "windows-verification", "windows-project-imports", "windows-storage", "windows-workbench.json", "windows-context.json", "windows-migration-transactions"] as const;
const uuid = z.string().uuid();
export function storageCandidatePath(relative: string) {
  const parts = relative.split("/");
  if (parts.length !== 3 || !STORAGE_OWNERS.some(owner => owner === parts[0])) return false;
  if (parts[1] === "staging") return uuid.safeParse(parts[2]).success;
  return parts[1] === "requests" && /^vault-export-[a-f0-9-]{36}\.json$/.test(parts[2]) && uuid.safeParse(parts[2].slice(13, -5)).success;
}
export interface StorageOwnerSnapshot { fingerprint: string; protected: WindowsStorageProtection[]; owners: string[]; issues: string[] }
const samePath = (left: string, right: string) => process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right;
const stamp = (stat: Awaited<ReturnType<typeof fs.lstat>>) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
const slash = (value: string) => value.split(path.sep).join("/");
export async function storageOwnerSnapshot(root: string): Promise<StorageOwnerSnapshot> {
  const protectedPaths: WindowsStorageProtection[] = STORAGE_PERMANENT.map(value => ({ path: value, reason: "永久保留的业务记录与恢复证据" }));
  const owners: string[] = [], issues: string[] = [], observations: unknown[] = [];
  for (const owner of STORAGE_OWNERS) {
    const directory = path.join(root, owner);
    try {
      const stat = await fs.lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(await fs.realpath(directory), path.join(await fs.realpath(root), owner))) throw Error("存储目录已重定向");
      const file = path.join(directory, "index.json");
      const indexStat = await fs.lstat(file);
      if (!indexStat.isFile() || indexStat.isSymbolicLink() || indexStat.nlink > 1 || indexStat.size > 32 * 1024 * 1024) throw Error("所有者索引不是可核对的普通文件");
      const handle = await fs.open(file, "r"); let raw: string;
      try {
        if (stamp(await handle.stat()) !== stamp(indexStat)) throw Error("所有者索引在读取期间变化");
        raw = await handle.readFile("utf8");
        if (stamp(await handle.stat()) !== stamp(indexStat) || stamp(await fs.lstat(file)) !== stamp(indexStat)) throw Error("所有者索引在读取期间变化");
      } finally { await handle.close(); }
      const state = owner === "windows-deliveries" ? windowsDeliveryStateSchema.parse(JSON.parse(raw)) : packageStateSchema.parse(JSON.parse(raw));
      observations.push({ owner, digest: sha256(raw) }); owners.push(owner);
      protectedPaths.push({ path: `${owner}/index.json`, reason: "所有者持久索引" }, { path: `${owner}/versions`, reason: "不可变交付与封存版本", bytes: state.entries.reduce((sum, row) => sum + row.totalBytes, 0) });
      for (const entry of state.entries) protectedPaths.push({ path: `${owner}/staging/${entry.id}`, reason: "已有持久回执引用，包括失败或中断的操作" });
      for (const exported of state.exports) {
        for (const value of Object.values(exported.temporary ?? {})) {
          const relative = slash(path.relative(root, value.path));
          if (relative.startsWith(`${owner}/requests/`) && !relative.includes("../")) protectedPaths.push({ path: relative, reason: "已有导出回执引用" });
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        try { await fs.lstat(directory); issues.push(`${owner}: 所有者索引缺失，未允许清理`); observations.push({ owner, missingIndex: true }); }
        catch (missing) { if ((missing as NodeJS.ErrnoException).code === "ENOENT") observations.push({ owner, absent: true }); else issues.push(`${owner}: 无法检查存储归属`); }
      } else { issues.push(`${owner}: 所有者索引无法核对，原数据已保留`); observations.push({ owner, invalid: true }); }
      protectedPaths.push({ path: owner, reason: "无法完整核对所有者的存储" });
    }
  }
  return { fingerprint: workbenchFingerprint(observations), protected: protectedPaths, owners, issues };
}
export function storageProtected(relative: string, snapshot: StorageOwnerSnapshot) {
  const lower = relative.toLowerCase();
  return snapshot.protected.find(value => lower === value.path.toLowerCase() || lower.startsWith(value.path.toLowerCase() + "/"));
}
