import { beforeEach, afterEach, it, expect } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { WindowsConsistency } from "../src/main/windows-consistency";
import { windowsConsistencyLedgers } from "../src/main/windows-consistency-ledgers";
import type { ConsistencySource, ConsistencyObservation } from "../src/shared/windows-consistency";
import { atomicWrite } from "../src/core/store";
let root: string, observations: Record<string, ConsistencyObservation>, now: number;
const backup = JSON.stringify({ version: 1, revision: 4, bookmarks: [], receipts: [] });
const primaryName = "windows-evidence-search.json";
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "relay-consistency-")); now = 1000; observations = { work: { revision: 1, records: ["work/one"], references: [{ from: "work/one", to: { domain: "context", key: "pack/one" }, required: true, label: "Selected source" }] }, context: { revision: 1, records: ["pack/one"], references: [] } }; });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
function service(write?: typeof atomicWrite, sources?: ConsistencySource[]) { const value = new WindowsConsistency({ root, ledgers: windowsConsistencyLedgers(), now: () => now, write }); value.setSources(sources ?? Object.keys(observations).map(id => ({ id, label: id, read: async () => structuredClone(observations[id]) }))); return value; }
async function damaged() { await fs.writeFile(path.join(root, primaryName), Buffer.from([0xff, 0x62, 0x61, 0x64])); await fs.writeFile(path.join(root, primaryName + ".previous"), backup); }
async function stage(s = service()) { const report = await s.scan(), preview = await s.previewRepair({ scanId: report.id, domain: "evidence-search" }), command = { requestId: randomUUID(), expectedRevision: 0, previewId: preview.id, fingerprint: preview.fingerprint, note: "Restore the verified earlier bookmark ledger" }, repair = await s.stageRepair(command); return { s, report, preview, command, repair: repair! }; }
it("checks stable identities across domains and distinguishes a missing record from an unreadable domain", async () => {
  const s = service(); expect((await s.scan()).consistent).toBe(true); observations.context.records = []; const missing = await s.scan(); expect(missing.issues[0].code).toBe("missing-reference"); expect(missing.issues[0].severity).toBe("blocked");
  const unavailable = service(undefined, [{ id: "work", label: "Work", read: async () => observations.work }, { id: "context", label: "Context", read: async () => { throw Error("unreadable file"); } }]), report = await unavailable.scan(); expect(report.complete).toBe(false); expect(report.issues.some(issue => issue.code === "unknown-reference")).toBe(true); expect(report.issues.some(issue => issue.code === "missing-reference")).toBe(false);
});
it("does not certify a source that changes between the two read passes", async () => {
  let count = 0; const s = service(undefined, [{ id: "changing", label: "Changing", read: async () => ({ revision: ++count, records: ["same-id"], references: [] }) }]); const report = await s.scan(); expect(report.complete).toBe(false); expect(report.consistent).toBe(false); expect(report.issues[0].code).toBe("changed");
});
it("limits generic restore to explicitly allowed observation ledgers and keeps execution identities protected", async () => {
  await damaged(); const directory = path.join(root, "windows-workbench"); await fs.mkdir(directory); await fs.writeFile(path.join(directory, "state.json"), "broken"); await fs.writeFile(path.join(directory, "state.previous.json"), JSON.stringify({ schemaVersion: 1, revision: 0, projects: [], items: [], versions: [], receipts: [], migratedLegacy: false, updatedAt: 0 }));
  const s = service(), report = await s.scan(); expect(report.ledgers.find(value => value.id === "evidence-search")?.repairable).toBe(true); expect(report.ledgers.find(value => value.id === "workbench")?.backup.state).toBe("valid"); expect(report.ledgers.find(value => value.id === "workbench")?.repairable).toBe(false); await expect(s.previewRepair({ scanId: report.id, domain: "workbench" })).rejects.toThrow("只有损坏");
});
it("stages exact candidate and original bytes without replacing the live primary and replays lost response safely", async () => {
  await damaged(); const before = await fs.readFile(path.join(root, primaryName)), result = await stage(); expect(result.repair.state).toBe("staged"); expect(await fs.readFile(path.join(root, primaryName))).toEqual(before);
  const directory = path.join(root, "windows-consistency/repairs", result.repair.id); expect(await fs.readFile(path.join(directory, "original.bin"))).toEqual(before); expect(await fs.readFile(path.join(directory, "candidate.json"), "utf8")).toBe(backup); expect((await service().stageRepair(result.command))?.id).toBe(result.repair.id);
  await expect(result.s.stageRepair({ ...result.command, note: "Changed command" })).rejects.toThrow("编号"); expect(() => result.s.applyPendingOnStartup()).toThrow("载入之前");
});
it("applies confirmed repairs only in a fresh startup pass, then rescans the repaired ledger", async () => {
  await damaged(); const staged = await stage(), startup = service(), applied = await startup.applyPendingOnStartup(); expect(applied.repairs[0].state).toBe("applied"); expect(await fs.readFile(path.join(root, primaryName), "utf8")).toBe(backup); expect((await startup.scan()).ledgers.find(value => value.id === "evidence-search")?.state).toBe("valid"); expect((await service().read()).repairs[0].id).toBe(staged.repair.id); expect(() => startup.applyPendingOnStartup()).toThrow("载入之前");
});
it("preserves a newer primary written after confirmation and marks the old recovery blocked", async () => {
  await damaged(); await stage(); const newer = JSON.stringify({ version: 1, revision: 99, bookmarks: [], receipts: [] }); await fs.writeFile(path.join(root, primaryName), newer); const state = await service().applyPendingOnStartup(); expect(state.repairs[0].state).toBe("blocked"); expect(await fs.readFile(path.join(root, primaryName), "utf8")).toBe(newer);
});
it("rechecks the primary after journaling so a late writer is not overwritten", async () => {
  await damaged(); await stage(); const primary = path.join(root, primaryName); const startup = service(async (file, data) => { await atomicWrite(file, data); if (file.endsWith(path.join("windows-consistency", "state.json")) && JSON.parse(data.toString()).repairs[0].state === "applying") await fs.writeFile(primary, "late external record"); }); const state = await startup.applyPendingOnStartup(); expect(state.repairs[0].state).toBe("blocked"); expect(await fs.readFile(primary, "utf8")).toBe("late external record");
});
it("rejects a modified candidate or original preservation copy before restoring anything", async () => {
  await damaged(); const { repair } = await stage(); await fs.writeFile(path.join(root, "windows-consistency/repairs", repair.id, "candidate.json"), "{}"); const before = await fs.readFile(path.join(root, primaryName)), state = await service().applyPendingOnStartup(); expect(state.repairs[0].state).toBe("blocked"); expect(await fs.readFile(path.join(root, primaryName))).toEqual(before);
});
it("reconciles a primary write that committed before its acknowledgement was lost", async () => {
  await damaged(); await stage(); const startup = service(async (file, data) => { await atomicWrite(file, data); if (file === path.join(root, primaryName)) throw Error("write ack lost"); }); const state = await startup.applyPendingOnStartup(); expect(state.repairs[0].state).toBe("applied"); expect((await service().applyPendingOnStartup()).repairs[0].state).toBe("applied");
});
it("refuses changed backups, healthy primaries and expired repair previews", async () => {
  await damaged(); const s = service(), report = await s.scan(), preview = await s.previewRepair({ scanId: report.id, domain: "evidence-search" }); await fs.writeFile(path.join(root, primaryName + ".previous"), JSON.stringify({ version: 1, revision: 5, bookmarks: [], receipts: [] })); await expect(s.stageRepair({ requestId: randomUUID(), expectedRevision: 0, previewId: preview.id, fingerprint: preview.fingerprint, note: "changed" })).rejects.toThrow("已变化");
  await fs.writeFile(path.join(root, primaryName), backup); const healthy = await s.scan(); await expect(s.previewRepair({ scanId: healthy.id, domain: "evidence-search" })).rejects.toThrow("只有损坏"); now += 600001; await expect(s.previewRepair({ scanId: report.id, domain: "evidence-search" })).rejects.toThrow("过期");
});
it("allows explicit cancellation while retaining original evidence and does not apply cancelled repairs", async () => {
  await damaged(); const { s, repair } = await stage(), cancelled = await s.cancel({ id: repair.id, expectedRevision: 1 }); expect(cancelled.state).toBe("cancelled"); expect((await service().applyPendingOnStartup()).repairs[0].state).toBe("cancelled"); expect((await fs.readFile(path.join(root, primaryName)))[0]).toBe(255); expect(JSON.parse((await s.export({ scanId: (await s.scan()).id })).content).repairs[0].state).toBe("cancelled");
});
it("recovers an actually missing primary while refusing symlinked parent directories", async () => {
  await fs.writeFile(path.join(root, primaryName + ".previous"), backup); await stage(); expect((await service().applyPendingOnStartup()).repairs[0].state).toBe("applied");
  if (process.platform !== "win32") { const outside = await fs.mkdtemp(path.join(os.tmpdir(), "relay-consistency-outside-")); try { await fs.rm(path.join(root, "windows-consistency"), { recursive: true }); await fs.symlink(outside, path.join(root, "windows-consistency")); await expect(service().read()).rejects.toThrow("父目录"); expect(await fs.readdir(outside)).toEqual([]); } finally { await fs.rm(outside, { recursive: true, force: true }); } }
});
