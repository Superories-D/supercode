import { promises as fs } from "node:fs";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Store } from "../../src/core/store";
import { Chats } from "../../src/core/chat";
import { Rpc } from "../../src/core/rpc";
import { DesktopSync } from "../../src/core/desktop-sync";
import { prepareThread } from "../../src/core/thread";

async function main() {
  const root = await fs.mkdtemp(path.resolve("qa-output/desktop-sync/run-"));
  const home = path.join(root, "codex"), relay = path.join(root, "relay");
  await fs.mkdir(home); await fs.mkdir(relay);
  let requests = 0;
  const server = http.createServer(async (request, response) => {
    for await (const _chunk of request) { /* Drain the local fixture request. */ }
    requests++;
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    const item = { id: "msg_fixture", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Shared history answer", annotations: [] }] };
    const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send("response.created", { response: { id: "response_fixture", status: "in_progress", output: [] } });
    send("response.output_item.added", { output_index: 0, item: { ...item, status: "in_progress", content: [] } });
    send("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta: "Shared history answer" });
    send("response.output_item.done", { output_index: 0, item });
    send("response.completed", { response: { id: "response_fixture", status: "completed", output: [item], usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } } });
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  const config = `model="fixture"\nmodel_provider="fixture"\n[model_providers.fixture]\nname="Local fixture"\nbase_url="http://127.0.0.1:${address.port}/v1"\nwire_api="responses"\nrequires_openai_auth=false\n`;
  await fs.writeFile(path.join(home, "config.toml"), config);
  const store = new Store(relay);
  store.data.settings.cliPath = process.env.RELAY_SYNC_CLI || "codex";
  const scheduler: any = Object.assign(new EventEmitter(), {
    chats: new Chats(relay), changed() {},
    synchronizeHistory: async (action: any) => action(() => true),
  });
  const sync = new DesktopSync(store, scheduler);
  let desktop: Rpc | undefined, worker: Rpc | undefined;
  const turn = async (rpc: Rpc, threadId: string, text: string) => {
    const done = new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("Fixture turn timed out")), 30000);
      rpc.once("turn/completed", value => { clearTimeout(timer); resolve(value); });
    });
    await rpc.call("turn/start", { threadId, input: [{ type: "text", text }] });
    const result = await done;
    assert.equal(result.turn.status, "completed", JSON.stringify(result));
  };
  try {
    desktop = await Rpc.open(store.data.settings.cliPath, home);
    const started = await desktop.call("thread/start", { cwd: root, historyMode: "paginated", approvalPolicy: "never", sandbox: "read-only" });
    const id = started.thread.id;
    await turn(desktop, id, "Desktop message");
    await desktop.close(); desktop = undefined;
    await sync.configure(true, home);
    assert.deepEqual(sync.status().issues, []);
    const job = store.data.jobs.find(job => job.threadId === id)!;
    assert(job);
    assert((await scheduler.chats.read(job.id)).items.some((item: any) => item.text === "Shared history answer"));
    const runtime = store.jobHome(job.id);
    await fs.writeFile(path.join(runtime, "config.toml"), config);
    worker = await Rpc.open(store.data.settings.cliPath, runtime);
    await worker.call("thread/resume", { threadId: id, excludeTurns: true });
    await turn(worker, id, "Relay message");
    desktop = await Rpc.open(store.data.settings.cliPath, home);
    await assert.rejects(desktop.call("thread/resume", { threadId: id, excludeTurns: true }), /active writer/);
    await worker.close(); worker = undefined;
    const visible = await desktop.call("thread/read", { threadId: id, includeTurns: true });
    assert(JSON.stringify(visible).includes("Relay message"));
    job.title = "Relay renamed"; job.archived = true;
    await sync.sync(); assert.deepEqual(sync.status().issues, []);
    const archived = await desktop.call("thread/list", { archived: true, sourceKinds: [], limit: 100 });
    assert(archived.data.some((thread: any) => thread.id === id && thread.name === "Relay renamed"));
    await desktop.call("thread/unarchive", { threadId: id });
    await desktop.call("thread/name/set", { threadId: id, name: "Desktop renamed" });
    await sync.sync(); assert.equal(job.title, "Desktop renamed"); assert.equal(job.archived, false);
    const independent = { ...job, id: crypto.randomUUID(), threadId: undefined, historySource: undefined, desktopSync: undefined, title: "New Relay chat" };
    store.data.jobs.push(independent);
    await sync.prepare(independent);
    const independentHome = store.jobHome(independent.id);
    await fs.writeFile(path.join(independentHome, "config.toml"), config);
    worker = await Rpc.open(store.data.settings.cliPath, independentHome);
    independent.threadId = (await prepareThread(worker, undefined, { cwd: root, historyMode: "paginated", approvalPolicy: "never", sandbox: "read-only" })).thread.id;
    await turn(worker, independent.threadId!, "New Relay message");
    await worker.close(); worker = undefined;
    await sync.sync(); assert.deepEqual(sync.status().issues, []);
    const listed = await desktop.call("thread/list", { sourceKinds: [], limit: 100 });
    assert(listed.data.some((thread: any) => thread.id === independent.threadId && thread.name === "New Relay chat"));
    assert(JSON.stringify(await desktop.call("thread/read", { threadId: independent.threadId, includeTurns: true })).includes("New Relay message"));
    const previous = { ...job, id: crypto.randomUUID(), threadId: undefined, historySource: undefined, desktopSync: undefined, title: "Previous Relay chat" };
    const previousHome = store.jobHome(previous.id);
    await fs.mkdir(previousHome, { recursive: true });
    await fs.writeFile(path.join(previousHome, "config.toml"), config);
    worker = await Rpc.open(store.data.settings.cliPath, previousHome);
    previous.threadId = (await prepareThread(worker, undefined, { cwd: root, historyMode: "paginated", approvalPolicy: "never", sandbox: "read-only" })).thread.id;
    await turn(worker, previous.threadId!, "Existing private history");
    await worker.close(); worker = undefined;
    store.data.jobs.push(previous);
    await sync.sync(); assert.deepEqual(sync.status().issues, []);
    assert(JSON.stringify(await desktop.call("thread/read", { threadId: previous.threadId, includeTurns: true })).includes("Existing private history"));
    previous.archived = true;
    await sync.sync(); assert.deepEqual(sync.status().issues, []);
    const report = { status: "passed", localModelRequests: requests, externalModelRequests: 0, sharedMessages: true, metadataBothDirections: true, exclusiveWriter: true, root };
    await fs.writeFile(path.resolve("qa-output/desktop-sync/report.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  } finally {
    await worker?.close(); await desktop?.close(); await sync.shutdown();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
