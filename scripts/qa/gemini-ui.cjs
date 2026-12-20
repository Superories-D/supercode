const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert/strict");
const { chromium } = require(
  process.env.RELAY_PLAYWRIGHT_MODULE || (fs.existsSync(path.resolve(__dirname,"../../qa-output/gemini-ui-tools/node_modules/playwright/package.json")) ? path.resolve(__dirname, "../../qa-output/gemini-ui-tools/node_modules/playwright") : "playwright"),
);
const { build } = require("esbuild");

const root = path.resolve(__dirname, "../..");
const theme = process.env.RELAY_QA_THEME || "dark";
const width = Number(process.env.RELAY_QA_WIDTH || 1440);
const out = path.join(root, `qa-output/gemini-ui${process.env.RELAY_QA_THEME ? `-${theme}-${width}` : ""}`);
const renderer = path.join(root, `qa-output/gemini-ui-dist-${theme}-${width}`);
const browserPath = process.env.RELAY_CHROMIUM_PATH || chromium.executablePath();
const now = Date.now();
const variant = (family, effort, quota, hours) => ({
  id: `gemini-4-${family}-${effort}`,
  model: `gemini-4-${family}-${effort}`,
  displayName: `Gemini 4 ${family[0].toUpperCase() + family.slice(1)} (${effort[0].toUpperCase() + effort.slice(1)})`,
  description: "Synthetic browser QA fixture only; not a model permission or quota claim.",
  provider: "gemini", availability: "available", remainingFraction: quota,
  resetsAt: now + hours * 3_600_000,
  defaultReasoningEffort: effort,
  supportedReasoningEfforts: [{ reasoningEffort: effort, description: effort }],
});
const modelsA = [variant("hydrogen", "low", 0.83, 1), variant("hydrogen", "medium", 0.72, 2)];
const modelsB = [variant("hydrogen", "high", 0.41, 3), variant("argon", "medium", 0.29, 4)];
const codexModels = [
  {
    id: "gpt-5.1-codex",
    model: "gpt-5.1-codex",
    displayName: "GPT-5.1 Codex",
    provider: "codex",
    description: "Synthetic Codex browser QA fixture only.",
    defaultReasoningEffort: "medium",
    isDefault: true,
    supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"].map(
      (reasoningEffort) => ({ reasoningEffort, description: reasoningEffort }),
    ),
  },
];
const accounts = [
  {
    id: "google-a",
    identity: "a@example.test",
    label: "Google A",
    email: "a@example.test",
    plan: "plus",
    provider: "gemini",
    gemini: { projectId: "fixture-project-a", tier: "Workspace", models: modelsA, observedAt: now },
    enabled: true,
    status: "ready",
    quotas: {},
    blockedUntil: null,
    failureCount: 0,
  },
  {
    id: "google-b",
    identity: "b@example.test",
    label: "Google B",
    email: "b@example.test",
    plan: "plus",
    provider: "gemini",
    gemini: { projectId: "fixture-project-b", tier: "Workspace", models: modelsB, observedAt: now },
    enabled: true,
    status: "ready",
    quotas: {},
    blockedUntil: null,
    failureCount: 0,
  },
  {
    id: "codex-a",
    identity: "codex@example.test",
    label: "Codex A",
    email: "codex@example.test",
    plan: "plus",
    provider: "codex",
    enabled: true,
    status: "ready",
    quotas: {},
    blockedUntil: null,
    failureCount: 0,
  },
];
const existingJob = {
  id: "33333333-3333-4333-8333-333333333333",
  title: "Synthetic existing Codex conversation", prompt: "Synthetic history",
  cwd: "D:/fixture-only/existing-project", provider: "codex", mode: "cli",
  model: "gpt-5.1-codex", effort: "medium", bucket: "codex", state: "done",
  threadId: "fixture-codex-thread", accountId: "codex-a", sandbox: "workspaceWrite",
  approvalPolicy: "on-request", interactive: true, createdAt: now, updatedAt: now,
  attempts: [], logs: [], failureCount: 0,
};
const existingAttachment = { type: "mention", path: "D:/fixture-only/existing-project/synthetic-reference.txt", name: "synthetic-reference.txt" };
const snapshot = {
  version: 1,
  platform: "linux",
  accounts,
  jobs: [existingJob],
  logs: [],
  settings: {
    cliPath: "codex",
    antigravityCliPath: "agy",
    desktopPath: "",
    pollSeconds: 30,
    retrySeconds: 60,
    resumePrompt: "continue",
    desktop: {},
  },
  cursor: 0,
  approvals: [],
};

