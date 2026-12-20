import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { atomicWrite } from "../core/store";
import { WindowsUncertainWrite, writeWindowsJson } from "./windows-durable-json";
import { accountGateReasons } from "../core/operations";
import type { Snapshot, Job } from "../shared/types";
import { windowsWorkExecutionContent, type WindowsProjectProfile, type WindowsWorkItemView } from "../shared/windows-workbench";
import { projectSetupRecordInputSchema } from "../shared/windows-project-assessment";
import type { ProjectAssessment, ProjectSetupView } from "../shared/windows-project-assessment";

const execute = promisify(execFile), identity = z.string().uuid(), time = z.number().finite().nonnegative();
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const setupSchema = z.object({ version: z.literal(1), revision: z.number().int().nonnegative(), items: z.array(z.object({
  projectId: identity, revision: z.number().int().positive(), assessment: z.object({ id: identity, fingerprint: z.string().regex(/^[a-f0-9]{64}$/), at: time }).strict().optional(),
  firstWorkId: identity.optional(), acceptedRunId: identity.optional(), acceptedFingerprint: z.string().regex(/^[a-f0-9]{64}$/).optional(), completedAt: time.optional(), updatedAt: time,
}).strict()).max(100), receipts: z.array(z.object({ requestId: identity, fingerprint: z.string().regex(/^[a-f0-9]{64}$/), projectId: identity }).strict()).max(1000).default([]) }).strict();
const execution = (work: WindowsWorkItemView, frozen?: WindowsWorkItemView["item"]["runs"][number]["frozen"]) => hash(JSON.stringify({
  item: windowsWorkExecutionContent(frozen?.item ?? work.item),
  project: ((value) => ({ cwd: value.cwd, instructions: value.instructions, defaults: value.defaults }))(frozen?.project ?? work.project),
}));

