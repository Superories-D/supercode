import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { Chats } from "../src/core/chat";
import type { Approval, ChatItem, Job } from "../src/shared/types";
import { summarizeWork, WorkProgress } from "../src/renderer/WorkProgress";

const job = { id: "work", state: "running", turnId: "current", approvalPolicy: "never" } as Job;
const item = (id: string, kind: string, extra: Partial<ChatItem> = {}): ChatItem =>
  ({id, kind, at: 1, role: "tool", text: "", status: "completed", turnId: "current", ...extra});
const props = (items: ChatItem[], approvals: Approval[] = []) => ({ job, items, approvals, fallback: "正在工作" });

it("shows the live plan and category without repeating command output or private reasoning", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "relay-progress-"));
  try {
    const chats = new Chats(dir);
    await chats.event(job.id, "turn/plan/updated", {turnId: "current", plan: [
      {step: "阅读项目", status: "completed"}, {step: "验证界面", status: "inProgress"},
    ]});
    await chats.event(job.id, "item/completed", {turnId: "current",
      item: {id: "note", type: "agentMessage", phase: "commentary", text: "检查已完成，正在验证界面。"}});
    await chats.event(job.id, "item/started", {turnId: "current",
      item: {id: "test", type: "commandExecution", command: "npm test --private-argument"}});
    await chats.event(job.id, "item/commandExecution/outputDelta", {turnId: "current", itemId: "test", delta: "private-output"});
    const page = await chats.read(job.id);
    const view = props([...page.items, item("reason", "reasoning", {text: "private-thought"})]);
    const html = renderToStaticMarkup(<WorkProgress {...view} />);
    expect(html).toContain("验证界面");
    expect(html).toContain("检查已完成");
    expect(html).toContain("运行测试");
    expect(html).toContain("1/2");
    expect(html).not.toContain("private-");
    expect(summarizeWork(view).active).toHaveLength(1);
  } finally { await fs.rm(dir, {recursive: true, force: true}); }
});

it("uses only current actions and does not infer permission grants from policy", () => {
  const items = [
    item("old", "fileChange", {turnId: "prior", status: "running"}),
    item("old:plan", "plan", {turnId: undefined, detail: '[{"step":"old","status":"inProgress"}]'}),
    item("current:plan", "plan", {detail: "incomplete JSON"}),
    item("a", "mcpToolCall", {data: {kind: "read"}}),
    item("b", "commandExecution", {status: "failed"}),
    item("diff", "diff"),
    item("c", "fileChange", {status: "inProgress"}),
  ];
  expect(summarizeWork(props(items))).toMatchObject({done: 1, failed: 1, permitted: 0, headline: "修改文件"});
  expect(summarizeWork(props([...items, item("allowed","relayAutoApproval")]))).toMatchObject({done: 1, permitted: 1});
  expect(summarizeWork({...props(items),job:{...job,state:"preparing"}}).tools).toHaveLength(0);
  expect(summarizeWork(props([...items,item("next","message",{role:"user",turnId:undefined})])).tools).toHaveLength(0);
});

it("shows approval or question blockers ahead of tools in this conversation only", () => {
  const items = [item("one","fileChange",{status:"running"})];
  const request = {kind:"command",jobId:"work"} as Approval;
  expect(summarizeWork(props(items,[request])).headline).toBe("等待你审批");
  expect(summarizeWork(props(items,[{...request,kind:"input"}])).headline).toBe("等待你回答问题");
  expect(summarizeWork(props(items,[{...request,jobId:"other"}])).headline).toBe("修改文件");
});

it("uses actual agent counts, omits terminal and root agents, and excludes prior progress while waiting", () => {
  const live = {...job,threadId:"parent",agents:["parent","child","closed"].map(threadId => ({
    threadId, name: threadId, status:threadId === "closed" ? "completed" : "running",updatedAt:10,
  }))};
  const view = {...props([item("a","mcpToolCall",{status:"running",data:{kind:"read"}})]), job: live};
  expect(summarizeWork(view)).toMatchObject({agents:1,headline:"查阅项目文件"});
  expect(summarizeWork({...view,job:{...live,state:"waiting"},fallback:"等待可用额度"}))
    .toMatchObject({agents:0,headline:"等待可用额度",tools:[]});
});
