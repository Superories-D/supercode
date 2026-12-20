import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Snapshot } from "../src/shared/types";
import { defaults } from "../src/core/store";
import type { DesktopData } from "../src/core/desktop";
import { windowsProjectProfileSchema, windowsWorkItemSchema, windowsWorkItemContentSchema, windowsWorkRunSchema, type WindowsRunView } from "../src/shared/windows-workbench";
import { WindowsMissionControl } from "../src/renderer/WindowsMissionControl";
import { ProjectOverview } from "../src/renderer/ProjectOverview";
import { WindowsMissionDetail } from "../src/renderer/WindowsMissionDetail";
import { WindowsMissionExecution, WindowsMissionFrozenRun } from "../src/renderer/WindowsMissionExecution";
import { WindowsMissionCriteria } from "../src/renderer/WindowsMissionCriteria";
import { WindowsMissionPlan } from "../src/renderer/WindowsMissionPlan";
import { MISSION_DRAFT_PREFIX } from "../src/renderer/windows-mission-model";
import { persistMissionExecutionDraft, persistMissionPending, missionPendingSchema } from "../src/renderer/windows-mission-recovery";

// Static semantics and truthful state checks only. Native dialog focus, pointer
// input and the production Electron IPC flow are exercised by the GUI runner.
vi.mock("../src/renderer/Dialog", () => ({ Dialog: ({ title, children }: { title: string; children: React.ReactNode }) => <section role="dialog" aria-label={title}>{children}</section> }));
const uuid = (value: number) => `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const project = windowsProjectProfileSchema.parse({ id: uuid(1), revision: 1, name: "Customer report", cwd: "C:\\Projects\\Report", description: "Verified report", instructions: "Use actual evidence", createdAt: 1, updatedAt: 1 });
const content = windowsWorkItemContentSchema.parse({ projectId: project.id, title: "Deliver the customer report", brief: "Keep the original data intact", criteria: [{ id: uuid(4), kind: "manual", text: "User can reproduce the result", required: true }], steps: [{ id: uuid(3), title: "Inspect source data", prompt: "Check the input files without modification", dependsOn: [], criteria: [], gate: "approval-before-start", access: "readOnly" }] });
const run = windowsWorkRunSchema.parse({ id: uuid(6), requestId: uuid(7), fingerprint: "a".repeat(64), workItemRevision: 1, projectRevision: 1, createdAt: 2, state: "ready", jobs: [{ stepId: uuid(3), jobId: uuid(8) }], frozen: { project, item: content, inputs: [{ title: "Inspect source data", prompt: "FROZEN INPUT: use actual files only", cwd: project.cwd, mode: "cli", model: "verified-model", effort: "medium", bucket: "codex", sandbox: "readOnly", approvalPolicy: "on-request" }], dependencies: [[]], context: { ids: [], prompt: "", fingerprint: "b".repeat(64) } } });
const item = windowsWorkItemSchema.parse({ ...content, id: uuid(2), revision: 2, runs: [run], reviews: [], decisions: [], createdAt: 1, updatedAt: 2 });
const projection: WindowsRunView = { itemId: item.id, runId: run.id, state: "ready", jobs: [{ stepId: uuid(3), jobId: uuid(8), title: "Inspect source data", state: "paused", gate: "approval-before-start", approved: false, released: false, recoveryRequired: false, evidenceFingerprint: "d".repeat(64) }], blockers: [], evidenceFingerprint: "c".repeat(64), allowed: { start: true, pause: false, review: false, retryAdmission: false, approve: [uuid(3)] } };
const snapshot = (platform = "win32"): Snapshot => ({ ...structuredClone(defaults), platform, approvals: [] });
const desktop: DesktopData = { projects: [], schedules: [], preferences: { theme: "dark", notifications: true } };
let values: Map<string, string>;
beforeEach(() => {
  values = new Map();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) };
  vi.stubGlobal("localStorage", storage); vi.stubGlobal("sessionStorage", storage);
});
afterEach(() => vi.unstubAllGlobals());
const callbacks = { call: vi.fn(), open: vi.fn(), tasks: vi.fn(), settings: vi.fn(), changed: async () => {}, chooseRun: vi.fn(), showPlan: vi.fn() };

it("offers a chat and restore on first use, without suggesting a nonexistent goal", () => {
  const action = vi.fn();
  const html = renderToStaticMarkup(<ProjectOverview snapshot={snapshot()} open={action} all={action}
    create={action} resume={action} chat={action} restore={action}/>);
  expect(html).toContain("新聊天");
  expect(html).toContain("建立项目工作区");
  expect(html).toContain("mission-restore-project");
  expect(html).not.toContain("overview-resume");
  expect(action).not.toHaveBeenCalled();
});

it("resumes the current project and scopes its recent chats to that project, including worktrees", () => {
  const data = snapshot(), action = vi.fn();
  data.jobs = [
    { id: "a", title: "Marketing site", cwd: "C:/projects/site", updatedAt: 7 },
    { id: "b", title: "Report worktree", cwd: "D:/worktrees/one", projectCwd: "C:/PROJECTS/report/", updatedAt: 4 },
    { id: "c", title: "Archived chat", cwd: project.cwd, archived: true, updatedAt: 5 },
    { id: "d", title: "Report design", cwd: project.cwd, updatedAt: 3 },
  ] as Snapshot["jobs"];
  const html = renderToStaticMarkup(<ProjectOverview snapshot={data} project={project} latest={item}
    open={action} all={action} create={action} resume={action} chat={action} restore={action}/>);
  expect(html).toContain(item.title);
  expect(html).toContain("Report worktree");
  expect(html).toContain("Report design");
  expect(html.indexOf("Report worktree")).toBeLessThan(html.indexOf("Report design"));
  expect(html).not.toMatch(/Marketing site|Archived chat|mission-restore-project/);
  expect(action).not.toHaveBeenCalled();
});

it("waits for actual workbench records and adds no workspace on another platform", () => {
  const props = { snapshot: snapshot(), desktop, call: vi.fn(), open: vi.fn(), tasks: vi.fn(), settings: vi.fn(), newChat: vi.fn(), addProject: vi.fn() };
  const loading = renderToStaticMarkup(<WindowsMissionControl {...props}/>);
  expect(loading).toContain("正在读取项目与工作目标"); expect(loading).not.toContain("准备就绪");
  expect(renderToStaticMarkup(<WindowsMissionControl {...props} snapshot={snapshot("linux")}/>)).toBe("");
  expect(props.call).not.toHaveBeenCalled();
});

it("previews the real frozen instruction, permissions and version without starting work", () => {
  const call = vi.fn();
  const html = renderToStaticMarkup(<WindowsMissionFrozenRun value={{ item, project, runs: [{ ...projection, allowed: { ...projection.allowed, start: false } }] }} call={call} changed={async () => {}} close={vi.fn()} started={vi.fn()}/>);
  expect(html).toContain("FROZEN INPUT: use actual files only"); expect(html).toContain("verified-model"); expect(html).toContain("只读检查");
  expect(html).toMatch(/data-testid="mission-start" disabled/); expect(call).not.toHaveBeenCalled();
});

it("requires an explicit criterion decision and respects service review eligibility", () => {
  const html = renderToStaticMarkup(<WindowsMissionExecution {...callbacks} item={item} project={project} runViews={[{ ...projection, allowed: { ...projection.allowed, review: true } }]} snapshot={snapshot()} mode="review"/>);
  expect(html).toContain('value="unverified" selected=""');
  expect(html).toContain("请先逐项核对必需标准。");
  expect(html).toMatch(/type="submit" class="wmc-primary" disabled/);
  expect(html).toContain("已关联 0 份真实验证记录"); expect(html).not.toContain("成果已接受");
  const blocked = renderToStaticMarkup(<WindowsMissionExecution {...callbacks} item={item} project={project} runViews={[projection]} snapshot={snapshot()} mode="review"/>);
  expect(blocked).toContain("处理当前运行与证据阻塞后");
});

it("shows recovered review text while invalidating choices from changed evidence without submitting anything", () => {
  persistMissionExecutionDraft(localStorage, { version: 1, itemId: item.id, runId: run.id, scope: "", outcome: "accept", note: "<script>Preserved review</script>", outcomes: { [uuid(4)]: "accepted" }, evidence: [{ id: uuid(20), sha256: "e".repeat(64) }], fingerprint: "f".repeat(64), decisionTitle: "Keep source", decisionDetail: "Preserved decision" });
  const call = vi.fn(), html = renderToStaticMarkup(<WindowsMissionExecution {...callbacks} call={call} item={item} project={project} runViews={[{ ...projection, allowed: { ...projection.allowed, review: true } }]} snapshot={snapshot()} mode="review"/>);
  expect(html).toContain("&lt;script&gt;Preserved review&lt;/script&gt;"); expect(html).toContain("Preserved decision");
  expect(html).toContain("运行证据已变化"); expect(html).toContain('value="unverified" selected=""'); expect(html).toContain("已关联 0 份真实验证记录"); expect(call).not.toHaveBeenCalled();
});

it("makes a recovered exact start request reviewable without replaying it during rendering", () => {
  const request = missionPendingSchema.parse({ command: "windows.workbench.run.start", payload: { requestId: uuid(21), expectedRevision: item.revision, id: item.id, runId: run.id } });
  persistMissionPending(localStorage, item.id, run.id, request);
  const call = vi.fn(), html = renderToStaticMarkup(<WindowsMissionFrozenRun value={{ item, project, runs: [projection] }} call={call} changed={async () => {}} close={vi.fn()} started={vi.fn()}/>);
  expect(html).toContain('data-testid="mission-pending-start"'); expect(html).toContain("重试同一启动请求"); expect(html).toContain("复制原执行请求"); expect(call).not.toHaveBeenCalled();
});

it("escapes recovered local drafts and prevents preparation before saving", () => {
  const draft = structuredClone(content); draft.brief = '<script>alert("draft")</script>';
  values.set(`${MISSION_DRAFT_PREFIX}${item.id}`, JSON.stringify({ version: 1, itemId: item.id, baseRevision: item.revision, base: content, draft, updatedAt: 3 }));
  const html = renderToStaticMarkup(<WindowsMissionDetail {...callbacks} item={item} project={project} runViews={[projection]} snapshot={snapshot()} location={{ projectId: project.id, itemId: item.id, tab: "brief" }} changeLocation={vi.fn()} guardNavigation={vi.fn()}/>);
  expect(html).toContain("&lt;script&gt;"); expect(html).not.toContain('<script>alert("draft")');
  expect(html).toContain("已恢复这个工作目标尚未保存的草稿。");
  expect(html).toMatch(/disabled="" data-testid="mission-prepare"/);
  expect(html).toContain('role="tab"'); expect(html).toContain('tabindex="-1"');
});

it("renders criteria as editable evidence definitions and keeps secondary controls non-submitting", () => {
  const html = renderToStaticMarkup(<WindowsMissionCriteria value={content.criteria} change={vi.fn()}/>);
  expect(html).toContain("User can reproduce the result"); expect(html).toContain("人工审阅");
  expect(html.match(/<button /g)?.length).toBe(html.match(/<button type="button"/g)?.length);
  expect(html).not.toContain("检查通过");
});

it("prevents selecting a cyclic dependency in the actual plan editor", () => {
  const second = { ...content.steps[0], id: uuid(9), title: "Later stage", dependsOn: [uuid(3)] };
  const html = renderToStaticMarkup(<WindowsMissionPlan steps={[content.steps[0], second]} change={vi.fn()}/>);
  expect(html).toContain('type="checkbox" disabled=""');
  expect(html).toContain("会形成循环的依赖不可选择");
});

it("covers mission UI and recovery messages in English and Japanese with matching parameters", async () => {
  const { readFileSync } = await import("node:fs");
  const { windowsMissionControlEnglish: en, windowsMissionControlJapanese: ja } = await import("../src/renderer/locales/windows-mission-control");
  const { english } = await import("../src/renderer/locales/en"); const { japanese } = await import("../src/renderer/locales/ja");
  const files = ["WindowsMissionControl.tsx", "WindowsMissionDetail.tsx", "WindowsMissionExecution.tsx", "WindowsMissionForms.tsx", "WindowsMissionCriteria.tsx", "WindowsMissionPlan.tsx", "windows-mission-model.ts", "windows-mission-forms-model.ts", "windows-mission-errors.ts", "windows-mission-recovery.ts"];
  const messages = new Set(files.flatMap(file => [...readFileSync(`src/renderer/${file}`, "utf8").matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g)].map(match => match[1])));
  expect([...messages].filter(message => !(en[message] || english[message]) || !(ja[message] || japanese[message]))).toEqual([]);
  const parameters = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const [source, value] of [...Object.entries(en), ...Object.entries(ja)]) expect(parameters(value)).toEqual(parameters(source));
});
