import { EventEmitter } from "node:events";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { JsonLines } from "./json-lines";
import { spawnWindowsDomain, releaseWindowsDomain, type DomainChild } from "./windows-domain";
import { terminateTree } from "./process";
import { RecoveryError } from "./auto-recovery";
import { Rpc } from "./rpc";
import { RpcError } from "./rpc";
import {resolveAntigravityCli} from "./antigravity-cli";
import { cockpitAntigravityEnvironment } from "./antigravity-profile";
import { ProcessSafetyError } from "./process-safety-error";
import { redact } from "./redact";
import { runtimeNetworkEnvironment } from "./runtime-network";

type Message = { id?: string | number; method?: string; params?: any; result?: any; error?: any };

/** JSON-RPC 2.0 transport for the native Antigravity CLI's ACP stdio protocol. */
export class GeminiRpc extends EventEmitter {
  private seq = 1;
  private pending = new Map<string | number, { resolve(v: any): void; reject(e: Error): void; timer: NodeJS.Timeout }>();
  private dead = false;
  private closing = false;
  private closed?: Promise<void>;
  private constructor(readonly child: ChildProcessWithoutNullStreams, private home: string, private nonce: string) {
    super();
    const lines = new JsonLines();
    child.stdout.on("data", (chunk: Buffer) => {
      try { lines.push(chunk, line => this.receive(JSON.parse(line))); }
      catch (e) { this.fail(e instanceof Error ? e : new Error(String(e))); }
    });
    child.stderr.on("data", chunk => this.emit("diagnostic", redact(chunk.toString())));
    child.once("error", e => this.fail(e));
    child.once("close", code => this.fail(new RecoveryError(`Gemini ACP exited (${code})`)));
    child.stdout.once("end", () => this.fail(new RecoveryError("Gemini ACP output closed")));
    for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on("error", e => this.fail(new RecoveryError(`Gemini ACP stream failed: ${e.message}`)));
  }
  private receive(msg: Message) {
    if (!msg || typeof msg !== "object") return;
    if (msg.id !== undefined && !msg.method) {
      const p = this.pending.get(msg.id);
      if (p) { clearTimeout(p.timer); this.pending.delete(msg.id); msg.error ? p.reject(new RpcError(msg.error)) : p.resolve(msg.result); }
    } else if (msg.id !== undefined) this.emit("request", msg);
    else if (msg.method) { this.emit("notification", msg); this.emit(msg.method, msg.params); }
  }
  private fail(error: Error) {
    if (!this.dead) { this.dead = true; for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error); } this.pending.clear(); if (!this.closing) this.emit("disconnected", error); }
  }
  static async assertHomeIdle(home: string) {
    await Rpc.assertHomeIdle(home);
  }
  static async open(cli: string, home: string, args: string[]): Promise<GeminiRpc> {
    await GeminiRpc.assertHomeIdle(home);
    await fs.mkdir(home, { recursive: true, mode: 0o700 });
    const nonce = randomUUID();
    const resolved = await resolveAntigravityCli(cli);
    const child = await spawnGemini(resolved.executable, [...resolved.prefix, ...args], home, nonce);
    const rpc = new GeminiRpc(child, home, nonce);
    if (child.pid && !(child as DomainChild).relayDomain) await fs.writeFile(path.join(home, "relay-owner.json"), JSON.stringify({ pid: child.pid, nonce }), { mode: 0o600 });
    return rpc;
  }
  send(message: Message) {
    if (this.dead || this.child.stdin.destroyed) throw new RecoveryError("Gemini ACP connection closed");
    if (this.child.stdin.writableLength > 2 * 1024 * 1024) throw new Error("Gemini ACP input is busy");
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }
  call(method: string, params: unknown = {}, timeoutMs = 30000): Promise<any> {
    if (this.pending.size > 127) return Promise.reject(Error("Too many pending Gemini ACP requests"));
    return new Promise((resolve, reject) => {
      const id = this.seq++, timer = setTimeout(() => { this.pending.delete(id); reject(new RecoveryError(`Gemini ACP timeout: ${method}`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.send({ id, method, params }); } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }
  notify(method: string, params: unknown) { this.send({ method, params }); }
  respond(id: number | string, result: unknown) { this.send({ id, result }); }
  reject(id: number | string, message: string) { this.send({ id, error: { code: -32603, message } }); }
  close() {
    if (!this.closed) this.closed = (async () => {
      this.closing = true;
      try { await terminateTree(this.child); }
      catch (error) { throw new ProcessSafetyError("Gemini process tree could not be confirmed stopped", error); }
      const domain = (this.child as DomainChild).relayDomain;
      if (domain) await releaseWindowsDomain(domain.owner.home, domain.owner.nonce);
      else try { const marker = path.join(this.home, "relay-owner.json"), owner = JSON.parse(await fs.readFile(marker, "utf8")); if (owner.nonce === this.nonce) await fs.rm(marker, { force: true }); } catch (e: any) { if (e.code !== "ENOENT") throw e; }
      this.fail(Error("Gemini ACP closed"));
    })().catch(e => { this.closed = undefined; throw e; });
    return this.closed;
  }
}

async function spawnGemini(exe: string, args: string[], home: string, nonce: string) {
  const env = await runtimeNetworkEnvironment(cockpitAntigravityEnvironment(home), "https://antigravity.google/");
  if (process.platform === "win32") return spawnWindowsDomain(exe, args, home, env, nonce);
  return spawn(exe, args, { env, cwd: home, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
}
