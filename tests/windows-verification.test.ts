import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { WindowsVerification, VerificationOutputAccumulator, verificationRecordDigest } from "../src/main/windows-verification";
import { atomicWrite } from "../src/core/store";
import type { VerificationTestAdapter, VerificationLaunch, VerificationRuntimeHandle } from "../src/main/windows-verification-runtime";
import type { VerificationWorkerExit } from "../src/main/windows-verification-protocol";
import { verificationRecipeInputSchema, verificationOutput, type VerificationRecord, type VerificationRecipeInput } from "../src/shared/windows-verification";

class ControlledRuntime implements VerificationTestAdapter {
  calls: VerificationLaunch[] = []; stopped = 0; released = 0; recovered = 0;
  stopFails = false; releaseFails = false; recoverFails = false;
  domainState: "idle" | "active" = "active";
  recoveryInputs: {id: string; home: string}[] = [];
  async inspect() { return this.domainState; }
  pending = new Map<string, {resolve: (value: VerificationWorkerExit) => void; reject: (error: Error) => void}>();
  launchGate?: Promise<void>;
  async launch(input: VerificationLaunch): Promise<VerificationRuntimeHandle> {
    this.calls.push(input); await this.launchGate;
    const completed = new Promise<VerificationWorkerExit>((resolve, reject) => { this.pending.set(input.id, {resolve, reject}); });
    return {completed, stop: async () => {
      this.stopped++; if (this.stopFails) throw Error("cannot attest empty domain");
      this.finish(input.id, null, "SIGTERM");
    }, release: async () => { this.released++; if (this.releaseFails) throw Error("owned descendants remain"); }};
  }
  finish(id: string, exitCode: number | null, signal: string | null = null) {
    const pending = this.pending.get(id); if (!pending) throw Error("no runtime pending");
    pending.resolve({version: 1, id, exitCode, signal});
  }
  async recover(input: {id: string; home: string}) { this.recoveryInputs.push(input); this.recovered++; if (this.recoverFails) throw Error("ownership mismatch"); this.domainState = "idle"; }
}
let root: string, workspace: string, executable: string, runtime: ControlledRuntime, service: WindowsVerification;
let recipe: VerificationRecipeInput;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-verification-"));
  workspace = path.join(root, "project"); await fs.mkdir(workspace);
  executable = path.join(root, "runner.exe"); await fs.writeFile(executable, "controlled executable v1");
  await fs.writeFile(path.join(workspace, "source.txt"), "source v1");
  recipe = {name: "Unit checks", executable, args: ["--check", "a & b", "", "日本語"], cwd: workspace, expectedExitCode: 0, timeoutMs: 10000, sourcePaths: ["source.txt"]};
  runtime = new ControlledRuntime(); service = new WindowsVerification({root, testAdapter: runtime});
});
afterEach(async () => {
  runtime.stopFails = false; runtime.releaseFails = false; runtime.recoverFails = false;
  await service.shutdown().catch(() => {});
  await fs.rm(root, {recursive: true, force: true}); vi.restoreAllMocks();
});
async function start(target = service, data: unknown = {recipe}) {
  const preview = await target.preview(data); const record = await target.start({previewId: preview.id, fingerprint: preview.fingerprint});
  await vi.waitFor(async () => { expect((await target.detail(record.id)).status).toBe("running"); }, {timeout: 10000});
  return {preview, record};
}
async function final(id: string, target = service) {
  await vi.waitFor(async () => { expect(["passed", "failed", "timedOut", "cancelled", "interrupted", "recoveryRequired"]).toContain((await target.detail(id)).status); }, {timeout: 10000});
  return target.detail(id);
}
async function pass() { const result = await start(); runtime.finish(result.record.id, 0); return final(result.record.id); }