async function main() {
  assert.equal(fs.existsSync(browserPath), true, `Chromium missing: ${browserPath}`);
  await fsp.mkdir(out, { recursive: true });
  await fsp.rm(path.join(out, "failure.png"), { force: true });
  await fsp.rm(path.join(out, "report.json"), { force: true });
  await fsp.mkdir(renderer, { recursive: true });
  await build({
    entryPoints: [path.join(root, "src/renderer/App.tsx")],
    outdir: renderer,
    entryNames: "app",
    bundle: true,
    platform: "browser",
    target: "chrome130",
    format: "iife",
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".woff2": "file", ".woff": "file", ".ttf": "file" },
    assetNames: "assets/[name]-[hash]",
  });
  await fsp.copyFile(
    path.join(root, "src/renderer/index.html"),
    path.join(renderer, "index.html"),
  );

  const server = http.createServer((req, res) => {
    const relative = decodeURIComponent((req.url || "/").split("?")[0]).replace(/^\/+/, "");
    const file = path.resolve(renderer, relative || "index.html");
    if (!file.startsWith(renderer)) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader(
      "Content-Type",
      file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "text/html; charset=utf-8",
    );
    fs.createReadStream(file).on("error", () => res.writeHead(404).end()).pipe(res);
  });
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  const page = await browser.newPage({ viewport: { width, height: 1000 } });
  page.setDefaultTimeout(8000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  try {
    await page.addInitScript(({ initialSnapshot, codexCatalog, attachment, theme, width }) => {
      let state = structuredClone(initialSnapshot);
      if (width <= 1150) localStorage.setItem("relay.inspector", "false");
      localStorage.setItem("relay.composer.v2", JSON.stringify({ version: 2, drafts: {}, files: { [state.jobs[0].id]: [attachment] } }));
      const listeners = new Set();
      const chats = new Set();
      const opens = new Set();
      window.qaCalls = [];
      window.qaSubmissions = [];
      window.qaFollowups = [];
      window.qaSwitchCalls = [];
      window.qaNextSwitchError = "";
      window.qaOpenJob = (id) => opens.forEach((fn) => fn(id));
      window.qaSnapshot = () => structuredClone(state);
      window.relay = {
        snapshot: async () => structuredClone(state),
        onSnapshot: (fn) => {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
        onChat: (fn) => {
          chats.add(fn);
          return () => chats.delete(fn);
        },
        onOpenJob: (fn) => { opens.add(fn); return () => opens.delete(fn); },
        command: async (name, args) => {
          window.qaCalls.push({ name, args });
          if (name === "chat.submission.identity") return "11111111-1111-4111-8111-111111111111";
          if (name === "choose.directory") return "D:/fixture-only/no-inference";
          if (name === "desktop.read")
            return { projects: [], schedules: [], preferences: { theme, language: "zh-CN", notifications: true } };
          if (name === "provider.models")
            return structuredClone(state.accounts
                .filter((account) => account.provider === args.provider && account.enabled && account.status === "ready")
                .flatMap((account) => account.gemini?.models || []));
          if (name === "account.models")
            return args === "codex-a" ? structuredClone(codexCatalog) : [];
          if (name === "chat.read") return { items: [], total: 0 };
          if (name === "chat.agent.read") return { items: [], total: 0 };
          if (name === "workspace.files") return [];
          if (name === "workspace.changes") return { files: [], branch: "main", error: "" };
          if (name === "terminal.list") return [];
          if (name === "chat.watch") return;
          if (name === "chat.switchProvider") {
            window.qaSwitchCalls.push(structuredClone(args));
            if (window.qaNextSwitchError) {
              const message = window.qaNextSwitchError;
              window.qaNextSwitchError = "";
              throw new Error(message);
            }
            if (!String(args.model || "").trim()) throw new Error("切换平台必须指定具体模型");
            const index = state.jobs.findIndex((job) => job.id === args.id);
            if (index < 0) throw new Error("会话不存在");
            const current = state.jobs[index];
            const updated = {
              ...current,
              provider: args.provider,
              model: args.model,
              effort: args.effort,
              bucket: args.provider === "gemini" ? (args.model ? `gemini:${args.model}` : "gemini") : "codex",
              updatedAt: Date.now(),
            };
            state.jobs[index] = updated;
            queueMicrotask(() => listeners.forEach((fn) => fn(structuredClone(state))));
            return structuredClone(updated);
          }
          if (name === "chat.submit") {
            const current = state.jobs.find((job) => job.id === args.input.id);
            window.qaFollowups.push(structuredClone({ name, args, jobProvider: current?.provider || "codex" }));
            return { state: "accepted" };
          }
          if (name === "chat.creation.submit") {
            const jobId = `22222222-2222-4222-8222-${String(window.qaSubmissions.length + 1).padStart(12, "0")}`;
            window.qaSubmissions.push(structuredClone({ name, args, jobId }));
            state.jobs.push({ ...structuredClone(args.input), id: jobId, state: "done",
              threadId: `fixture-thread-${jobId}`, createdAt: Date.now(), updatedAt: Date.now(),
              attempts: [], logs: [], failureCount: 0 });
            queueMicrotask(() => listeners.forEach((fn) => fn(structuredClone(state))));
            return { state: "accepted", jobId };
          }
          return undefined;
        },
      };
    }, { initialSnapshot: snapshot, codexCatalog: codexModels, attachment: existingAttachment, theme, width });
    await page.goto(`http://127.0.0.1:${server.address().port}/`, { waitUntil: "networkidle" });
    const composer = page.getByRole("textbox", { name: "消息", exact: true });
    const send = page.locator(".agent-send");
    const dialog = page.getByRole("dialog");
    const tabs = () => dialog.getByRole("group", { name: "模型供应商", exact: true });
    const modelRows = () => dialog.locator(".agent-model-list > button");
    const screenshots = [];
    const capture = async (name) => {
      if (await dialog.isVisible()) {
        const box = await dialog.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 1000, "model menu remains inside viewport");
        assert.equal(await dialog.evaluate(node => node.scrollWidth > node.clientWidth), false, "model menu has no horizontal overflow");
      }
      await page.screenshot({ path: path.join(out, name), fullPage: true });
      screenshots.push(path.relative(root, path.join(out, name)).replaceAll("\\", "/"));
    };
    const openPicker = async () => {
      if (!(await dialog.isVisible())) await page.locator(".agent-model-trigger").click();
      await tabs().getByRole("button", { name: "Codex", exact: true }).waitFor();
      await tabs().getByRole("button", { name: "Antigravity (Gemini)", exact: true }).waitFor();
    };
    const chooseHydrogenHigh = async () => {
      await modelRows().filter({ hasText: "Gemini 4 Hydrogen" }).click();
      const effort = dialog.getByRole("group", { name: "思考强度", exact: true });
      await effort.waitFor();
      assert.equal(await dialog.getAttribute("data-view"), "effort");
      assert.equal(await tabs().getByRole("button", { name: "Codex", exact: true }).count(), 1, "provider tabs remain available in effort view");
      assert.equal(await tabs().getByRole("button", { name: "Antigravity (Gemini)", exact: true }).getAttribute("aria-pressed"), "true");
      assert.deepEqual(await effort.locator("button").evaluateAll((options) => options.map((o) => o.dataset.effort)), ["low", "medium", "high"]);
      await effort.locator('[data-effort="low"]').click();
      await dialog.locator(".model-selected-quota").filter({ hasText: "83%" }).waitFor();
      await effort.locator('[data-effort="medium"]').click();
      await dialog.locator(".model-selected-quota").filter({ hasText: "72%" }).waitFor();
      await effort.locator('[data-effort="high"]').click();
      await dialog.locator(".model-selected-quota").filter({ hasText: "41%" }).waitFor();
      assert.equal(await effort.locator('[aria-pressed="true"]').getAttribute("data-effort"), "high");
      await effort.locator('[data-effort="high"]').press("Home");
      await dialog.locator(".model-selected-quota").filter({ hasText: "83%" }).waitFor();
      await effort.locator('[data-effort="low"]').press("End");
      await dialog.locator(".model-selected-quota").filter({ hasText: "41%" }).waitFor();
    };
    const waitSubmissions = (count) => page.waitForFunction((count) => window.qaSubmissions.length === count, count);
    const waitFollowups = (count) => page.waitForFunction((count) => window.qaFollowups.length === count, count);
    const waitSwitches = (count) => page.waitForFunction((count) => window.qaSwitchCalls.length === count, count);
    const assertGeminiInput = (input, cwd) => {
      assert.equal(input.provider, "gemini");
      assert.equal(input.model, "gemini-4-hydrogen-high");
      assert.equal(input.effort, "high");
      assert.equal(input.bucket, "gemini:gemini-4-hydrogen-high");
      assert.equal(input.cwd, cwd);
    };

    // The draft starts with Codex. Switch through the model popup itself.
    await composer.waitFor();
    await composer.fill("Synthetic new-chat payload");
    await openPicker();
    assert.equal(await tabs().getByRole("button", { name: "Codex", exact: true }).getAttribute("aria-pressed"), "true");
    await dialog.locator('.model-effort-options button').first().waitFor();
    assert.equal(await dialog.getByRole("slider").count(), 0, "Codex uses the same compact effort buttons as Gemini");
    await capture("codex-model-picker.png");
    await tabs().getByRole("button", { name: "Antigravity (Gemini)", exact: true }).click();
    await modelRows().filter({ hasText: "Gemini 4 Hydrogen" }).waitFor();
    assert.equal(await send.isDisabled(), true, "Gemini draft cannot send before choosing a model");
    assert.equal(await modelRows().filter({ hasText: "Gemini 4 Hydrogen" }).count(), 1, "three Hydrogen variants form one family row");
    assert.equal(await modelRows().filter({ hasText: "Gemini 4 Argon" }).count(), 1, "disjoint account B access contributes Argon");
    assert.equal(await modelRows().filter({ hasText: "GPT-5.1 Codex" }).count(), 0);
    assert.equal(await modelRows().count(), 2, "union catalog has two families, not four variant rows");
    await capture("gemini-model-directory.png");
    await chooseHydrogenHigh();
    assert.equal(await send.isDisabled(), false);
    assert.equal(await dialog.getByRole("slider").count(), 0, "Gemini uses its supported effort control");
    await capture("gemini-new-chat.png");
    await page.keyboard.press("Escape");
    await page.locator('.permission-trigger').click();
    await page.getByRole('menuitemradio', { name: '完全访问', exact: true }).click();
    await send.click();
    await waitSubmissions(1);
    let submissions = await page.evaluate(() => window.qaSubmissions);
    assertGeminiInput(submissions[0].args.input, "D:/fixture-only/no-inference");
    assert.equal(submissions[0].args.input.sandbox, 'dangerFullAccess');
    assert.equal(submissions[0].args.input.approvalPolicy, 'never', 'full access must not request user approval');

    // Existing conversation cross-provider main switch retains same job id, draft and attachments.
    await page.evaluate((id) => window.qaOpenJob(id), existingJob.id);
    await page.getByText(existingJob.title, { exact: true }).first().waitFor();
    await composer.fill("Keep the original Codex conversation draft");
    await page.locator(".agent-attachments").getByText(existingAttachment.name, { exact: true }).waitFor();

    // Cancelled picker stages locally without calling switchProvider or changing activeProvider.
    await openPicker();
    await dialog.locator(".model-provider-hint").filter({ hasText: "切换平台会保留当前对话与上下文" }).waitFor();
    assert.equal(await dialog.getByText("新对话").count(), 0);
    await tabs().getByRole("button", { name: "Antigravity (Gemini)", exact: true }).click();
    await modelRows().filter({ hasText: "Gemini 4 Hydrogen" }).waitFor();
    assert.match(await page.locator(".agent-model-trigger").innerText(), /GPT-5\.1 Codex/);
    await composer.click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => window.qaSwitchCalls.length), 0, "cancelled picker must not call chat.switchProvider");
    assert.equal(await page.evaluate(() => localStorage.getItem("relay.lastChat")), existingJob.id);
    assert.equal(await composer.inputValue(), "Keep the original Codex conversation draft");
    assert.equal(await page.locator(".agent-attachments").getByText(existingAttachment.name, { exact: true }).count() > 0, true);
    assert.equal(await send.isDisabled(), false);

    // Failed switch preserves current Codex dialogue, draft, attachment and shows error reason.
    await page.evaluate(() => { window.qaNextSwitchError = "模拟切换失败：仍有运行中子代理"; });
    await openPicker();
    await tabs().getByRole("button", { name: "Antigravity (Gemini)", exact: true }).click();
    await modelRows().filter({ hasText: "Gemini 4 Hydrogen" }).waitFor();
    await modelRows().filter({ hasText: "Gemini 4 Hydrogen" }).click();
    await waitSwitches(1);
    await dialog.locator('.model-switch-error[role="alert"]').filter({ hasText: "模拟切换失败：仍有运行中子代理" }).waitFor();
    assert.equal(await dialog.getAttribute("data-view"), "models");
    await page.locator('.agent-error[role="alert"]').filter({ hasText: "模拟切换失败：仍有运行中子代理" }).waitFor();
    assert.equal((await page.evaluate((id) => window.qaSnapshot().jobs.find((j) => j.id === id), existingJob.id)).provider, "codex");
    await composer.click();
    await dialog.waitFor({ state: "hidden" });
    assert.match(await page.locator(".agent-model-trigger").innerText(), /GPT-5\.1 Codex/);
    assert.equal(await composer.inputValue(), "Keep the original Codex conversation draft");
    assert.equal(await page.locator(".agent-attachments").getByText(existingAttachment.name, { exact: true }).count() > 0, true);

    // Successful Codex -> Gemini switch updates same job id and retains draft + attachment.
    await openPicker();
    await tabs().getByRole("button", { name: "Antigravity (Gemini)", exact: true }).click();
    await modelRows().filter({ hasText: "Gemini 4 Hydrogen" }).waitFor();
    await chooseHydrogenHigh();
    await waitSwitches(2);
    let switchCalls = await page.evaluate(() => window.qaSwitchCalls);
    assert.equal(switchCalls[1].id, existingJob.id);
    assert.equal(switchCalls[1].provider, "gemini");
    assert.equal(await page.evaluate(() => localStorage.getItem("relay.lastChat")), existingJob.id, "switch retains current conversation id");
    assert.equal(await composer.inputValue(), "Keep the original Codex conversation draft", "draft retained on same conversation");
    assert.equal(await page.locator(".agent-attachments").getByText(existingAttachment.name, { exact: true }).count() > 0, true, "attachment retained on same conversation");
    await capture("gemini-from-existing-codex.png");
    await page.keyboard.press("Escape");
    await send.click();
    await waitFollowups(1);
    let followups = await page.evaluate(() => window.qaFollowups);
    assert.equal(followups[0].args.input.id, existingJob.id);
    assert.equal(followups[0].args.input.text, "Keep the original Codex conversation draft");
    assert.equal(followups[0].args.input.model, "gemini-4-hydrogen-high");
    assert.equal(followups[0].args.input.effort, "high");
    assert.deepEqual(followups[0].args.input.attachments, [existingAttachment]);
    assert.equal(followups[0].jobProvider, "gemini");

    // Cancelling staged Codex tab while on Gemini must still send using active Gemini provider.
    await composer.fill("Send with active Gemini after cancelled Codex stage");
    await openPicker();
    await tabs().getByRole("button", { name: "Codex", exact: true }).click();
    await modelRows().filter({ hasText: "GPT-5.1 Codex" }).first().waitFor();
    await composer.click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => window.qaSwitchCalls.length), 2);
    assert.match(await page.locator(".agent-model-trigger").innerText(), /Gemini 4 Hydrogen/);
    await send.click();
    await waitFollowups(2);
    followups = await page.evaluate(() => window.qaFollowups);
    assert.equal(followups[1].args.input.id, existingJob.id);
    assert.equal(followups[1].args.input.model, "gemini-4-hydrogen-high");
    assert.equal(followups[1].jobProvider, "gemini");

    // Reverse same-ID switch Gemini -> Codex via Default row sends concrete model and retains draft.
    await composer.fill("Reverse switch draft retained");
    await openPicker();
    await tabs().getByRole("button", { name: "Codex", exact: true }).click();
    await dialog.locator(".agent-model-default").waitFor();
    assert.equal(await modelRows().filter({ hasText: "Gemini 4" }).count(), 0);
    await dialog.locator(".agent-model-default").click();
    await waitSwitches(3);
    switchCalls = await page.evaluate(() => window.qaSwitchCalls);
    assert.equal(switchCalls[2].id, existingJob.id);
    assert.equal(switchCalls[2].provider, "codex");
    assert.equal(switchCalls[2].model, "gpt-5.1-codex");
    assert.equal(switchCalls[2].effort, "medium");
    assert.equal(await page.evaluate(() => localStorage.getItem("relay.lastChat")), existingJob.id);
    assert.equal(await composer.inputValue(), "Reverse switch draft retained");
    await page.keyboard.press("Escape");
    await send.click();
    await waitFollowups(3);
    followups = await page.evaluate(() => window.qaFollowups);
    assert.equal(followups[2].args.input.id, existingJob.id);
    assert.equal(followups[2].args.input.text, "Reverse switch draft retained");
    assert.equal(followups[2].args.input.model, "gpt-5.1-codex");
    assert.equal(followups[2].jobProvider, "codex");

    await page.getByRole("button", { name: "账户轮换", exact: true }).click();
    const accountList = page.locator(".account-settings-list");
    const cardA = accountList.locator("section").filter({ has: page.getByRole("heading", { name: "Google A", exact: true }) });
    const cardB = accountList.locator("section").filter({ has: page.getByRole("heading", { name: "Google B", exact: true }) });
    await cardA.waitFor();
    await cardB.waitFor();
    assert.equal(await cardA.locator(".gemini-model-group").count(), 1);
    assert.equal(await cardB.locator(".gemini-model-group").count(), 2);
    const hydrogenA = cardA.locator(".gemini-model-group").filter({ hasText: "Gemini 4 Hydrogen" });
    const hydrogenB = cardB.locator(".gemini-model-group").filter({ hasText: "Gemini 4 Hydrogen" });
    assert.equal(await hydrogenA.count(), 1);
    assert.equal(await hydrogenB.count(), 1);
    assert.match(await hydrogenA.locator(".gemini-model-efforts").innerText(), /低|Low|low/);
    assert.match(await hydrogenA.locator(".gemini-model-efforts").innerText(), /中|Medium|medium/);
    assert.doesNotMatch(await hydrogenA.locator(".gemini-model-efforts").innerText(), /高|High|high/);
    assert.match(await hydrogenB.locator(".gemini-model-efforts").innerText(), /高|High|high/);
    await hydrogenA.getByText("各思考强度额度", { exact: true }).click();
    await hydrogenA.getByText(/83%/).waitFor();
    await hydrogenA.getByText(/72%/).waitFor();
    await hydrogenB.getByText(/41%/).waitFor();
    await cardB.getByText(/29%/).waitFor();
    assert.match(await hydrogenA.innerText(), /按思考强度查看额度/);
    assert.equal(await hydrogenA.locator(".gemini-model-quota-details").count(), 1, "different variant quotas remain inspectable");
    await capture("gemini-account-management.png");
    await cardB.scrollIntoViewIfNeeded();
    await capture("gemini-account-management-google-b.png");

    const calls = await page.evaluate(() => window.qaCalls);
    const unionCalls = calls.filter((call) => call.name === "provider.models" && call.args?.provider === "gemini");
    assert.ok(unionCalls.length >= 1, "Gemini requests the provider union catalog");
    assert.ok(calls.some((call) => call.name === "account.models" && call.args === "codex-a"), "Codex catalog fixture resolves without a page closure error");
    assert.equal(calls.some((call) => ["job.add", "chat.start"].includes(call.name)), false, "no live task or inference API called");
    assert.equal(calls.some((call) => ["chat.model", "chat.update", "chat.send", "chat.followup.submit"].includes(call.name)), false, "provider switches never call unrelated job mutation APIs");
    assert.equal(calls.filter((call) => call.name === "chat.creation.submit").length, 1, "only new-chat draft uses chat.creation.submit");
    assert.equal(calls.filter((call) => call.name === "chat.switchProvider").length, 3, "failed switch plus bidirectional switches call chat.switchProvider");
    assert.equal(calls.filter((call) => call.name === "chat.submit").length, 3, "all existing-conversation followups use same-job chat.submit");
    assert.deepEqual(pageErrors, [], "renderer has no uncaught browser errors");
    const finalState = await page.evaluate(() => window.qaSnapshot());
    const finalExisting = finalState.jobs.find((j) => j.id === existingJob.id);
    assert.equal(finalState.jobs.length, 2, "cross-provider switches never create extra jobs");
    assert.equal(finalExisting.title, existingJob.title);
    assert.equal(finalExisting.cwd, existingJob.cwd);
    assert.equal(finalExisting.threadId, existingJob.threadId);
    assert.equal(finalExisting.provider, "codex");
    assert.equal(finalExisting.model, "gpt-5.1-codex");
    const report = {
      passed: [
        "Codex draft switches provider directly through model popup tabs; both popup views retain tabs",
        "Disjoint Google account catalogs union into one Hydrogen family and one Argon family",
        "Gemini send remains disabled until model choice",
        "Both providers use compact effort buttons; click and keyboard selection resolve exact variant model and authentic quota",
        "Hydrogen high submits exact model, effort, bucket and provider through isolated local bridge",
        "Cancelled cross-provider picker preserves active provider, job id, draft, attachment and sends with original active provider",
        "Failed chat.switchProvider displays error reason and preserves current conversation",
        "Existing Codex to Gemini and Gemini to Codex switch on the same job id preserving draft and attachment",
        "Account cards group each family with compact effort labels and distinct per-variant quotas",
        "No uncaught page errors or live job.add/chat.start calls",
      ],
      fixtureAccounts: accounts.map(({ id, provider, email }) => ({ id, provider, email })),
      unionModelIds: [...modelsA, ...modelsB].map((m) => m.id),
      unionCommandCount: unionCalls.length,
      taskOrInferenceCalls: calls.filter((c) => ["job.add", "chat.start"].includes(c.name)).length,
      capturedMockSubmissions: submissions.map(({ args, jobId }) => ({ jobId, ...args.input })),
      capturedMockSwitches: switchCalls,
      capturedMockFollowups: followups.map(({ args, jobProvider }) => ({ jobProvider, ...args.input })),
      sameJobPreserved: true,
      pageErrors,
      screenshots,
    };
    await fsp.writeFile(path.join(out, "report.json"), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    await page.screenshot({ path: path.join(out, "failure.png"), fullPage: true }).catch(() => {});
    throw error;
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
