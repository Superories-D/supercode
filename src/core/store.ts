import { recoverTeamState, migrateTeamState } from "./team-graph";
import { recoverTeamBudget } from "./team-budget";
import {deliveryChecksSchema} from "../shared/delivery";
import { promises as fs } from "node:fs";
import path from "node:path";
import { scheduleRecovery } from "./auto-recovery";
import { randomUUID } from "node:crypto";
import type { AppState,Job } from "../shared/types";
import type { TeamExecutionState } from "../shared/team-execution";
import type { GoalCompletionClaimsState } from "../shared/team-claims";

/** Roll back only caller-owned fields; concurrent managed history is never rewound. */
export function restoreJobFields(job: Job, previous: Job) {
  const protectedKeys = new Set(["teamExecution", "goalCompletion", "subagentTeam", "agents", "contextContinuation"]);
  for (const key of Object.keys(job)) if (!protectedKeys.has(key) && !Object.hasOwn(previous, key)) delete (job as any)[key];
  for (const [key, value] of Object.entries(previous)) if (!protectedKeys.has(key)) (job as any)[key] = value;
}
type StoreBatch = {
  content?: string;
  team?: {job: Job; state: TeamExecutionState; goal?: GoalCompletionClaimsState};
  waiters: {resolve: () => void; reject: (error: unknown) => void}[];
};
export const defaults: AppState = {
  version: 1,
  accounts: [],
  jobs: [],
  logs: [],
  cursor: 0,
  settings: {
    maxConcurrentTasks: 3,
    accountSelection: "smart",
    resetWarmupEnabled: false,
    cliPath: "codex",
    antigravityCliPath: "agy",
    desktopPath: "",
    pollSeconds: 30,
    retrySeconds: 60,
    resumePrompt:
      "继续之前的任务。先检查工作目录与已完成的操作，从中断处继续，避免重复提交、发布或其他已完成的外部操作。完成原始任务后说明结果。",
    desktop: {
      editorSelector: '[contenteditable="true"][role="textbox"], textarea',
      sendSelector:
        'button[aria-label="Send"], button[aria-label="Send message"], button[aria-label="发送"]',
      stopSelector:
        'button[aria-label="Stop"], button[aria-label="Stop generating"], button[aria-label="停止"]',
      threadSelector: '[data-thread-id="{threadId}"]',
      projectSelector: "",
    },
  },
};
export async function atomicWrite(
  file: string,
  value: string | Buffer,
): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  // Resolve the parent first, but Windows can still redirect a newly created
  // file while leaving this existing directory's realpath unchanged.
  const target = path.join(
    await fs.realpath(path.dirname(file)),
    path.basename(file),
  );
  const tmp = `${target}.${randomUUID()}.tmp`;
  let actualTmp = tmp;
  let created:import("node:fs").BigIntStats|undefined;
  try {
    const handle = await fs.open(tmp, "wx", 0o600);
    try {
      created=await handle.stat({bigint:true});
      await handle.writeFile(value);
      await handle.sync();
    } finally {
      await handle.close();
    }
    // Only the created file reveals the physical destination in a mixed
    // global/MSIX AppData view. Rename within that directory, never copy over
    // or truncate the existing destination as an EXDEV workaround.
    actualTmp = await fs.realpath(tmp);
    const sealed=await fs.lstat(actualTmp,{bigint:true}),destination=path.join(path.dirname(actualTmp),path.basename(target));
    if(!sealed.isFile()||sealed.dev!==created.dev||sealed.ino!==created.ino)throw Error("原子写入临时文件已变化");
    const waits=process.platform==="win32"?[50,100,200,400]:[];
    for(let attempt=0;;attempt++){
      try{await fs.rename(actualTmp,destination);break;}
      catch(error){
        if(!["EPERM","EACCES","EBUSY"].includes((error as NodeJS.ErrnoException).code||"")||attempt>=waits.length)throw error;
        await new Promise(resolve=>setTimeout(resolve,waits[attempt]));
        const current=await fs.lstat(actualTmp,{bigint:true});
        if(!current.isFile()||current.dev!==sealed.dev||current.ino!==sealed.ino||current.size!==sealed.size||current.mtimeNs!==sealed.mtimeNs)throw Error("原子写入临时文件已变化");
      }
    }
  } catch (error) {
    if(created){
      actualTmp=await fs.realpath(actualTmp).catch(()=>actualTmp);
      const remaining=await fs.lstat(actualTmp,{bigint:true}).catch(()=>undefined);
      if(remaining?.isFile()&&remaining.dev===created.dev&&remaining.ino===created.ino)await fs.rm(actualTmp,{force:true}).catch(()=>{});
    }
    throw error;
  }
}
export class Store {
  data = structuredClone(defaults);
  private writing = false;
  private lastSaved?: string;
  private writeFault?: Error;
  private pending: StoreBatch[] = [];
  constructor(readonly root: string) {}
  async load(options: { accountsOnly?: boolean } = {}) {
    try {
      const content = await fs.readFile(path.join(this.root, "state.json"), "utf8");
      const raw = JSON.parse(content) as AppState;
      if (
        raw.version !== 1 ||
        !Array.isArray(raw.accounts) ||
        !Array.isArray(raw.jobs) ||
        !Array.isArray(raw.logs)
      )
        throw new Error("Unsupported state format");
      this.lastSaved = content;
      if (options.accountsOnly) {
        // The one-shot desktop sync must leave all jobs and settings intact.
        this.data = raw;
        return;
      }
      this.data = {
        ...raw,
        settings: {
          ...defaults.settings,
          ...raw.settings,
          desktop: { ...defaults.settings.desktop, ...raw.settings?.desktop },
        },
      };
      for (const j of this.data.jobs) {
        if (j.teamExecution) {
          j.teamExecution = migrateTeamState(j.teamExecution);
          recoverTeamState(j.teamExecution!, Date.now());
          recoverTeamBudget(j.teamExecution!);
          if (j.teamExecution!.budget?.entries.some(entry => entry.process === "exit_unknown"))
            j.teamExecution!.recoveryIssue ||= "Recovered budget admissions require confirmed process exit";
          if (j.teamExecution!.recoveryIssue) {
            j.recoveryRequired = true;
            if (!j.autoRecovery) scheduleRecovery(j, "process");
          }
        }
        if(!j.projectCwd&&j.schedule?.sourceCwd)j.projectCwd=j.schedule.sourceCwd;
        // Old batch-created workflows kept input checks on an unused field.
        // Restore the declared gate without inheriting or fabricating evidence.
        const legacy=(j as Job&{deliveryChecks?:unknown}).deliveryChecks;
        if(legacy!==undefined){
          if(!j.delivery){
            const parsed=deliveryChecksSchema.safeParse(legacy);
            if(!parsed.success)throw Error("旧版工作流验收条件无法读取，请检查状态文件");
            if(parsed.data.length)j.delivery={revision:1,checks:parsed.data,reports:[],...(j.state==="completed"&&!j.recoveryRequired&&(!j.existing||j.existing.phase==="managed")?{pendingCompletion:true,blockedCompletion:true}:{})};
          }
          delete (j as Job&{deliveryChecks?:unknown}).deliveryChecks;
        }

        for (const message of j.queuedMessages || []) message.id ||= randomUUID();
        if(j.resumeAfterShutdown&&(j.stopIntent||["completed","cancelled"].includes(j.state)))j.resumeAfterShutdown=undefined;
        if (j.completionPending) {
          if (!j.completion) throw Error("完成回执缺少结果身份，请检查状态文件");
          j.recoveryRequired = true;
          j.state = "needs_attention";
          j.lastError = "本轮已确认完成，正在核查原进程并恢复结果收尾；不会重复执行本轮";
          if (!j.autoRecovery) scheduleRecovery(j,"process");
        } else if (j.delivery?.pendingCompletion) {
          // This marker is saved only after the worker has positively closed.
          // Resume read-only verification rather than sending another model turn.
          j.state = j.stopIntent === "cancel" ? "cancelled" : j.stopIntent === "pause" ? "paused" : "needs_attention";
          j.recoveryRequired = false;
          j.autoRecovery = undefined;
          j.delivery.blockedCompletion = true;
          j.lastError = "交付验收中断，正在重新检查产物";
        } else if(j.resumeAfterShutdown&&!j.stopIntent){
          j.recoveryRequired=true;j.state="needs_attention";j.lastError="服务退出中断，正在核查原进程后自动继续";
          if(!j.autoRecovery)scheduleRecovery(j,"process");
        } else if (j.existing && j.existing.phase !== "managed") {
          if (!["completed", "cancelled"].includes(j.state)) {
            j.state = "needs_attention";
            j.lastError =
              "已有会话接入需要恢复检查；原窗口可能仍在运行。选择继续监控或完成交接。";
          }
        } else if (
          ["running", "preparing", "pausing", "rotating"].includes(j.state) ||
          j.recoveryRequired
        ) {
          // Old versions did not persist stop intent. Treat an old 'pausing'
          // state conservatively; a crash must never undo a user's Stop click.
          if (j.state === "pausing") j.stopIntent ||= "pause";
          j.recoveryRequired = true;
          j.state = "needs_attention";
          j.lastError = "上次进程意外退出，正在自动核验并恢复原会话。";
          if (!j.autoRecovery) scheduleRecovery(j, "process");
        }
      }
    } catch (error: any) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  save(): Promise<void> {
    if (this.writeFault) return Promise.reject(this.writeFault);
    const content = JSON.stringify(this.data, null, 2);
    return new Promise<void>((resolve, reject) => {
      const last = this.pending.at(-1);
      if (last && !last.team) { last.content = content; last.waiters.push({resolve, reject}); }
      else this.pending.push({content, waiters: [{resolve, reject}]});
      if (!this.writing) void this.flush();
    });
  }
  /** Team fields stay committed-only in live memory, including while an IO error is pending. */
  saveTeam(job: Job, state: TeamExecutionState, goal?: GoalCompletionClaimsState): Promise<void> {
    if (this.writeFault) return Promise.reject(this.writeFault);
    const team = {job, state: structuredClone(state), goal: goal && structuredClone(goal)};
    return new Promise<void>((resolve, reject) => {
      this.pending.push({team, waiters: [{resolve, reject}]});
      if (!this.writing) void this.flush();
    });
  }
  get writeBlocked() { return !!this.writeFault; }
  /** Caller must first prove the old process owners idle; no speculative replay. */
  async resumeWrites(): Promise<void> {
    if (!this.writeFault) return;
    // All rejected callers must finish their nested rollback microtasks before
    // another transaction can snapshot any worker-owned tentative fields.
    await new Promise<void>(resolve => setImmediate(resolve));
    if (this.writing || this.pending.length) throw Error("State write queue has not drained");
    const persisted = await fs.readFile(path.join(this.root, "state.json"), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined; throw error;
    });
    if (persisted !== this.lastSaved) throw Error("Durable state changed after a failed write; reload before resuming");
    this.writeFault = undefined;
  }
  private batchContent(batch: StoreBatch): string {
    // An ordinary save captured before a graph commit must not overwrite that
    // commit later. Rebase only the two service-owned fields at flush time.
    if (!batch.team && !this.data.jobs.some(job => job.teamExecution || job.goalCompletion)) return batch.content!;
    const snapshot = batch.team ? structuredClone(this.data) : JSON.parse(batch.content!) as AppState;
    const live = new Map(this.data.jobs.map(job => [job.id, job]));
    for (const row of snapshot.jobs) {
      const current = live.get(row.id);
      if (!current) continue;
      row.teamExecution = current.teamExecution;
      row.goalCompletion = current.goalCompletion;
      if (current.teamExecution) {
        row.subagentTeam = current.subagentTeam; row.agents = current.agents;
        row.contextContinuation = current.contextContinuation;
      }
    }
    if (batch.team) {
      if (live.get(batch.team.job.id) !== batch.team.job) throw Error("Team owner changed before durable commit");
      const row = snapshot.jobs.find(job => job.id === batch.team!.job.id)!;
      row.teamExecution = batch.team.state; row.goalCompletion = batch.team.goal;
    }
    return JSON.stringify(snapshot, null, 2);
  }
  /** Latch writes only when a failed write can involve staged team/goal state or team-owned histories. */
  private teamFailStop(failed: StoreBatch): boolean {
    return !!failed.team || this.pending.some(batch => batch.team) ||
      this.data.jobs.some(job => job.teamExecution || job.goalCompletion);
  }
  private async flush() {
    this.writing = true;
    try {
      while (this.pending.length) {
        const batch = this.pending.shift()!;
        try {
          const content = this.batchContent(batch);
          if (this.lastSaved !== undefined) await atomicWrite(path.join(this.root, "state.previous.json"), this.lastSaved);
          await atomicWrite(path.join(this.root, "state.json"), content);
          this.lastSaved = content;
          if (batch.team) {
            batch.team.job.teamExecution = batch.team.state;
            batch.team.job.goalCompletion = batch.team.goal;
          }
          batch.waiters.forEach((w) => w.resolve());
        } catch (error) {
          if (!this.teamFailStop(batch)) {
            // Ordinary state without team-managed history keeps the original
            // contract: only this batch fails and later saves retry normally.
            batch.waiters.forEach((w) => w.reject(error));
            continue;
          }
          this.writeFault = error instanceof Error ? error : Error(String(error));
          batch.waiters.forEach((w) => w.reject(error));
          // Fail-stop prevents any queued save from persisting a failed
          // message/context/command draft while its caller is still unwinding.
          for (const queued of this.pending.splice(0)) queued.waiters.forEach(waiter => waiter.reject(this.writeFault));
          break;
        }
        // Let callers handle a failed write before the next batch captures live fields.
        await Promise.resolve();
      }
    } finally {
      this.writing = false;
    }
  }
  jobHome(id: string,index?:ReadonlyMap<string,Job>) {
    const homeId = (index?index.get(id):this.data.jobs.find((job) => job.id === id))?.runtimeHomeId;
    if (homeId && !/^[a-f0-9-]{36}$/i.test(homeId))
      throw new Error("会话运行目录标识无效");
    return path.join(this.root, "runtime", "jobs", homeId || id);
  }
  profileHome(id: string) {
    return path.join(this.root, "runtime", "accounts", id);
  }
}
