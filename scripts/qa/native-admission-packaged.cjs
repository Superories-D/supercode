// Actual packaged Electron IPC and durable state, isolated profile, no accounts.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { _electron } = require(process.env.RELAY_PLAYWRIGHT_MODULE || 'playwright');
const root = path.resolve(__dirname, '../..');
const output = path.join(root, 'qa-output');
const version = require('../../package.json').version;

(async () => {
  await fs.mkdir(output, { recursive: true });
  const profile = await fs.mkdtemp(path.join(output, 'packaged-admission-'));
  const workspace = path.join(profile, 'workspace');
  await fs.mkdir(workspace);
  const installed = JSON.parse(await fs.readFile(path.join(output, 'cli-install-native-report.json')));
  const cliPath = JSON.parse(await fs.readFile(path.join(installed.fixture, 'selected-cli.json'))).cli;
  await fs.writeFile(path.join(profile, 'state.json'), JSON.stringify({
    version: 1, accounts: [], jobs: [], logs: [], cursor: 0,
    settings: { cliPath, resetWarmupEnabled: false },
    dispatch: { paused: true, projects: [], updatedAt: Date.now() },
  }));
  await fs.writeFile(path.join(profile, 'desktop.json'), JSON.stringify({
    projects: [], schedules: [],
    preferences: { theme: 'dark', language: 'zh-CN', notifications: false, closeToTray: false },
  }));
  const executablePath = process.env.RELAY_EXECUTABLE || path.join(root, `release/win-unpacked/Supercode.exe`);
  const env = { ...process.env, CODEX_RELAY_DATA_DIR: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const report = { profile, executablePath, modelRequests: 0, errors: [], checks: [] };
  let app, page;
  const command = (name, args) => page.evaluate(({ name, args }) => window.relay.command(name, args), { name, args });
  const snapshot = () => page.evaluate(() => window.relay.snapshot());
  async function launch() {
    app = await _electron.launch({ executablePath, env, timeout: 60000 });
    page = await app.firstWindow();
    page.on('pageerror', error => report.errors.push(error.message));
    await page.locator('.agent-shell').waitFor();
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
    assert.equal(await app.evaluate(({ app }) => app.getVersion()), version);
    assert.equal((await snapshot()).accounts.length, 0);
  }
  async function close() {
    await app.evaluate(({ app }) => app.quit()).catch(() => {});
    await app.close();
    app = undefined;
  }
  try {
    await launch();
    const installationId = await command('chat.submission.identity');
    const creation = { installationId, requestId: randomUUID(), input: {
      title: 'Packaged durable admission', prompt: 'Account-free fixture; never infer', cwd: workspace,
      mode: 'cli', model: '', effort: '', bucket: 'codex', sandbox: 'workspaceWrite',
      approvalPolicy: 'on-request', interactive: true,
      deliveryChecks: [{ kind: 'file', path: 'result.txt', label: 'Result', minBytes: 1 }],
    } };
    const accepted = await command('chat.creation.submit', creation);
    assert.equal(accepted.state, 'accepted');
    assert.deepEqual(await command('chat.creation.submit', creation), accepted);
    assert.equal((await snapshot()).jobs.length, 1);
    let job = (await snapshot()).jobs[0];
    assert.equal(job.delivery.checks[0].path, 'result.txt');
    const followup = { installationId, requestId: randomUUID(), controlRevision: job.controlRevision || 0,
      input: { id: job.id, text: 'One durable follow-up', attachments: [], action: 'queue' } };
    assert.deepEqual(await command('chat.submit', followup), { state: 'accepted' });
    assert.deepEqual(await command('chat.submit', followup), { state: 'accepted' });
    await command('job.control', { id: job.id, action: 'pause' });
    job = (await snapshot()).jobs[0];
    assert.equal(job.state, 'paused');
    assert.equal(job.messageReceipts.filter(receipt => receipt.id === followup.requestId).length, 1);
    const staleFollowup = { ...followup, requestId: randomUUID() };
    assert.equal((await command('chat.submit', staleFollowup)).code, 'control');
    const cancelled = { ...creation, requestId: randomUUID() };
    assert.equal((await command('chat.creation.cancel', cancelled)).code, 'cancelled');
    report.checks.push('Real creation/follow-up IPC deduplicates and preserves delivery criteria', 'Later pause rejects stale unaccepted follow-ups');
    await close();
    await launch();
    assert.equal(await command('chat.submission.identity'), installationId);
    assert.deepEqual(await command('chat.creation.submit', creation), accepted);
    assert.deepEqual(await command('chat.submit', followup), { state: 'accepted' });
    assert.equal((await command('chat.creation.submit', cancelled)).code, 'cancelled');
    job = (await snapshot()).jobs[0];
    assert.equal((await snapshot()).jobs.length, 1);
    assert.equal(job.state, 'paused');
    assert.equal(job.messageReceipts.filter(receipt => receipt.id === followup.requestId).length, 1);
    assert.deepEqual(report.errors, []);
    report.checks.push('Restart retains identity, accepted receipts, cancellation and later pause');
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed'; report.failure = String(error); throw error;
  } finally {
    if (app) await close();
    await fs.writeFile(path.join(output, 'native-admission-packaged-report.json'), JSON.stringify(report, null, 2));
  }
  console.log(JSON.stringify(report));
})().catch(error => { console.error(error); process.exitCode = 1; });
