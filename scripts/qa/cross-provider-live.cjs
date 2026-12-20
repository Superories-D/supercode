// Uses the running Relay broker. Credentials stay in Relay's account pools;
// this runner never starts a CLI or reads an account vault/auth file.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const net = require("node:net");
const { createHash } = require("node:crypto");

const options = {};
for (let index = 2; index < process.argv.length; index++) {
  const name = process.argv[index];
  assert(["--help", "--live", "--model", "--effort", "--direction", "--data-dir"].includes(name), `Unknown option: ${name}`);
  assert(!Object.hasOwn(options, name), `Repeated option: ${name}`);
  if (["--help", "--live"].includes(name)) options[name] = true;
  else {
    const value = process.argv[++index];
    assert(value && !value.startsWith("--"), `Missing value: ${name}`);
    options[name] = value;
  }
}

const usage = "node scripts/qa/cross-provider-live.cjs [--model EXACT_GOOGLE_MODEL] [--effort LEVEL] [--direction codex-to-gemini|gemini-to-codex|both] [--data-dir PATH] [--live]";
const providerOf = value => value.provider || "codex";
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const digest = value => createHash("sha256").update(value).digest("hex");
const terminal = new Set(["completed", "cancelled", "paused", "needs_attention"]);

async function connect(root) {
  const token = await fs.readFile(path.join(root, "ipc-token"), "utf8");
  const endpoint = process.platform === "win32"
    ? `\\\\.\\pipe\\codex-relay-${digest(root.toLowerCase()).slice(0, 20)}`
    : path.join(root, "relay.sock");
  // One request per connection, with no mutation replay after a disconnect.
  return (command, args) => new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint);
    let buffer = "", finished = false;
    const finish = (error, value) => {
      if (finished) return;
      finished = true;
      socket.destroy();
      error ? reject(error) : resolve(value);
    };
    socket.setEncoding("utf8");
    socket.setTimeout(30000, () => finish(Error(`Relay command timed out: ${command}`)));
    socket.on("error", error => finish(error));
    socket.on("close", () => finish(Error(`Relay disconnected during ${command}; the command was not replayed`)));
    socket.on("connect", () => socket.write(JSON.stringify({ id: 1, token, command, args }) + "\n"));
    socket.on("data", chunk => {
      buffer += chunk;
      if (Buffer.byteLength(buffer) > 32 * 1024 * 1024) return finish(Error("Relay response exceeded the QA limit"));
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      try {
        const response = JSON.parse(buffer.slice(0, end));
        assert.equal(response.id, 1);
        finish(response.error ? Error(response.error) : undefined, response.result);
      } catch (error) { finish(error); }
    });
  });
}

