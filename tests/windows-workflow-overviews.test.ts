import { describe, expect, it } from "vitest";
import { windowsProjectProfileSchema, windowsWorkItemContentSchema, windowsWorkItemSchema, windowsWorkRunSchema, type WindowsWorkbenchView, type WindowsRunView } from "../src/shared/windows-workbench";
import { defaultWindowsPortfolioFilter } from "../src/shared/windows-workviews";
import { defaults } from "../src/core/store";
import type { Approval, Job, Snapshot } from "../src/shared/types";
import { filterPortfolioRows, navigatePortfolioLocation, portfolioRows, resolvePortfolioFocus } from "../src/renderer/windows-portfolio-model";
import { filterAttentionItems, windowsAttentionItems, type AttentionOperations } from "../src/renderer/windows-attention-model";
import { parsePendingWorkviewRequest } from "../src/renderer/useWindowsWorkviews";
import { resolveMissionIntent } from "../src/renderer/windows-mission-model";
const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const project = windowsProjectProfileSchema.parse({ id: uuid(1), revision: 1, name: "Client Reports", cwd: "C:\\Reports", createdAt: 1, updatedAt: 1 });
const content = windowsWorkItemContentSchema.parse({ projectId: project.id, title: "Review report", brief: "Use actual source records", criteria: [], steps: [{ id: uuid(3), title: "Inspect", prompt: "Check source", dependsOn: [], criteria: [], gate: "approval-before-start", access: "readOnly" }] });
const run = windowsWorkRunSchema.parse({ id: uuid(4), requestId: uuid(5), fingerprint: "a".repeat(64), workItemRevision: 1, projectRevision: 1, createdAt: 2, state: "accepted", jobs: [{ stepId: uuid(3), jobId: uuid(6) }], frozen: { project, item: content, inputs: [{ title: "Inspect", prompt: "Actual frozen input", cwd: project.cwd, mode: "cli", model: "", effort: "medium", bucket: "codex", sandbox: "readOnly", approvalPolicy: "on-request" }], dependencies: [[]], context: { ids: [], prompt: "", fingerprint: "b".repeat(64) } } });
const item = windowsWorkItemSchema.parse({ ...content, id: uuid(2), revision: 2, runs: [run], reviews: [], decisions: [], createdAt: 1, updatedAt: 2 });
const projection: WindowsRunView = { itemId: item.id, runId: run.id, state: "accepted", jobs: [], blockers: [], evidenceFingerprint: "c".repeat(64), allowed: { start: false, pause: false, review: true, retryAdmission: false, approve: [] } };
const view = (): WindowsWorkbenchView => ({ schemaVersion: 1, revision: 2, projects: [structuredClone(project)], items: [structuredClone(item)], runViews: [structuredClone(projection)], updatedAt: 2 });
const job = (index = 6, patch: Partial<Job> = {}): Job => ({ id: uuid(index), title: "Actual conversation", prompt: "Actual input", cwd: project.cwd, mode: "cli", model: "", effort: "medium", bucket: "codex", approvalPolicy: "on-request", sandbox: "readOnly", rotations: 0, createdAt: 1, updatedAt: 2, state: "completed", ...patch });
const snapshot = (jobs: Job[], approvals: Approval[] = []): Snapshot => ({ ...structuredClone(defaults), platform: "win32", jobs, approvals });
const operations = (jobs: Job[]): AttentionOperations => ({ at: 20, recording: { phase: "recording", pending: 0 }, cards: jobs.map(job => ({ id: job.id, title: job.title, state: job.state, at: 20, dispatchable: job.state === "queued", familyId: job.id, ready: false, gates: [], approvals: [], pausedByUser: false, cancelledByUser: false, acceptance: "none", accountReasons: undefined, nextWakeAt: undefined })) });