describe("real Windows verification admission and evidence", () => {
  it("rejects production execution on a non-Windows host without explicit test injection", async () => {
    if (process.platform === "win32") return;
    await expect(new WindowsVerification({root}).load()).rejects.toThrow("仅支持 Windows");
  });
  it("rejects shell/environment additions, invalid arguments, unbounded timeouts and traversal", () => {
    for (const patch of [{shell: true}, {env: {TOKEN: "secret"}}, {timeoutMs: 0}, {timeoutMs: 3600001}, {args: ["x\0y"]},
      {sourcePaths: ["../secret"]}, {sourcePaths: ["a:stream"]}, {sourcePaths: [".git/config"]}, {sourcePaths: ["CON.txt"]}])
      expect(verificationRecipeInputSchema.safeParse({...recipe, ...patch}).success).toBe(false);
  });
  it("previews exact structured arguments and actual file digests without starting any process", async () => {
    const preview = await service.preview({recipe});
    expect(runtime.calls).toHaveLength(0); expect(preview.recipe.args).toEqual(recipe.args);
    expect(preview.executableSha256).toBe(createHash("sha256").update("controlled executable v1").digest("hex"));
    expect(preview.source.files).toEqual([{path: "source.txt", bytes: 9, sha256: createHash("sha256").update("source v1").digest("hex")}]);
    expect((await service.read()).runs).toHaveLength(0);
  });
  it("blocks changed source or executable at admission, including duplicate source aliases", async () => {
    const first = await service.preview({recipe}); await fs.writeFile(path.join(workspace, "source.txt"), "source v2");
    await expect(service.start({previewId: first.id, fingerprint: first.fingerprint})).rejects.toThrow("已变化");
    const second = await service.preview({recipe}); await fs.writeFile(executable, "executable v2");
    await expect(service.start({previewId: second.id, fingerprint: second.fingerprint})).rejects.toThrow("已变化");
    await expect(service.preview({recipe: {...recipe, sourcePaths: ["source.txt", "SOURCE.txt"]}})).rejects.toThrow();
    expect(runtime.calls).toHaveLength(0);
  });
  it("blocks symlinks outside the project, device and ADS executable paths and non-executables", async () => {
    const external = path.join(root, "outside"); await fs.mkdir(external); await fs.writeFile(path.join(external, "private.txt"), "private");
    await fs.symlink(external, path.join(workspace, "linked"), process.platform === "win32" ? "junction" : "dir");
    await expect(service.preview({recipe: {...recipe, sourcePaths: ["linked/private.txt"]}})).rejects.toThrow("超出项目");
    await expect(service.preview({recipe: {...recipe, executable: "C:\\folder\\run.exe:secret"}})).rejects.toThrow("数据流");
    await expect(service.preview({recipe: {...recipe, executable: "\\\\.\\pipe\\command.exe"}})).rejects.toThrow("设备");
    await expect(service.preview({recipe: {...recipe, executable: path.join(root, "run.cmd")}})).rejects.toThrow(".exe");
  });
  it("records output, exact outcome and source fingerprint durably without human acceptance", async () => {
    const {record} = await start(); const call = runtime.calls[0];
    call.stdout(Buffer.from("tests pass\n")); call.stderr(Buffer.from("warning\n")); runtime.finish(record.id, 0);
    const result = await final(record.id);
    expect(result).toMatchObject({status: "passed", exitCode: 0, signal: null, timedOut: false, cancelled: false, outputComplete: true, sourceAfter: {status: "current"}});
    expect(verificationOutput(result.stdout)).toBe("tests pass\n"); expect(result.evidenceSha256).toBe(verificationRecordDigest(result));
    const exported = await service.exportEvidence({id: result.id, evidenceSha256: result.evidenceSha256});
    expect(JSON.parse(exported.content)).toMatchObject({humanAcceptance: false, record: {recipe: {args: recipe.args, cwd: workspace}}});
    expect(exported.sha256).toBe(createHash("sha256").update(exported.content).digest("hex"));
    const reopened = new WindowsVerification({root, testAdapter: new ControlledRuntime()});
    expect(await reopened.detail(record.id)).toEqual(result);
  });
  it("supports expected nonzero exit codes and preserves actual mismatched exit evidence", async () => {
    const a = await start(service, {recipe: {...recipe, expectedExitCode: 7}}); runtime.finish(a.record.id, 7);
    expect((await final(a.record.id)).status).toBe("passed");
    const b = await start(); runtime.finish(b.record.id, 5);
    expect(await final(b.record.id)).toMatchObject({status: "failed", exitCode: 5});
  });
  it("does not confuse wrapper failure or wrong receipt identity with an expected exit", async () => {
    const {record} = await start(service, {recipe: {...recipe, expectedExitCode: 90}});
    runtime.pending.get(record.id)!.reject(Error("wrapper failed 90"));
    expect(await final(record.id)).toMatchObject({status: "failed", exitCode: null, issue: "wrapper failed 90"});
    const next = await start(); runtime.pending.get(next.record.id)!.resolve({version: 1, id: randomUUID(), exitCode: 0, signal: null});
    expect(await final(next.record.id)).toMatchObject({status: "failed", issue: "验收进程回执不匹配"});
  });
  it("deduplicates retrying the same preview across completion and a service restart", async () => {
    const {preview, record} = await start();
    expect((await service.start({previewId: preview.id, fingerprint: preview.fingerprint})).id).toBe(record.id);
    runtime.finish(record.id, 0); await final(record.id);
    const reopenedRuntime = new ControlledRuntime(), reopened = new WindowsVerification({root, testAdapter: reopenedRuntime});
    expect((await reopened.start({previewId: preview.id, fingerprint: preview.fingerprint})).id).toBe(record.id);
    expect(runtime.calls).toHaveLength(1); expect(reopenedRuntime.calls).toHaveLength(0);
  });
  it("requires fresh explicit previews after expiration and never runs a second recipe concurrently", async () => {
    let now = 1000; service = new WindowsVerification({root, testAdapter: runtime, now: () => now});
    const expired = await service.preview({recipe}); now += 10 * 60 * 1000;
    await expect(service.start({previewId: expired.id, fingerprint: expired.fingerprint})).rejects.toThrow("过期");
    const first = await start(); const next = await service.preview({recipe});
    await expect(service.start({previewId: next.id, fingerprint: next.fingerprint})).rejects.toThrow("已有验收");
    runtime.finish(first.record.id, 0); await final(first.record.id);
  });
  it("marks changed source evidence stale without rewriting the sealed record", async () => {
    const record = await pass(), before = await fs.readFile(path.join(root, "windows-verification", "runs", `${record.id}.json`), "utf8");
    await fs.writeFile(path.join(workspace, "source.txt"), "updated source");
    expect(await service.compare(record.id)).toMatchObject({status: "changed", changedPaths: ["source.txt"]});
    expect(await fs.readFile(path.join(root, "windows-verification", "runs", `${record.id}.json`), "utf8")).toBe(before);
  });
  it("captures source changes during execution and distinguishes untracked from current", async () => {
    const {record} = await start(); await fs.writeFile(path.join(workspace, "source.txt"), "changed by test"); runtime.finish(record.id, 0);
    expect(await final(record.id)).toMatchObject({status: "passed", sourceAfter: {status: "changed"}});
    const empty = await start(service, {recipe: {...recipe, sourcePaths: []}}); runtime.finish(empty.record.id, 0);
    expect(await final(empty.record.id)).toMatchObject({sourceAfter: {status: "untracked"}});
    expect((await service.compare(empty.record.id)).status).toBe("untracked");
  });
  it("stores bounded head/tail output with a digest of all observed bytes", () => {
    const out = new VerificationOutputAccumulator(); const a = Buffer.alloc(80000, "A"), b = Buffer.from("TAIL"); out.add(a); out.add(b);
    const view = out.view(); expect(view.bytes).toBe(80004); expect(view.head.length).toBe(32768); expect(view.tail.length).toBe(32768);
    expect(view.tail.endsWith("TAIL")).toBe(true); expect(view.truncated).toBe(true);
    expect(view.sha256).toBe(createHash("sha256").update(a).update(b).digest("hex"));
  });
  it("requires valid WorkItem binding at both preview and launch and can report it stale", async () => {
    let valid = true; const check = vi.fn(async () => { if (!valid) throw Error("stale proposal"); });
    service = new WindowsVerification({root, testAdapter: runtime, validateAssociation: check});
    const association = {workId: randomUUID(), runId: randomUUID(), sourceFingerprint: "a".repeat(64)};
    const preview = await service.preview({recipe, association}); valid = false;
    await expect(service.start({previewId: preview.id, fingerprint: preview.fingerprint})).rejects.toThrow("stale proposal");
    valid = true; const launched = await start(service, {recipe, association}); runtime.finish(launched.record.id, 0); await final(launched.record.id);
    expect((await service.read({workId: association.workId})).runs).toHaveLength(1);
    expect((await service.read({workId: randomUUID()})).runs).toHaveLength(0);
    valid = false; expect(await service.compare(launched.record.id)).toMatchObject({status: "changed", associationCurrent: false});
    expect(check.mock.calls.length).toBeGreaterThanOrEqual(5);
  });
  it("does not permit linked launches when no association validator is connected", async () => {
    await expect(service.preview({recipe, association: {workId: randomUUID()}})).rejects.toThrow("尚未接入");
  });
});