async function main() {
  if (options["--help"]) { console.log(usage); return; }
  const direction = options["--direction"] || "both";
  assert(["both", "codex-to-gemini", "gemini-to-codex"].includes(direction), "Invalid direction");
  const base = process.platform === "win32" ? process.env.APPDATA
    : process.platform === "darwin" ? path.join(os.homedir(), "Library", "Application Support")
    : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  assert(base || options["--data-dir"], "Set --data-dir for the running Relay profile");
  const dataRoot = path.resolve(options["--data-dir"] || path.join(base, "Supercode"));
  const call = await connect(dataRoot);
  const snapshot = await call("snapshot");
  const google = snapshot.accounts.filter(account => providerOf(account) === "gemini" && account.enabled && account.status === "ready");
  const entries = google.flatMap(account => account.gemini?.models || []);
  const catalog = [...new Set(entries.map(model => model.model || model.id))].map(id =>
    entries.find(model => (model.model || model.id) === id && model.availability === "available")
    || entries.find(model => (model.model || model.id) === id && model.availability !== "limited")
    || entries.find(model => (model.model || model.id) === id));
  const modelId = options["--model"];
  const entry = catalog.find(model => (model.model || model.id) === modelId && model.availability !== "limited");
  const plan = {
    realInference: false, direction, codexModel: "gpt-6-luna", readyGoogleAccounts: google.length,
    models: catalog.map(model => ({ model: model.model || model.id, availability: model.availability,
      efforts: (model.supportedReasoningEfforts || []).map(level => level.reasoningEffort) })),
  };
  if (!options["--live"]) {
    console.log(JSON.stringify({ ...plan, selectedModel: modelId, instruction: `Add --live and an explicitly authorized --model to run. ${usage}` }, null, 2));
    return;
  }
  assert(modelId && entry, "Choose --model from a ready Google account's current catalog");
  assert(snapshot.accounts.some(account => providerOf(account) === "codex" && account.enabled && account.status === "ready"), "No ready Codex account");
  const effort = options["--effort"] || entry.defaultReasoningEffort || "";
  assert(!effort || entry.supportedReasoningEfforts?.some(level => level.reasoningEffort === effort), "The Google catalog did not advertise this effort");
  const output = path.resolve(__dirname, "../../qa-output/cross-provider-live");
  await fs.mkdir(output, { recursive: true });
  const runRoot = await fs.mkdtemp(path.join(output, "run-"));
  const workspace = path.join(runRoot, "workspace");
  await fs.mkdir(workspace);
  const fixtures = {
    "CONTRACT.md": "mean([]) must return 0. mean([2,4]) must return 3. Negative values are supported.\n",
    "mean.ts": "export const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;\n",
  };
  for (const [name, content] of Object.entries(fixtures)) await fs.writeFile(path.join(workspace, name), content);
  const report = { realInference: true, googleModel: modelId, googleEffort: effort, codexModel: "gpt-6-luna", runs: [], status: "running" };
  const save = () => fs.writeFile(path.join(runRoot, "report.json"), JSON.stringify(report, null, 2));
  let ownedJob;
  let interrupted = false;
  const interrupt = () => { interrupted = true; };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  const ownedTitles = new Set();
  const record = job => ({ jobId: job.id, provider: providerOf(job), model: job.model, effort: job.effort, state: job.state,
    threadId: job.threadId, lastError: job.lastError, children: (job.subagentTeam?.agents || []).map(agent => ({
      agentId: agent.id, provider: providerOf(agent.job), model: agent.job.model, effort: agent.job.effort,
      status: agent.status, nativeThreadId: agent.job.threadId, commands: agent.commands?.map(command => command.id),
    })), messages: (job.subagentTeam?.messages || []).map(({ id, agentId, kind, text }) => ({ id, agentId, kind, text })) });
  try {
    for (const current of direction === "both" ? ["codex-to-gemini", "gemini-to-codex"] : [direction]) {
      assert(!interrupted, "QA interrupted");
      const rootProvider = current === "codex-to-gemini" ? "codex" : "gemini";
      const childProvider = rootProvider === "codex" ? "gemini" : "codex";
      const rootModel = rootProvider === "codex" ? "gpt-6-luna" : modelId;
      const childModel = childProvider === "codex" ? "gpt-6-luna" : modelId;
      const title = `QA ${current} ${path.basename(runRoot)}`;
      ownedTitles.add(title);
      const prompt = `Perform one bounded read-only Relay subagent acceptance test in this fixture directory.
You are explicitly authorized to use only ${rootModel} as the main model and exactly one ${childProvider} child using ${childModel}. Codex must always use gpt-6-luna. Use Relay MCP, never native delegation or a separate CLI.
Call list_models for provider ${childProvider}. Spawn exactly one child with a self-contained task to read CONTRACT.md and mean.ts in this directory, report progress through relay_subagents.report with CROSS_PROVIDER_QA_PROGRESS, and give a final report prefixed CROSS_PROVIDER_QA_INITIAL identifying the empty-array bug and expected value. The child must not edit files, use network, or delegate.
Copy agentId from the spawn result. Use wait_agents/read_messages with the returned lastMessageId cursor; progress is not completion. Wait for the child to complete and allFinished=true. Then reuse that same completed agent with send_message, requestId "qa-followup", asking it to check mean([-2,-4]) and remember the expected empty-array result; its final report must start CROSS_PROVIDER_QA_FOLLOWUP. Wait for the second final result and allFinished=true, then terminate that child and check status with list_agents.
Do not solve the delegated task yourself or start any other child. Do not edit files or make external requests beyond the Relay tools. Finish with CROSS_PROVIDER_LIVE_OK only after the above steps succeed.`;
      // If admission's reply is lost, recover by this unique title + workspace;
      // never resend job.add and accidentally start another main agent.
      const job = await call("job.add", { title, prompt, cwd: workspace, mode: "cli", provider: rootProvider,
        model: rootModel, effort: rootProvider === "codex" ? "low" : effort,
        bucket: rootProvider === "codex" ? "codex" : `gemini:${modelId}`,
        sandbox: "readOnly", approvalPolicy: "never", multiAgent: true,
        subagentPolicy: { maxAgents: 1, provider: childProvider, model: childModel,
          ...(childProvider === "codex" ? { effort: "low" } : effort ? { effort } : {}) },
        completionMarker: "CROSS_PROVIDER_LIVE_OK", maxCompletionRetries: 0 });
      ownedJob = job.id;
      console.log(`${current}: ${ownedJob}`);
      const deadline = Date.now() + 600000;
      let last = job;
      while (!terminal.has(last.state) && Date.now() < deadline) {
        assert(!interrupted, "QA interrupted");
        await delay(1000);
        last = (await call("snapshot")).jobs.find(item => item.id === ownedJob);
        assert(last, "The owned QA task disappeared");
      }
      const result = record(last);
      report.runs.push(result);
      await save();
      assert(!interrupted, "QA interrupted");
      assert.equal(last.state, "completed", `QA did not complete: ${last.state} ${last.lastError || ""}`);
      const agents = last.subagentTeam?.agents || [], messages = last.subagentTeam?.messages || [];
      assert.equal(agents.length, 1, "The main must create exactly one child");
      const child = agents[0];
      assert.equal(providerOf(child.job), childProvider);
      assert.equal(child.job.model, childModel);
      assert(child.job.threadId, "Missing native child thread identity");
      assert.equal(child.status, "shutdown", "The main must release the child slot");
      assert(child.commands?.some(command => command.id === "qa-followup"), "The main did not send the requested correction to the same child");
      for (const [kind, marker] of [["progress", "CROSS_PROVIDER_QA_PROGRESS"], ["result", "CROSS_PROVIDER_QA_INITIAL"], ["result", "CROSS_PROVIDER_QA_FOLLOWUP"]])
        assert(messages.some(message => message.agentId === child.id && message.kind === kind && message.text.includes(marker)), `Missing durable ${kind} report: ${marker}`);
      ownedJob = undefined;
    }
    assert.deepEqual((await fs.readdir(workspace)).sort(), Object.keys(fixtures).sort(), "Unexpected fixture files");
    for (const [name, content] of Object.entries(fixtures)) assert.equal(await fs.readFile(path.join(workspace, name), "utf8"), content, `Read-only fixture changed: ${name}`);
    report.status = "passed";
  } catch (error) {
    report.status = "failed";
    report.error = error.message;
    throw error;
  } finally {
    // Cleanup is restricted to this runner's uniquely named fixture tasks.
    try {
      const current = await call("snapshot");
      for (const job of current.jobs.filter(item => item.cwd === workspace && ownedTitles.has(item.title))) {
        if (ownedJob === job.id || !terminal.has(job.state)) {
          if (!["completed", "cancelled"].includes(job.state)) await call("job.control", { id: job.id, action: "cancel" });
        }
      }
    } catch (error) { report.cleanupError = error.message; report.status = "failed"; process.exitCode = 1; }
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
    await save();
    console.log(JSON.stringify({ status: report.status, report: path.join(runRoot, "report.json"), runs: report.runs.length }, null, 2));
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