describe("portfolio facts, sorting and navigation", () => {
  it("distinguishes accepted frozen results from changed goals while keeping organizational edits independent", () => {
    const data = view(); data.items[0].priority = "high"; data.items[0].dueAt = 12345;
    expect(portfolioRows(data)[0].state).toBe("accepted");
    data.items[0].brief = "A different required result";
    expect(portfolioRows(data)[0].state).toBe("revised");
    expect(data.runViews[0].state).toBe("accepted");
  });
  it("combines project, status, priority, date and normalized search without treating accepted work as overdue", () => {
    const data = view(), now = new Date(2026, 10, 5, 12).getTime(); data.items[0].dueAt = new Date(2026, 10, 4, 12).getTime();
    const second = structuredClone(data.items[0]); second.id = uuid(10); second.runs = []; second.priority = "high"; second.title = "REPORT update"; data.items.push(second);
    const rows = portfolioRows(data, now); expect(rows[0].overdue).toBe(false); expect(rows[1].overdue).toBe(true);
    const filtered = filterPortfolioRows(rows, { ...defaultWindowsPortfolioFilter(), projectIds: [project.id], statuses: ["draft"], priorities: ["high"], due: "overdue", query: "ＲＥＰＯＲＴ" }, now);
    expect(filtered.map(row => row.item.id)).toEqual([uuid(10)]);
    expect(filterPortfolioRows(rows, { ...defaultWindowsPortfolioFilter(), projectIds: [uuid(99)] }, now)).toHaveLength(0);
  });
  it("keeps sorting deterministic and undated goals last in either direction", () => {
    const data = view(); data.items = [12, 11, 10].map(index => ({ ...structuredClone(item), id: uuid(index), runs: [], dueAt: index === 11 ? 2 : undefined }));
    const rows = portfolioRows(data);
    expect(filterPortfolioRows(rows, defaultWindowsPortfolioFilter()).map(row => row.item.id)).toEqual([uuid(10), uuid(11), uuid(12)]);
    for (const direction of ["asc", "desc"] as const) expect(filterPortfolioRows(rows, { ...defaultWindowsPortfolioFilter(), sort: "due", direction }).map(row => row.item.id)).toEqual([uuid(11), uuid(10), uuid(12)]);
  });
  it("keeps invalid and archived focus identities explicit without opening a similar title", () => {
    const data = view(); expect(resolvePortfolioFocus(data, { projectId: project.id, itemId: uuid(99), tab: "brief" }).status).toBe("missing-goal");
    data.items[0].archivedAt = 10; expect(resolvePortfolioFocus(data, { projectId: project.id, itemId: item.id, tab: "brief" }).status).toBe("archived-goal");
    expect(resolveMissionIntent(data, { requestId: uuid(20), itemId: item.id, tab: "review" }).itemId).toBe(item.id);
    data.projects[0].archivedAt = 10;
    expect(resolvePortfolioFocus(data, { projectId: project.id, itemId: item.id, tab: "brief" }).status).toBe("archived-project");
    expect(() => resolveMissionIntent(data, { requestId: uuid(20), itemId: item.id })).toThrow("归档");
  });
  it("records navigation only after acknowledged opening and completes recording after unmount", async () => {
    const events: string[] = []; let mounted = true;
    const result = await navigatePortfolioLocation({ saveSelection: async () => { events.push("selection"); return true; }, open: async () => { events.push("opened"); mounted = false; }, record: async () => { expect(mounted).toBe(false); events.push("recorded"); return true; } });
    expect(events).toEqual(["selection", "opened", "recorded"]); expect(result.recorded).toBe(true);
    let records = 0;
    await expect(navigatePortfolioLocation({ open: async () => { throw Error("Destination rejected or guard cancelled"); }, record: async () => { records++; return true; } })).rejects.toThrow("cancelled");
    expect(records).toBe(0);
    expect(await navigatePortfolioLocation({ saveSelection: async () => false, open: async () => { throw Error("Must not open"); } })).toMatchObject({ opened: false, selectionUnconfirmed: true });
  });
});

