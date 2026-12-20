import { promises as fs } from "node:fs";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Rpc } from "../../src/core/rpc";
import { SubagentWorker } from "../../src/core/subagent-worker";
import type { Job } from "../../src/shared/types";
import { atomicWrite } from "../../src/core/store";

// Real CLI processes, JSONL RPC, MCP initialization/tool execution, steering,
// reports, rollouts and Windows process domains. Only inference and account
// authentication/quota observations are local fixtures; no real tokens or API
// requests are used by this acceptance test.
async function main() {
  const root = await fs.mkdtemp(path.resolve("qa-output/subagents/run-"));
  const cli = process.env.RELAY_SUBAGENT_CLI || "codex";
  let group: SubagentWorker | undefined, job: Job;
  const logs: string[] = [], calls: string[] = [], owners: { pid: number; home: string }[] = [];
  let rootStep = 0, childStep = 0, modelRequests = 0, correction = false, seenProgress = false;
  const rotation = process.env.RELAY_QA_SUBAGENT_ROTATION === "1";
  let fixtureExhausted = false, resumedSameThreads = false;
  let publicAgentId: string | undefined;
  let releaseChild!: () => void;
  const childGate = new Promise<void>(resolve => { releaseChild = resolve; });
  const authAccounts: string[] = [];
  const originalCall = Rpc.prototype.call, originalOpen = Rpc.open;
  Rpc.prototype.call = async function (method, params: any = {}, timeout) {
    if (method === "account/login/start") { authAccounts.push(params.chatgptAccountId); return { type: "chatgptAuthTokens" }; }
    if (method === "account/rateLimits/read") return { rateLimits: { limitId: "codex", primary: { usedPercent: fixtureExhausted ? 100 : 5, windowDurationMins: 300, resetsAt: Date.now() / 1000 + 3600 } } };
    return originalCall.call(this, method, params, timeout);
  };
  Rpc.open = async function (...args) {
    const rpc = await originalOpen.apply(this, args);
    if (rpc.child.pid) owners.push({ pid: rpc.child.pid, home: args[1] });
    rpc.on("diagnostic", text => logs.push(String(text)));
    return rpc;
  };
  const server = http.createServer(async (request, response) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      modelRequests++;
      await fs.writeFile(path.join(root, `request-${modelRequests}.json`), JSON.stringify(body, null, 2));
      const serialized = JSON.stringify(body);
      // The simulated model must learn identity from the real CLI's public
      // tool output, rather than consulting the worker's internal job state.
      const readToolOutput = (value: any) => {
        if (typeof value === "string") { if (/^[{[]/.test(value.trim())) try { readToolOutput(JSON.parse(value)); } catch {} return; }
        if (!value || typeof value !== "object") return;
        if (value.managed && value.agentId && value.name === "native-reviewer") publicAgentId = value.agentId;
        for (const child of Object.values(value)) readToolOutput(child);
      };
      for (const item of body.input || []) if (item.type.endsWith("_output")) readToolOutput(item);
      const child = serialized.includes("You are subagent native-reviewer (");
      const tools: string[] = [];
      let codeMode = false;
      const visit = (value: any, prefix = "") => {
        if (!value || typeof value !== "object") return;
        if (value.type === "function" && typeof value.name === "string") tools.push(prefix + value.name);
        if (value.type === "custom" && value.name === "exec" && prefix === "functions.") codeMode = true;
        if (value.function?.name) tools.push(prefix + value.function.name);
        if (value.type === "namespace") for (const tool of value.tools || []) visit(tool, value.name + ".");
      };
      for (const tool of body.tools || []) visit(tool);
      for (const item of body.input || []) if (item.type === "additional_tools") for (const candidate of item.tools || []) visit(candidate);
      const tool = (suffix: string, args: unknown) => {
        const name = tools.find(name => name.endsWith(suffix));
        assert(name || codeMode, `Missing MCP tool ${suffix}; available=${tools.join(",")}`);
        calls.push(`${child ? "child" : "root"}:${suffix}`);
        if (!name && codeMode) return { type: "custom_tool_call", id: `ctc_${randomUUID()}`, call_id: `call_${randomUUID()}`, name: "exec", namespace: "functions", input: `const t = ALL_TOOLS.find(t => t.name.includes('relay_subagents') && t.name.endsWith('_${suffix}')); if (!t) throw Error('Missing Relay tool: ${suffix}'); text(await tools[t.name](${JSON.stringify(args)}));`, status: "completed" };
        return { type: "function_call", id: `fc_${randomUUID()}`, call_id: `call_${randomUUID()}`, name, arguments: JSON.stringify(args), status: "completed" };
      };
      const final = (text: string) => ({ id: `msg_${randomUUID()}`, type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] });
      let item: any;
      if (child) {
        if (!job.subagentTeam?.messages.some(message => message.kind === "progress")) item = tool("report", { requestId: `native-progress-${childStep++}`, kind: "progress", text: "NATIVE_CHILD_PROGRESS" });
        else { await childGate; correction ||= serialized.includes("NATIVE_DIRECTION"); item = final("NATIVE_CHILD_REPORT: completed with corrected direction"); }
      } else {
        seenProgress ||= serialized.includes("NATIVE_CHILD_PROGRESS");
        const step = rootStep++;
        if (step === 0) item = tool("spawn_agent", { requestId: "native-spawn", name: "native-reviewer", task: "Inspect this workspace read-only and report findings" });
        else if (step === 1) {
          assert(publicAgentId, "The model could not recover agentId from the public spawn result");
          item = tool("send_message", { agentId: publicAgentId, text: "NATIVE_DIRECTION: focus on persistence" });
        }
        else if (step === 2) {
          if (rotation) {
            const deadline = Date.now() + 30000;
            while (!job.subagentTeam?.messages.some(message => message.kind === "progress")) {
              if (Date.now() > deadline) throw Error("Child did not reach the rotation checkpoint");
              await new Promise(resolve => setTimeout(resolve, 10));
            }
            fixtureExhausted = true;
            const current = group!;
            setTimeout(() => { void current.quota().catch(error => logs.push(String(error))); }, 20);
          } else releaseChild();
          item = tool("wait_agents", { agentIds: [], timeoutMs: 10000 });
        }
        else item = final("ROOT_SYNTHESIZED_NATIVE: integrated subagent evidence");
      }
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const id = `response_${randomUUID()}`;
      send("response.created", { response: { id, status: "in_progress", output: [] } });
      send("response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress", ...(item.type === "message" ? { content: [] } : { arguments: "" }) } });
      if (item.type === "custom_tool_call") send("response.custom_tool_call_input.delta", { item_id: item.id, output_index: 0, delta: item.input });
      else if (item.type === "function_call") send("response.function_call_arguments.delta", { item_id: item.id, output_index: 0, delta: item.arguments });
      else send("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta: item.content[0].text });
      send("response.output_item.done", { output_index: 0, item });
      send("response.completed", { response: { id, status: "completed", output: [item], usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } } });
      response.end();
    } catch (error) {
      logs.push(String(error)); response.writeHead(500).end(String(error));
    }
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  await fs.writeFile(path.join(root, "config.toml"), `model_provider="fixture"\n[model_providers.fixture]\nname="Local acceptance fixture"\nbase_url="http://127.0.0.1:${address.port}/v1"\nwire_api="responses"\nrequires_openai_auth=false\n`);
  try {
    const probe = await Rpc.open(cli, root);
    let model: string;
    try { const catalog = await probe.call("model/list", { limit: 100 }); model = catalog.data[0].model; }
    finally { await probe.close(); }
    job = { id: randomUUID(), title: "Native team", prompt: "Use relay_subagents to inspect this workspace", pendingMessage: "Use relay_subagents to inspect this workspace", cwd: root, mode: "cli", model, effort: "", bucket: "codex", state: "running", multiAgent: true, approvalPolicy: "never", sandbox: "readOnly", accountId: "local-fixture-account", rotations: 0, createdAt: Date.now(), updatedAt: Date.now() };
    const context = { job, home: root, cli, resumePrompt: "Continue unfinished work", shouldStart: () => true,
      persist: () => atomicWrite(path.join(root, "team.json"), JSON.stringify(job)),
      checkpoint: async (threadId: string, turnId?: string, submitted = true) => { job.threadId = threadId; if (turnId) { job.turnId = turnId; if (submitted) job.pendingMessage = undefined; } },
      refresh: async () => { throw Error("No external credential refresh permitted"); },
    };
    group = new SubagentWorker(context);
    group.on("log", text => logs.push(String(text)));
    group.on("approval", () => { throw Error("Local read-only acceptance should not ask for approvals"); });
    await group.start({ accessToken: "local-fixture", chatgptAccountId: "local-fixture-account", chatgptPlanType: "test" });
    let timeout: NodeJS.Timeout;
    const wait = () => Promise.race([group!.done, new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(Error("Native team acceptance timed out")), 90000); })]).finally(() => clearTimeout(timeout!));
    let outcome = await wait();
    if (rotation) {
      assert.equal(outcome.kind, "quota", JSON.stringify(outcome));
      const threads = [job.threadId, job.subagentTeam!.agents[0].job.threadId];
      assert(threads.every(Boolean));
      await group.close();
      for (const owner of owners) await Rpc.assertHomeIdle(owner.home);
      fixtureExhausted = false; job.accountId = "local-fixture-account-b";
      group = new SubagentWorker(context);
      group.on("log", text => logs.push(String(text)));
      group.on("approval", () => { throw Error("Local rotation acceptance should not ask for approvals"); });
      await group.start({ accessToken: "local-fixture-b", chatgptAccountId: job.accountId, chatgptPlanType: "test" });
      releaseChild(); outcome = await wait();
      assert.deepEqual([job.threadId, job.subagentTeam!.agents[0].job.threadId], threads);
      assert(authAccounts.includes("local-fixture-account-b")); resumedSameThreads = true;
    }
    assert.equal(outcome.kind, "completed", JSON.stringify(outcome));
    await group.close();
    assert.equal(job.subagentTeam?.agents.length, 1);
    assert(job.subagentTeam.agents[0].job.threadId);
    assert.notEqual(job.threadId, job.subagentTeam.agents[0].job.threadId);
    assert(job.subagentTeam.messages.some(message => message.kind === "result" && message.text.includes("NATIVE_CHILD_REPORT")));
    assert(calls.includes("root:spawn_agent") && calls.includes("root:send_message") && calls.includes("child:report"));
    assert(authAccounts.length >= 2 && authAccounts.every(id => id === "local-fixture-account" || rotation && id === "local-fixture-account-b"));
    assert(seenProgress, "The root model did not receive the progress report");
    for (const owner of owners) await Rpc.assertHomeIdle(owner.home);
    assert.equal(publicAgentId, job.subagentTeam.agents[0].id);
    const report = { status: "passed", root, realCliProcesses: owners.length, modelRequests, externalModelRequests: 0, sameAccount: true, uniqueMainAgent: true, calls, publicAgentIdFromToolOutput: true, progressReceived: seenProgress, correctionObserved: correction, childThread: job.subagentTeam.agents[0].job.threadId, rootThread: job.threadId, allProcessHomesIdle: true, rotation, resumedSameThreads };
    await fs.writeFile(path.resolve(`qa-output/subagents/${rotation ? "rotation" : "native"}-report.json`), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  } finally {
    releaseChild();
    await group?.stop().catch(error => logs.push(String(error)));
    await group?.close().catch(error => logs.push(String(error)));
    await fs.writeFile(path.join(root, "diagnostics.log"), logs.join("\n"));
    Rpc.prototype.call = originalCall; Rpc.open = originalOpen;
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