describe("cancellation, interruption and disk recovery", () => {
  it("cancels only its owned runtime and releases it before final evidence", async () => {
    const {record} = await start(); await service.cancel(record.id);
    expect(await final(record.id)).toMatchObject({status: "cancelled", cancelled: true, timedOut: false});
    expect(runtime.stopped).toBe(1); expect(runtime.released).toBe(1);
  });
  it("honors a cancellation requested while the runtime is still launching", async () => {
    let unblock!: () => void; runtime.launchGate = new Promise<void>(resolve => { unblock = resolve; });
    const preview = await service.preview({recipe}); const record = await service.start({previewId: preview.id, fingerprint: preview.fingerprint});
    await service.cancel(record.id); unblock();
    expect(await final(record.id)).toMatchObject({status: "cancelled", cancelled: true});
    expect(runtime.stopped).toBe(1);
  });
  it("records timeout separately from voluntary cancellation and stops the process", async () => {
    const {record} = await start(service, {recipe: {...recipe, timeoutMs: 1000}});
    await vi.waitFor(async () => { expect((await service.detail(record.id)).status).toBe("timedOut"); }, {timeout: 2500});
    expect(await service.detail(record.id)).toMatchObject({timedOut: true, cancelled: false}); expect(runtime.stopped).toBe(1);
  });
  it("blocks new execution until uncertain ownership is explicitly recovered", async () => {
    const {record} = await start(); runtime.releaseFails = true; runtime.finish(record.id, 0);
    expect((await final(record.id)).status).toBe("recoveryRequired");
    const preview = await service.preview({recipe});
    await expect(service.start({previewId: preview.id, fingerprint: preview.fingerprint})).rejects.toThrow("恢复");
    runtime.recoverFails = true; await expect(service.recover(record.id)).rejects.toThrow("ownership");
    runtime.recoverFails = false; runtime.releaseFails = false;
    expect(await service.recover(record.id)).toMatchObject({status: "interrupted", outputComplete: false});
    expect(runtime.calls).toHaveLength(1);
  });
  it("retries a failed owned stop without starting a new program", async () => {
    const {record} = await start(); runtime.stopFails = true; await service.cancel(record.id);
    expect((await service.detail(record.id)).status).toBe("recoveryRequired");
    runtime.stopFails = false; await service.recover(record.id);
    expect((await final(record.id)).status).toBe("cancelled"); expect(runtime.calls).toHaveLength(1); expect(runtime.stopped).toBe(2);
  });
  it("reopens in-progress records as recovery-required, preserving logs and never replaying", async () => {
    const {record} = await start(); runtime.calls[0].stdout(Buffer.from("partial\n"));
    await vi.waitFor(async () => { const value = JSON.parse(await fs.readFile(path.join(root, "windows-verification", "runs", `${record.id}.json`), "utf8")); expect(value.stdout.bytes).toBe(8); }, {timeout: 2000});
    const otherRuntime = new ControlledRuntime(), reopened = new WindowsVerification({root, testAdapter: otherRuntime});
    expect(await reopened.detail(record.id)).toMatchObject({status: "recoveryRequired", outputComplete: false, stdout: {head: "partial\n"}});
    expect(otherRuntime.calls).toHaveLength(0); expect(otherRuntime.recovered).toBe(0);
    expect(await reopened.recover(record.id)).toMatchObject({status: "interrupted", outputComplete: false});
    expect(otherRuntime.recovered).toBe(1);
  });
  it("never launches when durable admission fails and leaves a retryable preview", async () => {
    let fail = true; service = new WindowsVerification({root, testAdapter: runtime, write: async (file, data) => { if (fail && file.includes(path.sep + "runs" + path.sep)) throw Error("disk full"); await atomicWrite(file, data); }});
    const preview = await service.preview({recipe}); await expect(service.start({previewId: preview.id, fingerprint: preview.fingerprint})).rejects.toThrow("disk full");
    expect(runtime.calls).toHaveLength(0); fail = false;
    const record = await service.start({previewId: preview.id, fingerprint: preview.fingerprint});
    await vi.waitFor(() => expect(runtime.pending.has(record.id)).toBe(true)); runtime.finish(record.id, 0); await final(record.id);
  });
  it("never reports a persisted pass if final evidence could not be saved", async () => {
    let fail = false; service = new WindowsVerification({root, testAdapter: runtime, write: async (file, data) => { if (fail) throw Error("disk full"); await atomicWrite(file, data); }});
    const {record} = await start(); fail = true; runtime.finish(record.id, 0);
    expect(await final(record.id)).toMatchObject({status: "recoveryRequired", outputComplete: false});
    await expect(service.exportEvidence({id: record.id, evidenceSha256: "a".repeat(64)})).rejects.toThrow();
    fail = false; expect(await service.recover(record.id)).toMatchObject({status: "interrupted"});
  });
  it("detects tampered evidence and preserves malformed originals", async () => {
    const record = await pass(), file = path.join(root, "windows-verification", "runs", `${record.id}.json`);
    const tampered = {...record, exitCode: 123}; await fs.writeFile(file, JSON.stringify(tampered));
    const reopened = new WindowsVerification({root, testAdapter: new ControlledRuntime()});
    expect((await reopened.read()).runs[0].integrity).toBe("invalid");
    await expect(reopened.exportEvidence({id: record.id, evidenceSha256: record.evidenceSha256})).rejects.toThrow("完整性");
    expect(JSON.parse(await fs.readFile(file, "utf8")).exitCode).toBe(123);
    await fs.writeFile(path.join(root, "windows-verification", "recipes.json"), "bad JSON");
    const malformed = new WindowsVerification({root, testAdapter: new ControlledRuntime()});
    expect((await malformed.read()).issues.some(issue => issue.includes("配方"))).toBe(true);
    expect(await fs.readFile(path.join(root, "windows-verification", "recipes.json"), "utf8")).toBe("bad JSON");
  });
  it("preserves saved recipes across restart and rejects stale writes without poisoning the queue", async () => {
    const saved = await service.saveRecipe({revision: 0, recipe});
    await expect(service.saveRecipe({revision: 0, recipe})).rejects.toThrow("已变化");
    const changed = await service.saveRecipe({revision: saved.revision, id: saved.recipes[0].id, recipe: {...recipe, name: "Updated"}});
    expect((await new WindowsVerification({root, testAdapter: new ControlledRuntime()}).read()).recipes).toEqual(changed);
    const removed = await service.removeRecipe({revision: changed.revision, id: changed.recipes[0].id}); expect(removed.recipes).toHaveLength(0);
  });
  it("generates an explicit failure repair prompt from exact evidence without dispatching work", async () => {
    const {record} = await start(); runtime.calls[0].stderr(Buffer.from("expected 2, got 3")); runtime.finish(record.id, 1);
    const ended = await final(record.id); const text = await service.repair({id: record.id, evidenceSha256: ended.evidenceSha256});
    expect(text).toContain("expected 2, got 3"); expect(text).toContain(JSON.stringify(recipe.args)); expect(text).toContain("不会自动发送");
    expect(runtime.calls).toHaveLength(1);
    const okay = await pass(); await expect(service.repair({id: okay.id, evidenceSha256: okay.evidenceSha256})).rejects.toThrow("只有失败");
  });
  it("isolates observer errors and stops active work during shutdown without replay", async () => {
    service = new WindowsVerification({root, testAdapter: runtime, changed: () => { throw Error("UI disconnected"); }});
    const {record} = await start(); await service.shutdown();
    expect(await service.detail(record.id)).toMatchObject({status: "interrupted", cancelled: false}); expect(runtime.calls).toHaveLength(1);
    await expect(service.preview({recipe})).rejects.toThrow("关闭");
  });
});

