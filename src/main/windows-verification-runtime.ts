import { promises as fs } from "node:fs";
import path from "node:path";
import { atomicWrite } from "../core/store";
import { spawnWindowsDomain, stopWindowsDomain, releaseWindowsDomain, inspectWindowsDomain } from "../core/windows-domain";
import type { VerificationRecipeInput } from "../shared/windows-verification";
import { verificationWorkerExitSchema, type VerificationWorkerExit } from "./windows-verification-protocol";

export interface VerificationLaunch {
  id: string; home: string; recipe: VerificationRecipeInput; executableSha256: string;
  stdout: (data: Buffer) => void; stderr: (data: Buffer) => void;
}
export interface VerificationRuntimeHandle {
  completed: Promise<VerificationWorkerExit>;
  stop(): Promise<void>;
  release(): Promise<void>;
}
/** Injection exists only at the service constructor; it is never available in IPC. */
export interface VerificationTestAdapter {
  launch(input: VerificationLaunch): Promise<VerificationRuntimeHandle>;
  recover(input: {id: string; home: string}): Promise<void>;
  /** Read/attest a recorded domain. An idle result must come from native ownership checks. */
  inspect?(input: {id: string; home: string}): Promise<"idle" | "active">;
}
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export class NativeVerificationRuntime implements VerificationTestAdapter {
  constructor(private worker = path.join(__dirname, "windows-verification-worker.cjs")) {}
  private available() { if (process.platform !== "win32") throw Error("真实验收执行仅支持 Windows"); }
  async launch(input: VerificationLaunch): Promise<VerificationRuntimeHandle> {
    this.available();
    if (!(await fs.stat(this.worker)).isFile()) throw Error("验收执行组件缺失，请重新安装完整程序包");
    const request = path.join(input.home, "verification-request.json");
    await atomicWrite(request, JSON.stringify({version: 1, id: input.id, executable: input.recipe.executable,
      args: input.recipe.args, cwd: input.recipe.cwd, executableSha256: input.executableSha256}));
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
    delete env.NODE_OPTIONS; delete env.NODE_EXTRA_CA_CERTS; delete env.OPENAI_API_KEY; delete env.CODEX_HOME;
    const child = await spawnWindowsDomain(process.execPath, [this.worker, request], input.home, env, input.id);
    child.stdin.end();
    child.stdout.on("data", input.stdout); child.stderr.on("data", input.stderr);
    let failure: Error | undefined;
    child.on("error", error => { failure = error; });
    const closed = new Promise<{code: number | null; signal: string | null}>(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) resolve({code: child.exitCode, signal: child.signalCode});
      else child.once("close", (code, signal) => resolve({code, signal}));
    });
    const completed = closed.then(async ({code, signal}) => {
      if (failure) throw failure;
      if (code !== 0 || signal) throw Error(`验收执行组件异常退出 (${code ?? signal ?? "unknown"})`);
      const result = verificationWorkerExitSchema.parse(JSON.parse(await fs.readFile(path.join(input.home, "verification-exit.json"), "utf8")));
      if (result.id !== input.id) throw Error("验收进程回执不匹配");
      return result;
    });
    // Cancellation kills the wrapper as well; its completion promise is observed
    // here while the coordinator waits for an attested empty process domain.
    void completed.catch(() => {});
    return { completed, release: async () => { await releaseWindowsDomain(input.home, input.id); },
      stop: async () => {
        const deadline = Date.now() + 5000;
        for (;;) {
          try { await stopWindowsDomain(input.home, input.id); break; }
          catch (error) { if (Date.now() >= deadline) throw error; await pause(50); }
        }
        await Promise.race([closed, pause(5000).then(() => { throw Error("验收进程尚未确认停止"); })]);
      } };
  }
  async inspect(input: {id: string; home: string}): Promise<"idle" | "active"> {
    this.available();
    // With a current owner we can inspect without changing ownership. An older
    // per-run receipt can outlive that owner: release performs the same native
    // identity/job check and refuses to release any nonempty domain.
    let owner: {nonce?: string} | undefined;
    try { owner = JSON.parse(await fs.readFile(path.join(input.home, "relay-owner.json"), "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    if (owner?.nonce === input.id) {
      const view = await inspectWindowsDomain(input.home, input.id);
      return view.active === 0 ? "idle" : "active";
    }
    await releaseWindowsDomain(input.home, input.id);
    return "idle";
  }
  async recover(input: {id: string; home: string}) {
    this.available();
    try { await fs.stat(input.home); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    const receipt = path.join(input.home, `relay-domain-${input.id}.json`);
    try { await fs.stat(receipt); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      try { await fs.stat(path.join(input.home, "relay-owner.json")); }
      catch (ownerError) { if ((ownerError as NodeJS.ErrnoException).code === "ENOENT") return; throw ownerError; }
      throw Error("验收进程归属回执缺失，不能确认安全停止。原证据已保留。");
    }
    await stopWindowsDomain(input.home, input.id);
    await releaseWindowsDomain(input.home, input.id);
  }
}
