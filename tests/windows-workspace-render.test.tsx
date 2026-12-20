import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { Job, Snapshot } from "../src/shared/types";
import type { DesktopData } from "../src/core/desktop";
import { WindowsWorkspace } from "../src/renderer/WindowsWorkspace";
import { WindowsCommandPalette } from "../src/renderer/WindowsCommandPalette";
import { TaskCenter } from "../src/renderer/TaskCenter";
import { CopyButton } from "../src/renderer/CopyButton";
import { windowsWorkspaceStore } from "../src/renderer/useWindowsWorkspace";
import { windowsWorkspaceEnglish, windowsWorkspaceJapanese } from "../src/renderer/locales/windows-workspace";
import { english } from "../src/renderer/locales/en";
import { japanese } from "../src/renderer/locales/ja";

// Static rendering verifies semantics and bounded output. Native focus, IME and
// pointer behavior are separate Windows acceptance checks, not simulated here.
vi.mock("../src/renderer/Dialog", () => ({ Dialog: ({ title, children }: { title: string; children: React.ReactNode }) => <section role="dialog" aria-label={title}>{children}</section> }));

const job = (index: number, patch: Partial<Job> = {}) => ({ id: `job-${index}`, title: `Task ${index}`, prompt: "Goal", cwd: "C:\\Projects\\Demo", mode: "cli", model: "model", effort: "", bucket: "codex", state: "running", rotations: 0, createdAt: index + 1, updatedAt: index + 1, approvalPolicy: "on-request", sandbox: "workspaceWrite", ...patch }) as Job;
const snapshot = (jobs: Job[], platform = "win32") => ({ version: 1, cursor: 0, jobs, approvals: [], accounts: [], logs: [], platform, settings: { cliPath: "codex", desktopPath: "", pollSeconds: 30, retrySeconds: 30, resumePrompt: "continue", desktop: { editorSelector: "", sendSelector: "", stopSelector: "", threadSelector: "", projectSelector: "" } } }) as Snapshot;
const desktop: DesktopData = { projects: [{ id: "demo", cwd: "C:\\Projects\\Demo", name: "Demo", pinned: true }], schedules: [], preferences: { theme: "dark", notifications: true } };
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
  windowsWorkspaceStore().refresh();
});
afterEach(() => vi.unstubAllGlobals());

it("renders a factual workspace and accessible destinations without performing IPC", () => {
  const call = vi.fn();
  const html = renderToStaticMarkup(<WindowsWorkspace snapshot={snapshot([job(1)])} desktop={desktop} call={call} open={() => {}} newChat={() => {}} addProject={() => {}} tasks={() => {}} settings={() => {}}/>);
  expect(html).toContain('data-testid="windows-workspace"');
  expect(html).toContain('aria-label="工作状态概览"');
  expect(html).toContain("准备你的工作空间");
  expect(html).not.toContain("工作环境已就绪");
  expect(html).toContain('data-testid="windows-working-sets"');
  expect(call).not.toHaveBeenCalled();
});

it("renders at most one page of a large Windows task collection with truthful counts", () => {
  const jobs = Array.from({ length: 10000 }, (_, index) => job(index));
  const html = renderToStaticMarkup(<TaskCenter snapshot={snapshot(jobs)} call={vi.fn()} open={() => {}} close={() => {}}/>);
  expect(html.match(/data-job-id=/g)).toHaveLength(50);
  expect(html).toContain("共 10000 项");
  expect(html).toContain('aria-label="下一页任务"');
  expect(html).toContain('data-testid="windows-saved-views"');
});

it("does not add Windows organization controls to the non-Windows task page", () => {
  const html = renderToStaticMarkup(<TaskCenter snapshot={snapshot([job(1)], "linux")} call={vi.fn()} open={() => {}} close={() => {}}/>);
  for (const marker of ["windows-saved-views", "windows-task-pager", "windows-task-search", "标签与备注"]) expect(html).not.toContain(marker);
});

it("escapes personal notes and keeps copy actions from submitting forms", () => {
  windowsWorkspaceStore().saveAnnotation("job-1", { labels: ["<Review>"], notes: '<script>alert("note")</script>' }, "");
  const html = renderToStaticMarkup(<TaskCenter snapshot={snapshot([job(1)])} call={vi.fn()} open={() => {}} close={() => {}}/>);
  expect(html).toContain("&lt;script&gt;"); expect(html).not.toContain('<script>alert("note")');
  const copy = renderToStaticMarkup(<CopyButton text="notes" label="Copy notes"/>);
  expect(copy).toContain('type="button"');
});

it("renders command input with a labelled listbox and stable active option", () => {
  const html = renderToStaticMarkup(<WindowsCommandPalette jobs={[job(1)]} projects={desktop.projects} actions={[{ id: "tasks", label: "任务中心", run: vi.fn() }]} choose={vi.fn()} close={vi.fn()}/>);
  expect(html).toContain('role="combobox"'); expect(html).toContain('role="listbox"'); expect(html).toContain('role="option"');
  expect(html).toContain('aria-activedescendant='); expect(html).toContain('aria-selected="true"');
  expect(html).toContain('aria-label="关闭"');
});

it("covers new workspace UI and storage errors in English and Japanese with matching parameters", () => {
  const files = ["WindowsWorkspace.tsx", "WindowsReadiness.tsx", "WindowsCommandPalette.tsx", "WindowsSavedViews.tsx", "WindowsTaskFilters.tsx", "WindowsTaskPager.tsx", "WindowsWorkingSets.tsx", "WindowsTaskNotebook.tsx", "windows-workspace.ts", "windows-workspace-store.ts", "windows-task-query.ts", "windows-task-notes.ts"];
  const texts = new Set(files.flatMap(file => [...readFileSync(`src/renderer/${file}`, "utf8").matchAll(/"([^"\n]*[\u4e00-\u9fff][^"\n]*)"/g)].map(match => match[1])));
  const missing = [...texts].filter(text => !(windowsWorkspaceEnglish[text] || english[text]) || !(windowsWorkspaceJapanese[text] || japanese[text]));
  expect(missing).toEqual([]);
  const parameters = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const [source, translated] of Object.entries(windowsWorkspaceEnglish)) expect(parameters(translated)).toEqual(parameters(source));
  for (const [source, translated] of Object.entries(windowsWorkspaceJapanese)) expect(parameters(translated)).toEqual(parameters(source));
});