describe("attention entries use real source identities", () => {
  it("retains an input request's actual review identity and associates it with its original goal", () => {
    const request: Approval = { id: "question-1", jobId: uuid(6), reviewId: uuid(30), historyId: "history-1", method: "requestUserInput", params: {}, kind: "input", createdAt: 25 };
    const items = windowsAttentionItems(snapshot([job(6, { state: "running" })], [request]), view());
    expect(items).toHaveLength(1); expect(items[0].request).toEqual(request); expect(items[0].location?.itemId).toBe(item.id);
    expect(items[0].id).toContain(uuid(30)); expect(items[0].detail).toBe("等待回答");
    const replacement = windowsAttentionItems(snapshot([job()], [{ ...request, reviewId: uuid(31) }]), view());
    expect(replacement[0].id).not.toBe(items[0].id);
  });
  it("does not duplicate a linked goal review as a legacy delivery notification", () => {
    const data = view(); data.runViews[0].state = "awaiting-review"; const current = job(), ops = operations([current]); ops.cards[0].acceptance = "held";
    const items = windowsAttentionItems(snapshot([current]), data, ops);
    expect(items).toHaveLength(1); expect(items[0].source).toBe("workbench"); expect(items[0].location?.tab).toBe("review");
  });
  it("shows only actually allowed stage approvals and keeps recovery intent in its original system", () => {
    const data = view(); data.runViews[0].state = "paused"; data.runViews[0].allowed.approve = [uuid(3)];
    const current = job(6, { state: "needs_attention", recoveryRequired: true, stopIntent: "pause" });
    const items = windowsAttentionItems(snapshot([current]), data, undefined, { id: "a".repeat(64), at: 30, entries: [{ id: current.id, title: current.title, status: "global", reason: "missingProof", accounts: [], projects: [project.cwd], affected: [], intent: "pause" }] });
    expect(items.filter(item => item.kind === "gate")).toHaveLength(1); expect(items.filter(item => item.kind === "recovery")).toHaveLength(1); expect(items.filter(item => item.kind === "failure")).toHaveLength(0);
    expect(current.stopIntent).toBe("pause");
    data.runViews[0].allowed.approve = []; expect(windowsAttentionItems(snapshot([]), data).some(item => item.kind === "gate")).toBe(false);
  });
  it("does not promote automatic capacity waits into user actions and preserves actionable account gates", () => {
    const current = job(40, { state: "queued" }), ops = operations([current]); ops.cards[0].gates = [{ code: "globalCapacity", related: [], scope: "admission" }];
    expect(windowsAttentionItems(snapshot([current]), undefined, ops)).toEqual([]);
    ops.cards[0].gates.push({ code: "accounts", related: [], scope: "admission" });
    const entries = windowsAttentionItems(snapshot([current]), view(), ops);
    expect(entries).toHaveLength(1); expect(entries[0].gate).toBe("accounts"); expect(entries[0].projectId).toBe(project.id);
    expect(filterAttentionItems(entries, { query: "reports", kind: "blocked", projectId: project.id })).toHaveLength(1);
  });
  it("keeps current source paths even when the project has moved", () => {
    const data = view(); data.projects[0].cwd = "D:\\New location"; const current = job(6, { state: "needs_attention" });
    const entries = windowsAttentionItems(snapshot([current]), data);
    expect(entries[0].cwd).toBe("C:\\Reports"); expect(entries[0].projectId).toBe(project.id);
  });
  it("parses only known bounded personal pending commands and preserves the original request", () => {
    const pending = { command: "windows.workviews.visit", payload: { requestId: uuid(44), expectedRevision: 8, location: { projectId: project.id, itemId: item.id, tab: "review" } } };
    expect(parsePendingWorkviewRequest(JSON.stringify(pending))).toEqual(pending);
    expect(parsePendingWorkviewRequest(JSON.stringify({ ...pending, command: "job.start" }))).toBeUndefined();
    expect(parsePendingWorkviewRequest("a".repeat(150001))).toBeUndefined();
  });
});
