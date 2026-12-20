import { promises as fs, constants } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { contextPath } from "../shared/windows-context";
import type { BaselineFile } from "../shared/windows-baselines";
const secret = /(?:^|[/\\])(?:\.env(?:\..*)?|auth\.json|credentials?(?:\.[^/\\]*)?|id_(?:rsa|ed25519)|[^/\\]*\.(?:pem|key|pfx|p12))$/i;
export function projectFilePath(value: string) {
  const relative = contextPath.parse(value).replaceAll("\\", "/");
  if (secret.test(relative)) throw Error("凭据和密钥文件不能用于工作区比较"); return relative;
}
function inside(root: string, target: string) {
  const relative = path.relative(root, target);
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) throw Error("工作区比较文件超出项目目录");
  projectFilePath(relative); return relative;
}
/** Read only an explicitly selected regular file. No shells, globbing, crawling
 * or credential paths; the complete file is hashed, bounded text is retained. */
export async function readProjectFile(cwd: string, value: string): Promise<BaselineFile> {
  const relative = projectFilePath(value), root = await fs.realpath(cwd), candidate = path.join(root, relative);
  let target: string;
  try { target = await fs.realpath(candidate); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    // An absent file may have an existing parent junction; validate the nearest
    // existing ancestor before describing it as a project-local absence.
    let parent = path.dirname(candidate);
    while (parent !== root) {
      try { const physical = await fs.realpath(parent); if (physical !== root) inside(root, physical); break; }
      catch (parentError) { if ((parentError as NodeJS.ErrnoException).code !== "ENOENT") throw parentError; parent = path.dirname(parent); }
    }
    return { path: relative, status: "missing", representation: "missing" };
  }
  inside(root, target);
  const handle = await fs.open(target, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW));
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(64 * 1024 * 1024)) throw Error("工作区比较只读取不超过 64 MiB 的普通文件");
    const digest = createHash("sha256"), chunks: Buffer[] = []; let bytes = 0;
    const stream = handle.createReadStream({ autoClose: false, highWaterMark: 65536 });
    for await (const chunk of stream) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); bytes += data.length;
      if (bytes > 64 * 1024 * 1024) throw Error("工作区文件在读取时超过大小限制");
      digest.update(data); if (before.size <= BigInt(128 * 1024)) chunks.push(data);
    }
    const after = await handle.stat({ bigint: true }), current = await fs.stat(target, { bigint: true });
    const stamp = (value: typeof before) => `${value.dev}:${value.ino}:${value.size}:${value.mtimeNs}:${value.ctimeNs}`;
    if (stamp(before) !== stamp(after) || stamp(before) !== stamp(current) || Number(before.size) !== bytes || await fs.realpath(candidate) !== target || await fs.realpath(cwd) !== root) throw Error("工作区文件在读取时已变化，请重新比较");
    inside(root, await fs.realpath(target));
    let content: string | undefined, representation: BaselineFile["representation"] = "hash-only";
    if (bytes <= 128 * 1024) {
      const data = Buffer.concat(chunks); representation = "binary";
      if (!data.includes(0)) try { content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data); representation = "utf8"; } catch {}
    }
    return { path: relative, status: "present", bytes, sha256: digest.digest("hex"), modifiedAt: Number(before.mtimeMs), representation, ...(content !== undefined ? { content } : {}) };
  } finally { await handle.close(); }
}