it("runs an actual local fixture through an injected non-native adapter with literal arguments and cwd", async () => {
  const fixtureExe = path.join(root, "fixture-node.exe");
  try { await fs.link(process.execPath, fixtureExe); } catch { await fs.copyFile(process.execPath, fixtureExe); }
  const fixture = path.join(workspace, "fixture.cjs");
  await fs.writeFile(fixture, 'process.stdout.write(JSON.stringify({cwd:process.cwd(),args:process.argv.slice(2)}));process.stderr.write("fixture-error");process.exitCode=9;');
  const adapter: VerificationTestAdapter = {recover: async () => {}, launch: async input => {
    const child = spawn(input.recipe.executable, input.recipe.args, {cwd: input.recipe.cwd, shell: false, stdio: ["ignore", "pipe", "pipe"]});
    child.stdout.on("data", input.stdout); child.stderr.on("data", input.stderr);
    const completed = new Promise<VerificationWorkerExit>((resolve, reject) => { child.once("error", reject); child.once("close", (exitCode, signal) => resolve({version: 1, id: input.id, exitCode, signal})); });
    return {completed, stop: async () => { child.kill("SIGTERM"); await completed; }, release: async () => {}};
  }};
  service = new WindowsVerification({root, testAdapter: adapter});
  const preview = await service.preview({recipe: {...recipe, executable: fixtureExe, args: [fixture, "literal & value", "", "日本語"], expectedExitCode: 9}});
  const record = await service.start({previewId: preview.id, fingerprint: preview.fingerprint}); const ended = await final(record.id);
  expect(ended).toMatchObject({status: "passed", exitCode: 9});
  expect(JSON.parse(verificationOutput(ended.stdout))).toEqual({cwd: workspace, args: ["literal & value", "", "日本語"]});
  expect(verificationOutput(ended.stderr)).toBe("fixture-error");
});

