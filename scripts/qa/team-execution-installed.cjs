// Bounded smoke test of the INSTALLED Supercode executable: real backend, preload, IPC and renderer.
// Isolated CODEX_RELAY_DATA_DIR under qa-output, accounts:[], dispatch paused, no model requests.
// Usage: node scripts/qa/team-execution-installed.cjs [exePath]
const fs = require('node:fs'), fsp = fs.promises, path = require('node:path'), net = require('node:net');
const assert = require('node:assert/strict'), crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const { Driver } = require('./windows-commercial-ui.cjs');
const EXE = process.argv[2] || process.env.RELAY_QA_EXE || path.join(process.env.LOCALAPPDATA || path.join(require('node:os').homedir(), 'AppData', 'Local'), 'Programs', 'Supercode', 'Supercode.exe');
const LONG_TITLE = process.env.RELAY_QA_LONG_TITLE === '1'; // extra completed job with 1100+ char title; main UI job stays short
const HIDDEN = '--relay-start-minimized'; // START_HIDDEN_ARGUMENT in src/main/windows-startup.ts
const out = path.join(root, 'qa-output', 'installed-team-smoke');
const run = 'run-' + Date.now();
const base = path.join(out, run), data = path.join(base, 'data'), work = path.join(base, 'workspace');
const JOB = '5a5a5a5a-1111-4222-8333-' + crypto.randomBytes(6).toString('hex');
const report = { schemaVersion: 1, run, exe: EXE, hiddenArg: HIDDEN, modelRequests: 0, accounts: 0, checks: [], limitations: [], status: 'running' };
const check = (name, detail) => { report.checks.push({ name, ok: true, ...(detail ? { detail } : {}) }); console.log('ok -', name); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pids = new Set();

const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
const readState = () => JSON.parse(fs.readFileSync(path.join(data, 'state.json'), 'utf8'));
const persistedTeam = () => readState().jobs.find(j => j.id === JOB)?.teamExecution;
const digest = v => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex');

async function seed() {
  await fsp.mkdir(work, { recursive: true }); await fsp.mkdir(data, { recursive: true });
  await fsp.writeFile(path.join(work, 'README.txt'), 'throwaway QA workspace\n');
  const now = Date.now();
  const job = { id: JOB, cwd: work, title: 'Installed Team Smoke', prompt: 'QA fixture only', state: 'completed', mode: 'cli', model: 'gpt-5', effort: 'high', sandbox: 'workspaceWrite', approvalPolicy: 'on-request', bucket: 'codex', rotations: 0, interactive: true, multiAgent: true, createdAt: now, updatedAt: now };
  const jobs = [job];
  if (LONG_TITLE) jobs.push({ ...job, id: '6b6b6b6b-1111-4222-8333-' + crypto.randomBytes(6).toString('hex'), title: 'Historical ' + 'x'.repeat(1100), createdAt: now - 1000, updatedAt: now - 1000 });
  const state = { version: 1, accounts: [], jobs, logs: [], cursor: 0, dispatch: { paused: true, projects: [], updatedAt: now } };
  await fsp.writeFile(path.join(data, 'desktop.json'), JSON.stringify({ projects: [{ id: '7c7c7c7c-1111-4222-8333-' + crypto.randomBytes(6).toString('hex'), name: 'QA', cwd: work }], schedules: [], preferences: { theme: 'dark', notifications: false, language: 'zh-CN', startMinimized: true } }));
  await fsp.writeFile(path.join(data, 'state.json'), JSON.stringify(state, null, 2));
}

async function launch() {
  const port = await freePort();
  const env = { ...process.env, CODEX_RELAY_DATA_DIR: data }; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(EXE, [HIDDEN, `--remote-debugging-port=${port}`, '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion'], { env, windowsHide: true, stdio: 'ignore', detached: false });
  pids.add(child.pid); let exited = false; child.on('exit', () => { exited = true; });
  const WebSocket = require('ws'), deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    if (exited) throw Error('installed app exited early');
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json();
      const page = pages.find(p => p.type === 'page' && /^(file|app):/.test(p.url));
      if (page) {
        const url = new URL(page.webSocketDebuggerUrl);
        assert(url.hostname === '127.0.0.1' && Number(url.port) === port, 'unexpected debug endpoint');
        const socket = new WebSocket(url.toString(), { handshakeTimeout: 3000 });
        await new Promise((res, rej) => { socket.once('open', res); socket.once('error', rej); });
        const driver = new Driver(socket); await driver.call('Runtime.enable');
        await driver.until('!!(window.relay&&window.relay.command)', 30000);
        return { child, driver, port };
      }
    } catch (e) { if (/unexpected debug/.test(e.message)) throw e; }
    await sleep(250);
  }
  throw Error('installed app did not expose renderer');
}
function stop(app) {
  try { app.driver.close(); } catch {}
  if (app.child.pid && app.child.exitCode === null) spawnSync('taskkill', ['/PID', String(app.child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
}
const cmd = (app, name, args) => app.driver.evaluate(`window.relay.command(${JSON.stringify(name)},${JSON.stringify({ id: JOB, ...args })}).then(v=>({ok:true,v}),e=>({ok:false,e:String(e&&e.message||e)}))`);
async function ok(app, name, args) { const r = await cmd(app, name, args); assert(r.ok, `${name} failed: ${r.e}`); return r.v; }
async function bad(app, name, args, re) { const r = await cmd(app, name, args); assert(!r.ok, `${name} unexpectedly succeeded`); if (re) assert(re.test(r.e), `${name} wrong error: ${r.e}`); return r.e; }

const task = (i, deps = []) => ({ id: 't' + i, revision: 1, objective: 'Smoke task ' + i, dependsOn: deps.map(d => ({ taskId: 't' + d, condition: 'accepted' })) });
const N = 45;
const tasks = Array.from({ length: N }, (_, i) => task(i, i ? [i - 1] : []));

async function recording(app, label) {
  let phase, last;
  for (let i = 0; i < 40; i++) {
    last = await app.driver.evaluate(`window.relay.command('operations.read',{}).then(v=>({phase:v&&v.recording&&v.recording.phase,pending:v&&v.recording&&v.recording.pending}),e=>({error:String(e&&e.message||e).slice(0,160)}))`);
    phase = last.phase; if (phase === 'recording') break; await sleep(250);
  }
  (report.recording ||= {})[label] = last; report.longTitle = LONG_TITLE;
  if (phase !== 'recording') {
    report.checks.push({ name: (LONG_TITLE ? 'long-title: ' : '') + 'operations.read.recording.phase=' + phase + ' (' + label + ')', ok: false, detail: JSON.stringify(last) });
    if (LONG_TITLE) report.longTitleRecordingFailed = true;
  }
  assert.equal(phase, 'recording', 'operations.read.recording.phase=' + phase + ' ' + JSON.stringify(last));
  check('operations.read.recording.phase=recording (' + label + ')');
}
async function phase1(app) {
  await recording(app, 'first-launch');
  const plan = { requestId: 'plan-1', expectedVersion: 0, title: 'Installed smoke graph', tasks };
  const r1 = await ok(app, 'team.plan', plan);
  const v1 = r1.version ?? r1.receipt?.version; assert(Number.isInteger(v1) && v1 > 0, 'plan receipt has no version: ' + JSON.stringify(r1).slice(0, 300));
  const afterPlan = digest(persistedTeam()); assert(persistedTeam().tasks.length === N, 'plan not persisted');
  check('team.plan saved + persisted to disk', { version: v1, tasks: N });
  const r2 = await ok(app, 'team.plan', plan);
  assert.equal(digest(persistedTeam()), afterPlan, 'idempotent repeat mutated persisted team');
  assert.equal(r2.version ?? r2.receipt?.version, v1);
  check('idempotent repeated requestId returns same receipt, no mutation');
  await bad(app, 'team.plan', { ...plan, requestId: 'plan-1' , title: 'different payload' }, null).then(e => check('same requestId + different payload rejected', e.slice(0, 120)));
  assert.equal(digest(persistedTeam()), afterPlan);
  // pagination + read
  const p1 = await ok(app, 'team.preview', { offset: 0, limit: 20 });
  assert.equal(p1.tasks.length, 20); assert.equal(p1.totalTasks ?? N, N); assert(p1.nextOffset === 20, 'nextOffset ' + p1.nextOffset);
  const p3 = await ok(app, 'team.preview', { offset: 40, limit: 20 });
  assert.equal(p3.tasks.length, N - 40); assert.equal(p3.nextOffset, undefined);
  assert.equal(p1.tasks[0].id, 't0'); assert.equal(p3.tasks[0].id, 't40');
  check('team.preview pagination', { first: p1.tasks.length, last: p3.tasks.length, executable: p1.executableCount });
  const page = await ok(app, 'team.read', { kind: 'tasks', offset: 10, limit: 5 });
  assert.equal(page.items.length, 5); assert.equal(page.total, N);
  const detail = await ok(app, 'team.read', { kind: 'task', taskId: 't7' });
  assert(JSON.stringify(detail).includes('Smoke task 7'));
  check('team.read tasks page + task detail');
  // stale + cycle
  const cur = persistedTeam().revision; assert(cur >= v1);
  const stale = await bad(app, 'team.plan', { requestId: 'stale-1', expectedVersion: cur + 7, tasks: [task(900)] });
  assert.equal(digest(persistedTeam()), afterPlan); check('stale version rejected, persisted unchanged', stale.slice(0, 120));
  const cyc = await cmd(app, 'team.plan', { requestId: 'cycle-1', expectedVersion: cur, tasks: [{ ...task(100), id: 'ca', dependsOn: [{ taskId: 'cb', condition: 'accepted' }] }, { ...task(101), id: 'cb', dependsOn: [{ taskId: 'ca', condition: 'accepted' }] }] });
  if (cyc.ok) { report.checks.push({ name: 'cyclic dependency', ok: false, detail: 'ACCEPTED: ' + JSON.stringify(cyc.v).slice(0, 200) }); throw Error('cyclic dependency plan was accepted'); }
  assert.equal(digest(persistedTeam()), afterPlan, 'cycle mutated persisted team');
  check('cyclic dependency rejected, persisted unchanged', cyc.e.slice(0, 120));
  // budget
  const rules = { enabled: true, capacity: 2, maxAttempts: 7, maxReportedTokens: 123456, unknownTokens: 'block' };
  await ok(app, 'team.budget', { requestId: 'budget-1', expectedVersion: persistedTeam().revision, rules });
  assert.deepEqual(persistedTeam().budget.rules, rules); assert((await ok(app, 'team.preview', {})).budget.rules.maxAttempts === 7);
  const bv = persistedTeam().revision;
  await bad(app, 'team.budget', { requestId: 'budget-2', expectedVersion: 0, rules: { ...rules, capacity: 1 } });
  assert.deepEqual(persistedTeam().budget.rules, rules); assert.equal(persistedTeam().revision, bv);
  await bad(app, 'team.budget', { requestId: 'budget-3', expectedVersion: bv, rules: { ...rules, capacity: 99 } });
  check('budget edit persisted; stale + invalid budget rejected');
  // pause
  await ok(app, 'team.control', { requestId: 'pause-1', expectedVersion: persistedTeam().revision, action: 'pause' });
  assert.equal(persistedTeam().paused, true); check('team pause persisted');
  return { rules, revision: persistedTeam().revision };
}

async function phase2(app, expect) {
  await recording(app, 'after-restart');
  const t = persistedTeam(); assert.equal(t.tasks.length, N); assert.equal(t.revision, expect.revision);
  assert.deepEqual(t.budget.rules, expect.rules); assert.equal(t.paused, true);
  const pre = await ok(app, 'team.preview', { limit: 5 });
  assert.equal(pre.paused, true); assert.equal(pre.version, expect.revision); assert.deepEqual(pre.budget.rules, expect.rules);
  assert.equal(readState().accounts.length, 0); assert.equal(readState().dispatch.paused, true);
  check('after restart: graph, budget, pause persisted via real IPC; accounts empty, dispatch paused');
  // replay of an earlier request after restart is still idempotent
  const before = digest(persistedTeam());
  await ok(app, 'team.plan', { requestId: 'plan-1', expectedVersion: 0, title: 'Installed smoke graph', tasks });
  assert.equal(digest(persistedTeam()), before); check('idempotent plan replay survives restart');
  // cancel one task (sticky)
  await ok(app, 'team.control', { requestId: 'cancel-1', expectedVersion: persistedTeam().revision, action: 'cancel', taskId: 't44', revision: 1 });
  const row = persistedTeam().tasks.find(x => x.id === 't44');
  assert(JSON.stringify(row).includes('cancel'), 'cancel not recorded'); assert.equal(persistedTeam().paused, true);
  check('cancel of one task persisted; team stays paused');
}

async function ui(app) {
  const d = app.driver; let stage = 'start', reached = false, text = 0, rows = 0;
  const clickTab = label => d.until(`(()=>{const b=[...document.querySelectorAll('.workbench-tab-list button')].find(b=>b.textContent.trim()===${JSON.stringify(label)});if(!b||b.disabled||!b.getClientRects().length)return false;b.click();return true})()`, 15000);
  const clickButtonText = label => d.until(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.includes(${JSON.stringify(label)})&&!b.disabled&&b.getClientRects().length);if(!b)return false;b.click();return true})()`, 15000);
  try {
    stage = 'open-all-sessions'; await d.until("!!document.querySelector('.agent-shell')", 20000);
    // Windows opens on the mission workspace (sidebar hidden); click visible "查看项目全部会话" to open TaskCenter, then click the fixture job card.
    await clickButtonText('\u67e5\u770b\u9879\u76ee\u5168\u90e8\u4f1a\u8bdd');
    stage = 'select-job'; await d.click(`article[data-job-id="${JOB}"] .task-card-title button`);
    stage = 'session-info'; await d.click('[aria-label="\u4f1a\u8bdd\u4fe1\u606f"]');
    stage = 'agents-tab'; await clickTab('\u4ee3\u7406');
    stage = 'team-panel'; await d.until("!!document.querySelector('.team-execution')", 15000);
    await d.until("document.querySelectorAll('.team-task-row').length>0", 15000);
    reached = true; text = await d.evaluate("document.querySelector('.team-execution').textContent.length");
    rows = await d.evaluate("document.querySelectorAll('.team-task-row').length");
  } catch (e) { report.limitations.push('UI stage ' + stage + ' failed: ' + e.message.slice(0, 200)); report.uiDiagnostics = await d.evaluate("({vis:document.visibilityState,shell:[...document.querySelectorAll('[class*=shell]')].map(e=>e.className).slice(0,5),threads:[...document.querySelectorAll('.agent-thread')].map(e=>e.title),projects:document.querySelectorAll('.agent-project').length,text:document.body.innerText.slice(0,400)})").catch(x => String(x)); }
  let shot = null;
  try {
    const r = await d.call('Page.captureScreenshot', { format: 'png', fromSurface: false });
    shot = path.join(base, 'team-entry.png'); await fsp.writeFile(shot, Buffer.from(r.data, 'base64'));
    report.screenshotAudit = await d.evaluate(`(async()=>{const img=new Image();img.src=${JSON.stringify('data:image/png;base64,') }+${JSON.stringify(r.data)};await img.decode();const canvas=document.createElement('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;const ctx=canvas.getContext('2d');ctx.drawImage(img,0,0);const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;let black=0,total=0;for(let i=0;i<pixels.length;i+=64){total++;if(pixels[i]<8&&pixels[i+1]<8&&pixels[i+2]<8)black++;}const blackFraction=black/total;return{width:canvas.width,height:canvas.height,blackFraction,usable:blackFraction<0.98};})()`);
    if (!report.screenshotAudit.usable) report.limitations.push('Hidden-window screenshot is nearly black; it is not visual acceptance evidence. DOM interaction checks remain separate.');
  } catch (e) { report.limitations.push('hidden-window screenshot failed (optional): ' + e.message); }
  report.ui = { teamPanelReached: reached, taskRows: rows, teamPanelTextLength: text, screenshot: shot, rendererExceptions: d.errors.length };
  assert(reached, 'real UI team panel NOT reached (stage ' + stage + ')');
  check('real UI: sidebar thread -> session info -> agents tab -> .team-execution with task rows', { rows, screenshot: !!shot });
}
(async () => {
  let app; let failed;
  try {
    assert(fs.existsSync(EXE), 'installed exe missing');
    report.version = JSON.parse(require('@electron/asar').extractFile(path.join(path.dirname(EXE), 'resources', 'app.asar'), 'package.json')).version;
    await seed(); app = await launch(); report.firstPid = app.child.pid;
    const expect = await phase1(app);
    stop(app); await sleep(1500);
    app = await launch(); report.secondPid = app.child.pid;
    await phase2(app, expect);
    await ui(app);
    report.functionalStatus = 'passed';
    report.visualStatus = report.screenshotAudit?.usable ? 'screenshot-available-not-visually-reviewed' : 'unavailable-hidden-window';
    report.status = report.screenshotAudit?.usable ? 'passed' : 'passed-with-limitations';
  } catch (e) { report.status = 'failed'; report.error = String(e.stack || e).split(/\r?\n/).slice(0, 6).join('\n'); failed = e; }
  finally { if (app) stop(app); }
  report.limitations.push('No model/account/native task execution: accounts empty, dispatch paused. Covers IPC/service/persistence/renderer only.', 'Team commands go through window.relay.command in the installed renderer (real preload + main IPC).');
  report.cleanup = [...pids].map(p => { const r = spawnSync('tasklist', ['/FI', `PID eq ${p}`, '/NH'], { encoding: 'utf8', windowsHide: true }); return { pid: p, stillRunning: new RegExp('\\b' + p + '\\b').test(r.stdout) }; });
  await fsp.mkdir(out, { recursive: true }); await fsp.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ status: report.status, error: report.error, checks: report.checks.length, ui: report.ui, cleanup: report.cleanup }, null, 2));
  process.exit(failed ? 1 : 0);
})();