export class WindowsProjectAssessment {
  private assessments = new Map<string, ProjectAssessment>();
  private state: z.infer<typeof setupSchema> = { version: 1, revision: 0, items: [], receipts: [] };
  private raw?: string; private uncertain?: Error;
  private loaded?: Promise<void>; private chain: Promise<unknown> = Promise.resolve();
  constructor(private options: { root: string; project: (id: string) => WindowsProjectProfile; snapshot: () => Snapshot;
    cliReady: () => boolean; item: (id: string) => Promise<WindowsWorkItemView>; write?: typeof atomicWrite; now?: () => number }) {}
  private now() { return (this.options.now ?? Date.now)(); }
  private get file() { return path.join(this.options.root, "windows-project-setup.json"); }
  private load() {
    this.loaded ??= (async () => {
      try { const info = await fs.lstat(this.file); if (!info.isFile() || info.size > 512 * 1024) throw Error("size"); this.raw = await fs.readFile(this.file, "utf8"); this.state = setupSchema.parse(JSON.parse(this.raw));
        if (new Set(this.state.items.map(item => item.projectId)).size !== this.state.items.length || new Set(this.state.receipts.map(receipt => receipt.requestId)).size !== this.state.receipts.length) throw Error("duplicate"); }
      catch (error: any) { if (error.code !== "ENOENT") throw Error("项目启用记录无法读取，原文件已保留。"); }
    })(); return this.loaded;
  }
  private queue<T>(fn: () => Promise<T>) { const task = this.chain.catch(() => {}).then(fn); this.chain = task; return task; }
  async read(): Promise<ProjectSetupView> {
    await this.chain.catch(() => {}); await this.load(); return this.view();
  }
  private async view(): Promise<ProjectSetupView> {
    const result: ProjectSetupView = { version: 1, revision: this.state.revision, items: structuredClone(this.state.items) };
    for (const record of result.items) if (record.completedAt && record.firstWorkId) {
      record.completion = "historical";
      try {
        const source = await this.options.item(record.firstWorkId), run = source.item.runs.find(run => run.id === record.acceptedRunId), state = source.runs.find(run => run.runId === record.acceptedRunId);
        if (run && state?.state === "accepted" && !state.blockers.length && !source.item.archivedAt && !source.project.archivedAt && record.acceptedFingerprint === execution(source) && record.acceptedFingerprint === execution(source, run.frozen)) record.completion = "current";
      } catch { record.completion = "unavailable"; }
    }
    return result;
  }
  async inspect(projectId: string): Promise<ProjectAssessment> {
    identity.parse(projectId); const project = structuredClone(this.options.project(projectId)), snapshot = this.options.snapshot(), now = this.now();
    const result: ProjectAssessment = { id: randomUUID(), projectId, projectRevision: project.revision, checkedAt: now, expiresAt: now + 10 * 60_000,
      directory: project.cwd, fingerprint: "", checks: [], manifests: [], scripts: [], accountObservation: { observedAt: now, enabled: 0, eligible: 0, limited: 0, uncertain: 0 } };
    let directory: string | undefined;
    try { directory = await fs.realpath(project.cwd); if (!(await fs.stat(directory)).isDirectory()) throw Error("not directory");
      result.directory = directory; result.checks.push({ id: "directory", status: "passed", title: "项目目录可访问", detail: directory });
    } catch { result.checks.push({ id: "directory", status: "blocked", title: "项目目录无法访问", detail: "重新定位项目目录后可以继续保留原目标和历史运行。", action: "project" }); }
    if (directory) {
      if (project.defaults.sandbox === "readOnly") result.checks.push({ id: "write", status: "passed", title: "项目使用只读权限", detail: "只读计划不要求写入项目目录。" });
      else {
        const file = path.join(directory, `.relay-write-check-${randomUUID()}.tmp`); let owned: Awaited<ReturnType<typeof fs.stat>> | undefined;
        const removeOwned = async () => {
          if (!owned) return;
          const current = await fs.lstat(file); if (!current.isFile() || current.dev !== owned.dev || current.ino !== owned.ino || current.size !== owned.size || current.mtimeMs !== owned.mtimeMs || current.ctimeMs !== owned.ctimeMs) throw Error("probe changed");
          await fs.unlink(file); owned = undefined;
        };
        try { const handle = await fs.open(file, "wx", 0o600); try { await handle.writeFile("Supercode project readiness\n"); await handle.sync(); owned = await handle.stat(); } finally { await handle.close(); }
          await removeOwned(); result.checks.push({ id: "write", status: "passed", title: "项目写入检查通过", detail: "已创建、持久写入并删除独立的临时检查文件。" });
        } catch { result.checks.push({ id: "write", status: "blocked", title: "项目写入检查未完成", detail: "请检查磁盘空间与目录权限，再重新检查项目。", action: "project" }); }
        finally { if (owned) await removeOwned().catch(() => {}); }
      }
      const git = async (args: string[], trim = true) => { const { stdout } = await execute("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", directory!, ...args], { timeout: 8000, maxBuffer: 1024 * 1024, windowsHide: true }); return trim ? stdout.trim() : stdout; };
      try {
        const root = await git(["rev-parse", "--show-toplevel"]), branch = await git(["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "detached"), head = await git(["rev-parse", "--verify", "HEAD"]).catch(() => undefined);
        const status = await git(["status", "--porcelain=v1", "-z", "--untracked-files=normal"], false);
        let staged = 0, unstaged = 0, untracked = 0, conflicts = 0;
        const entries = status.split("\0");
        for (let i = 0; i < entries.length; i++) { const entry = entries[i]; if (entry.length < 3) continue; const flags = entry.slice(0, 2);
          if (flags === "??") untracked++; else if (["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(flags)) conflicts++;
          else { if (flags[0] !== " " && flags[0] !== "?") staged++; if (flags[1] !== " " && flags[1] !== "?") unstaged++; }
          if (flags.includes("R") || flags.includes("C")) i++;
        }
        result.git = { root, branch, head, staged, unstaged, untracked, conflicts, statusFingerprint: hash(status) };
        result.checks.push({ id: "git", status: conflicts ? "attention" : "passed", title: conflicts ? "项目存在 Git 冲突" : "已读取 Git 工作区基线", detail: conflicts ? "先审阅冲突，再选择适合当前工作区的执行计划。" : "基线记录分支、提交与变更数量；不会暂存、提交或切换分支。" });
      } catch { result.checks.push({ id: "git", status: "unknown", title: "Git 基线尚未建立", detail: "项目可能未使用 Git，或 Git 当前不可用。文件任务仍可按计划准备。" }); }
      for (const relative of ["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "Cargo.toml", "pyproject.toml", "AGENTS.md", "README.md"]) {
        try {
          const target = await fs.realpath(path.join(directory, relative)); if (path.dirname(target) !== directory) continue;
          const info = await fs.stat(target); if (!info.isFile() || info.size > 512 * 1024) continue;
          const data = await fs.readFile(target); if (data.length !== info.size || data.length > 512 * 1024) continue;
          result.manifests.push({ path: relative, bytes: data.length, sha256: hash(data) });
          if (relative === "package.json") {
            const content = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
            if (content.scripts && typeof content.scripts === "object" && !Array.isArray(content.scripts))
              result.scripts = Object.entries(content.scripts).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[0].length <= 100 && entry[1].length <= 8000).slice(0, 50).map(([name, command]) => ({ name, command, source: "package.json" }));
          }
        } catch { /* A missing or oversized optional manifest is not a false environment failure. */ }
      }
      result.checks.push({ id: "definition", status: result.manifests.length ? "passed" : "attention", title: result.manifests.length ? "已发现项目说明与构建定义" : "尚未发现项目说明", detail: result.manifests.length ? "可以将需要的说明明确加入上下文，并在验收执行台配置实际程序。" : "可以先创建说明文档，明确工作范围和验收方式。" });
    } else {
      result.checks.push({ id: "write", status: "unknown", title: "尚未检查写入能力", detail: "目录恢复后重新检查。" });
      result.checks.push({ id: "git", status: "unknown", title: "Git 基线尚未建立", detail: "目录恢复后重新检查。" });
      result.checks.push({ id: "definition", status: "unknown", title: "尚未读取项目说明", detail: "目录恢复后重新检查。" });
    }
    result.checks.push({ id: "cli", status: this.options.cliReady() ? "passed" : "blocked", title: this.options.cliReady() ? "Codex CLI 已就绪" : "Codex CLI 尚未就绪", detail: "以本机运行时的当前检测结果为准。", action: "runtime" });
    const probe = { model: project.defaults.model, bucket: project.defaults.bucket } as Job;
    for (const account of snapshot.accounts) {
      if (!account.enabled) continue; result.accountObservation.enabled++;
      const reasons = accountGateReasons(account, probe, false, now);
      if (!reasons.length) result.accountObservation.eligible++;
      else if (reasons.some(reason => ["quotaSpent", "cooldown", "reauth", "offline", "expired", "model"].includes(reason))) result.accountObservation.limited++;
      else result.accountObservation.uncertain++;
    }
    result.checks.push({ id: "accounts", status: result.accountObservation.eligible ? "passed" : "attention", title: result.accountObservation.eligible ? "已观察到可用模型账户" : "模型账户需要检查", detail: "账户额度会变化；实际开始仍由调度器再次核对账户、归属和并发条件。", action: "accounts" });
    result.fingerprint = hash(JSON.stringify({ projectRevision: project.revision, directory: result.directory, git: result.git, manifests: result.manifests, checks: result.checks, accounts: result.accountObservation }));
    this.assessments.set(result.id, result); while (this.assessments.size > 20) this.assessments.delete(this.assessments.keys().next().value!);
    return structuredClone(result);
  }
  record(value: unknown) {
    const input = projectSetupRecordInputSchema.parse(value);
    return this.queue(async () => {
      await this.load(); if (this.uncertain) throw this.uncertain;
      const fingerprint = hash(JSON.stringify(input)), receipt = this.state.receipts.find(receipt => receipt.requestId === input.requestId);
      if (receipt) { if (receipt.fingerprint !== fingerprint) throw Error("请求编号已用于不同的项目准备记录"); return this.view(); }
      if (input.revision !== this.state.revision) throw Error("项目启用记录已更新，请刷新后重试。");
      const assessment = this.assessments.get(input.assessmentId), project = this.options.project(input.projectId);
      if (!assessment || assessment.projectId !== project.id || assessment.projectRevision !== project.revision || assessment.expiresAt < this.now()) throw Error("项目准备检查已过期，请重新检查。");
      if (assessment.checks.some(check => check.status === "blocked")) throw Error("请先解决阻止执行的准备问题。");
      let acceptedRunId: string | undefined, acceptedFingerprint: string | undefined;
      if (input.firstWorkId) {
        const work = await this.options.item(input.firstWorkId); if (work.item.projectId !== project.id) throw Error("首个工作目标不属于当前项目");
        if (work.item.archivedAt || work.project.archivedAt) throw Error("请先恢复要关联的项目和工作目标");
        const current = execution(work), accepted = work.item.runs.find(run => work.runs.some(view => view.runId === run.id && view.state === "accepted" && !view.blockers.length) && execution(work, run.frozen) === current);
        if (accepted) { acceptedRunId = accepted.id; acceptedFingerprint = current; }
      }
      const next = structuredClone(this.state), previous = next.items.find(item => item.projectId === project.id), now = this.now();
      const record = { projectId: project.id, revision: (previous?.revision ?? 0) + 1, assessment: { id: assessment.id, fingerprint: assessment.fingerprint, at: assessment.checkedAt },
        ...(input.firstWorkId ? { firstWorkId: input.firstWorkId } : {}),
        ...(acceptedRunId ? { acceptedRunId, acceptedFingerprint, completedAt: previous?.acceptedRunId === acceptedRunId ? previous.completedAt ?? now : now } : {}), updatedAt: now };
      next.items = previous ? next.items.map(item => item.projectId === project.id ? record : item) : [...next.items, record]; next.revision++;
      next.receipts.push({ requestId: input.requestId, fingerprint, projectId: project.id });
      const raw = JSON.stringify(setupSchema.parse(next));
      if (Buffer.byteLength(raw) > 512 * 1024) throw Error("项目准备记录已达到容量上限，请保留原记录。");
      const disk = await fs.readFile(this.file, "utf8").catch(error => { if (error.code === "ENOENT") return undefined; throw error; });
      if (disk !== this.raw) { this.uncertain = new WindowsUncertainWrite(Error("Project readiness changed on disk")); throw this.uncertain; }
      try { await writeWindowsJson(this.file, raw, this.raw, this.options.write); } catch (error) { if (error instanceof WindowsUncertainWrite) this.uncertain = error; throw error; }
      this.raw = raw; this.state = next; return this.view();
    });
  }
  async drain() { await this.chain.catch(() => {}); }
}