it("holds the project lease across execution and source inspection, and releases after an attested stop", async () => {
  let leased = false; const releases: string[] = [];
  service = new WindowsVerification({root, testAdapter: runtime, acquireLease: async (cwd, id) => {
    expect(cwd).toBe(workspace); expect(leased).toBe(false); leased = true;
    return () => { expect(runtime.released).toBeGreaterThan(0); releases.push(id); leased = false; };
  }});
  const {record} = await start(); expect(service.busy()).toBe(true); expect(service.activeCwd()).toBe(workspace); expect(leased).toBe(true);
  runtime.finish(record.id, 0); await final(record.id);
  expect(releases).toEqual([record.id]); expect(leased).toBe(false); expect(service.busy()).toBe(false);
});
it("retains a project lease after failed domain cleanup until explicit safe recovery", async () => {
  let releaseCount = 0;
  service = new WindowsVerification({root, testAdapter: runtime, acquireLease: async () => () => { releaseCount++; }});
  const {record} = await start(); runtime.releaseFails = true; runtime.finish(record.id, 0); await final(record.id);
  expect(releaseCount).toBe(0); expect(service.blockedCwds()).toEqual([workspace]);
  runtime.recoverFails = true; await expect(service.recover(record.id)).rejects.toThrow(); expect(releaseCount).toBe(0);
  runtime.recoverFails = false; runtime.releaseFails = false; await service.recover(record.id); expect(releaseCount).toBe(1);
});
it("releases unused reservations when changed source blocks admission", async () => {
  let released = 0; service = new WindowsVerification({root, testAdapter: runtime, acquireLease: async () => () => { released++; }});
  const preview = await service.preview({recipe}); await fs.writeFile(path.join(workspace, "source.txt"), "changed after preview");
  await expect(service.start({previewId: preview.id, fingerprint: preview.fingerprint})).rejects.toThrow("已变化");
  expect(released).toBe(1); expect(runtime.calls).toHaveLength(0); expect(service.busy()).toBe(false);
});
it("reacquires interrupted workspace reservations and exposes failed gates without hiding recovery UI", async () => {
  const {record} = await start();
  const observed: string[] = [];
  const restored = new WindowsVerification({root, testAdapter: new ControlledRuntime(), acquireLease: async (cwd, id) => { observed.push(cwd); return () => {}; }});
  await restored.load(); expect(observed).toEqual([workspace]); expect(restored.busy()).toBe(true); expect(restored.activeCwd()).toBe(workspace);
  const failed = new WindowsVerification({root, testAdapter: new ControlledRuntime(), acquireLease: async () => { throw Error("project is busy"); }});
  await failed.load(); expect(failed.dispatchReady()).toBe(false); expect((await failed.read()).issues.join(" ")).toContain("project is busy");
  expect(restored.dispatchReady()).toBe(true);
  runtime.finish(record.id, 0); await final(record.id);
});
it("marks a replaced verifier executable stale even when selected source is unchanged", async () => {
  const record = await pass(); await fs.writeFile(executable, "different verifier");
  expect(await service.compare(record.id)).toMatchObject({status: "changed", executableCurrent: false, changedPaths: []});
});

async function writeOwnedDomain(nonce: string = randomUUID(), directory: string = nonce) {
  const home = path.join(root, "windows-verification", "domains", directory); await fs.mkdir(home, {recursive: true});
  const receipt = {version: 1, nonce, home, job: `Local\\CodexRelay-${nonce}`, hostPid: 123, hostCreated: "12345", phase: "running", rootPid: 124, rootCreated: "12346"};
  await fs.writeFile(path.join(home, `relay-domain-${nonce}.json`), JSON.stringify(receipt));
  await fs.writeFile(path.join(home, "relay-owner.json"), JSON.stringify({version: 2, kind: "windows-job", nonce, home, pid: 123, launcherPid: 122, launcherCreated: "12344"}));
  return {nonce, home, receipt};
}
it("blocks dispatch for an owned domain even when its run JSON is corrupt, and recovers the original nonce without executing", async () => {
  const domain = await writeOwnedDomain();
  const runs = path.join(root, "windows-verification", "runs"); await fs.mkdir(runs, {recursive: true});
  const brokenFile = path.join(runs, `${domain.nonce}.json`); await fs.writeFile(brokenFile, "broken original");
  expect(service.dispatchReady()).toBe(false); await service.load();
  const view = await service.read(); expect(view.dispatchReady).toBe(false); expect(view.recoveryDomains).toMatchObject([{id: domain.nonce}]);
  runtime.recoverFails = true; await expect(service.recover(domain.nonce)).rejects.toThrow("ownership"); expect(service.dispatchReady()).toBe(false);
  runtime.recoverFails = false; await service.recover(domain.nonce);
  expect(service.dispatchReady()).toBe(true); expect(runtime.calls).toHaveLength(0);
  expect(runtime.recoveryInputs.at(-1)).toEqual({id: domain.nonce, home: domain.home});
  expect(await fs.readFile(brokenFile, "utf8")).toBe("broken original");
});
it("uses the observed receipt nonce rather than guessing identity from an orphan directory name", async () => {
  const domain = await writeOwnedDomain(randomUUID(), randomUUID()); await service.load();
  expect(service.dispatchReady()).toBe(false); expect((await service.read()).recoveryDomains[0].id).toBe(domain.nonce);
  await service.recover(domain.nonce); expect(runtime.recoveryInputs).toEqual([{id: domain.nonce, home: domain.home}]); expect(service.dispatchReady()).toBe(true);
});
it("keeps malformed ownership readable and fail-closed without inventing a PID or nonce", async () => {
  const home = path.join(root, "windows-verification", "domains", randomUUID()); await fs.mkdir(home, {recursive: true});
  const broken = path.join(home, "relay-owner.json"); await fs.writeFile(broken, "bad owner"); await service.load();
  const view = await service.read(); expect(view.dispatchReady).toBe(false); expect(view.recoveryDomains).toEqual([]); expect(view.issues.join(" ")).toContain("归属无法核对");
  await expect(service.shutdown()).rejects.toThrow("安全退出未完成"); expect(runtime.recovered).toBe(0); expect(await fs.readFile(broken, "utf8")).toBe("bad owner");
});
it("refuses linked domain directories and rescans only after an explicit repair", async () => {
  const domains = path.join(root, "windows-verification", "domains"), outside = path.join(root, "external-domains");
  await fs.mkdir(outside); await fs.mkdir(path.dirname(domains), {recursive: true}); await fs.symlink(outside, domains, "junction");
  await service.load(); expect((await service.read()).dispatchReady).toBe(false); expect(runtime.recovered).toBe(0);
  await fs.rm(domains); await fs.mkdir(domains); await service.rescan(); expect(service.dispatchReady()).toBe(true);
});
it("rechecks terminal evidence against unexpected live domain ownership without rewriting the sealed result", async () => {
  const record = await pass(), domain = await writeOwnedDomain(record.id);
  const restored = new WindowsVerification({root, testAdapter: runtime}); await restored.load();
  expect(restored.dispatchReady()).toBe(false); expect((await restored.read()).recoveryDomains).toMatchObject([{id: record.id}]);
  await restored.recover(domain.nonce); expect(restored.dispatchReady()).toBe(true);
  expect(await restored.detail(record.id)).toMatchObject({status: "passed", evidenceSha256: record.evidenceSha256});
});
it("accepts an orphan receipt only after the adapter attests idle, not because the receipt says stopped", async () => {
  const domain = await writeOwnedDomain(); await fs.writeFile(path.join(domain.home, `relay-domain-${domain.nonce}.json`), JSON.stringify({...domain.receipt, phase: "stopped"}));
  await service.load(); expect(service.dispatchReady()).toBe(false);
  runtime.domainState = "idle"; await service.rescan(); expect(service.dispatchReady()).toBe(true); expect(runtime.recovered).toBe(0);
});
it("blocks ambiguous duplicate original domain nonces instead of offering a guessed recovery target", async () => {
  const nonce = randomUUID(); await writeOwnedDomain(nonce); await writeOwnedDomain(nonce, randomUUID()); await service.load();
  const view = await service.read(); expect(view.dispatchReady).toBe(false); expect(view.recoveryDomains).toEqual([]); expect(view.issues.join(" ")).toContain("标识重复");
  expect(runtime.recovered).toBe(0);
});
it("retries a failed recovery project reservation through an explicit scan, while read remains available", async () => {
  const {record} = await start(); let unavailable = true;
  const restored = new WindowsVerification({root, testAdapter: new ControlledRuntime(), acquireLease: async () => { if (unavailable) throw Error("scheduler restoring"); return () => {}; }});
  await restored.load(); expect((await restored.read()).dispatchReady).toBe(false);
  unavailable = false; await restored.rescan(); expect(restored.dispatchReady()).toBe(true); expect(restored.busy()).toBe(true);
  runtime.finish(record.id, 0); await final(record.id);
});

it("reconciles a lost write acknowledgement against exact bytes without launching or saving twice", async () => {
  const writes: string[] = [];
  service = new WindowsVerification({root, testAdapter: runtime, write: async (file, content) => { await atomicWrite(file, content); writes.push(file); throw Error("acknowledgement lost after rename"); }});
  const {preview, record} = await start();
  const duplicate = await service.start({previewId: preview.id, fingerprint: preview.fingerprint}); expect(duplicate.id).toBe(record.id); expect(runtime.calls).toHaveLength(1);
  runtime.finish(record.id, 0); const ended = await final(record.id); expect(ended.status).toBe("passed"); expect(ended.evidenceSha256).toBe(verificationRecordDigest(ended));
  const saved = await service.saveRecipe({revision: 0, recipe}); expect(saved.revision).toBe(1);
  const restored = new WindowsVerification({root, testAdapter: new ControlledRuntime()});
  expect((await restored.read()).recipes).toEqual(saved); expect(await restored.detail(record.id)).toEqual(ended);
});
it("does not accept a different on-disk record as proof that an uncertain write completed", async () => {
  service = new WindowsVerification({root, testAdapter: runtime, write: async (file, content) => {
    const parsed = JSON.parse(String(content)); await atomicWrite(file, JSON.stringify({...parsed, createdAt: parsed.createdAt + 1})); throw Error("uncertain replacement");
  }});
  const preview = await service.preview({recipe});
  await expect(service.start({previewId: preview.id, fingerprint: preview.fingerprint})).rejects.toThrow("uncertain replacement"); expect(runtime.calls).toHaveLength(0);
  await expect(service.start({previewId: preview.id, fingerprint: preview.fingerprint})).rejects.toThrow("恢复问题");
  expect((await service.read()).issues.join(" ")).toContain("写入结果不确定");
  const restored = new WindowsVerification({root, testAdapter: new ControlledRuntime()});
  expect((await restored.read()).runs[0].status).toBe("recoveryRequired"); expect(runtime.calls).toHaveLength(0);
});
