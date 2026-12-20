// Real production UI bundles with synthetic IPC / loopback HTTP. No native or model E2E.
const fs = require('node:fs/promises'), path = require('node:path'), http = require('node:http'), net = require('node:net');
const assert = require('node:assert/strict'), { spawn } = require('node:child_process'), { pathToFileURL } = require('node:url');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../..'), output = path.join(root, 'qa-output/team-execution-ui');

function teamFixture({ theme = 'dark' } = {}) {
  const now = Date.now(), id = '11111111-1111-4111-8111-111111111111', cwd = 'C:\\Synthetic\\team-ui';
  const calls = [], job = { id, cwd, title: 'Synthetic Team Execution UI', prompt: 'Synthetic QA only', state: 'completed', mode: 'cli', model: 'gpt-6-astra', effort: 'high', sandbox: 'workspaceWrite', approvalPolicy: 'on-request', bucket: 'codex', rotations: 0, interactive: true, multiAgent: true, createdAt: now, updatedAt: now };
  const snapshot = { version: 1, platform: 'win32', cursor: 0, logs: [], approvals: [], accounts: [], settings: { cliPath: 'codex', desktop: {}, resetWarmupEnabled: false }, jobs: [job] };
  const desktop = { projects: [{ id: 'synthetic-project', name: 'Synthetic QA', cwd }], schedules: [], preferences: { theme, language: 'zh-CN', notifications: false } };
  let enabled = false, version = 0, contracts = [];
  const rows = () => contracts.map((contract, i) => ({ id: contract.id, revision: contract.revision, objective: contract.objective, state: ['accepted', 'produced', 'blocked', 'waiting'][i] || 'ready', dependencies: contract.dependsOn, scope: contract.scope, blockers: i === 2 ? [{ code: 'scope_conflict', message: 'Synthetic scope conflict: backend waits for frontend', taskId: 'frontend', scope: 'src/backend', conflictingScope: 'src/frontend', action: 'conflict' }] : i === 3 ? [{ code: 'dependency', message: 'Synthetic review waits for accepted implementation', taskId: 'frontend', action: 'dependency' }] : [], hasReport: i < 2, hasClaims: i === 0, ...(i < 2 ? { agentId: 'synthetic-agent-' + i, attemptId: 'synthetic-attempt-' + i, process: 'exited' } : {}), usage: { reliable: false, measured: false, durationMs: 0 } }));
  const preview = () => enabled ? { enabled, teamId: 'synthetic-team', version, generatedAt: now, paused: true, executable: [], executableCount: 0, waitingCount: 2, totalTasks: contracts.length, waiting: rows().filter(r => r.blockers.length).map(r => ({ taskId: r.id, reasons: r.blockers })), tasks: rows(), stateToken: 'synthetic-readonly-v' + version } : { enabled: false, version: 0, executable: [], waiting: [], tasks: [] };
  async function command(name, args = {}) {
    calls.push({ name, args: structuredClone(args) });
    if (/^(job\.add|workflow\.add|chat\.(send|submit|creation\.submit|goal\.create|agent\.open))$/.test(name) || name === 'team.control' || name === 'windows.verification.start') throw Error('QA forbids dispatch/model execution');
    if (name === 'team.preview') return structuredClone(preview());
    if (name === 'team.plan') {
      if (args.title?.startsWith('QA_REJECT')) throw Error('Synthetic plan persistence rejected; draft must remain');
      if (!args.requestId || args.expectedVersion !== version || !Array.isArray(args.tasks) || !args.tasks.length) throw Error('Invalid synthetic plan command envelope');
      for (const t of args.tasks) if (!t.id || !Number.isInteger(t.revision) || !t.objective || !Array.isArray(t.inputs) || !Array.isArray(t.dependsOn) || !Array.isArray(t.artifacts) || !Array.isArray(t.conditions) || !['read', 'write', 'undeclared'].includes(t.scope?.mode)) throw Error('Invalid synthetic contract schema');
      contracts = structuredClone(args.tasks); enabled = true; version++;
      return { version, requestId: args.requestId };
    }
    if (name === 'team.read') {
      if (args.kind === 'context') {
        const second = !!args.cursor;
        return { available: true, snapshot: 'synthetic-context-' + args.source, records: [{ id: 'record-' + (second ? 2 : 1), source: args.source, fingerprint: (second ? 'b' : 'a').repeat(64), text: second ? 'Synthetic context second page' : 'Synthetic context first page', reference: 'synthetic:context', offset: 0, complete: true }], totalRecords: 2, ...(!second ? { nextCursor: { snapshot: 'synthetic-context-' + args.source, index: 1, offset: 0 } } : {}) };
      }
      const i = contracts.findIndex(t => t.id === args.taskId);
      if (args.kind === 'task') return { version, task: { ...rows()[i], contract: contracts[i], artifacts: [], attemptCount: i < 2 ? 1 : 0, claimCount: i === 0 ? 1 : 0, acceptanceCount: i === 0 ? 1 : 0 } };
      return { version, items: [], offset: args.offset || 0, total: 0 };
    }
    if (name === 'windows.verification.read') return { available: false, issues: ['Synthetic remote WindowsVerification unavailable'], runs: [], dispatchReady: true, recipes: { revision: 0, recipes: [] }, domains: [] };
    if (name === 'desktop.read') return structuredClone(desktop);
    if (name === 'desktop.preferences') { Object.assign(desktop.preferences, args); return structuredClone(desktop); }
    if (name === 'chat.read') return { items: [{ id: 'synthetic-message', at: now, role: 'assistant', kind: 'message', text: 'Synthetic QA conversation. No model was called.', status: 'completed' }], total: 1 };
    if (name === 'chat.submission.identity') return '99999999-9999-4999-8999-999999999999';
    if (name === 'cli.status' || name === 'cli.ensure') return { phase: 'ready', version: 'synthetic', updatedAt: now };
    if (name === 'models.list' || name === 'workspace.files' || name === 'account.models') return [];
    if (name === 'workspace.changes') return { root: cwd, branch: 'synthetic', files: [] };
    if (name === 'assets.list' || name === 'chat.assets') return { files: [], images: [], sources: [] };
    return undefined;
  }
  return { id, calls, snapshot: () => structuredClone(snapshot), command, state: () => ({ enabled, version, contracts: structuredClone(contracts) }) };
}

async function host() {
  const { app, BrowserWindow, ipcMain } = require('electron'), config = JSON.parse(process.env.RELAY_TEAM_UI_CONFIG);
  const profile = path.resolve(config.profile);
  if (!profile.startsWith(output + path.sep)) throw Error('Profile must remain under own QA output');
  app.setName('Team Execution isolated QA'); app.setPath('userData', profile); app.setPath('sessionData', profile); app.setPath('crashDumps', path.join(profile, 'crashes')); app.setAppLogsPath(path.join(profile, 'logs'));
  app.disableHardwareAcceleration(); await app.whenReady();
  const win = new BrowserWindow({ width: config.width, height: config.height, useContentSize: true, show: false, frame: false, webPreferences: { preload: config.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true } });
  ipcMain.handle('team-qa-capture', async (_event, filename) => { if (!/^[a-z0-9-]+\.png$/.test(filename)) throw Error('Invalid QA screenshot name'); const capture = await win.capturePage({ x: 0, y: 0, width: config.width, height: config.height }, { stayHidden: true, stayAwake: true }); const bytes = capture.toPNG(); await fs.writeFile(path.join(output, filename), bytes); return { bytes: bytes.length, ...capture.getSize() }; });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.session.setPermissionRequestHandler((_w, _p, done) => done(false));
  win.webContents.session.webRequest.onBeforeRequest((req, done) => done({ cancel: !/^(file|data|devtools|about):/.test(req.url) && !req.url.startsWith(config.origin + '/') }));
  await win.loadURL('about:blank');
  app.on('window-all-closed', () => app.quit());
}

async function fakeServer(backend, version) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname.startsWith('/api/')) {
        if (req.headers.authorization !== 'Bearer synthetic-team-ui-only') { res.writeHead(401).end('{}'); return; }
        if (url.pathname === '/api/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }); res.write('data: ' + JSON.stringify(backend.snapshot()) + '\n\n'); const timer = setInterval(() => res.write(': synthetic heartbeat\n\n'), 10000); req.on('close', () => clearInterval(timer)); return; }
        res.setHeader('Content-Type', 'application/json');
        if (url.pathname === '/api/meta') { res.end(JSON.stringify({ serverId: '22222222-2222-4222-8222-222222222222', build: { version }, workspaces: ['C:\\Synthetic\\team-ui'] })); return; }
        if (url.pathname === '/api/command' && req.method === 'POST') { let raw = ''; for await (const chunk of req) { raw += chunk; if (raw.length > 1000000) throw Error('QA payload too large'); } const { name, args } = JSON.parse(raw); res.end(JSON.stringify({ result: await backend.command(name, args) })); return; }
        res.writeHead(404).end('{}'); return;
      }
      const base = path.join(root, 'dist/server/ui'), file = path.resolve(base, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
      if (!file.startsWith(base + path.sep)) { res.writeHead(403).end(); return; }
      res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.woff2') ? 'font/woff2' : 'text/html'); res.end(await fs.readFile(file));
    } catch (e) { res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: e.message })); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return { origin: 'http://127.0.0.1:' + server.address().port, close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
}

async function connect(port, child) {
  const { Driver } = require('./windows-commercial-ui.cjs'), WebSocket = require('ws');
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw Error('Isolated Electron exited: ' + child.exitCode);
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json(), page = pages.find(p => p.type === 'page');
      if (page) { const socket = new WebSocket(page.webSocketDebuggerUrl); await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); }); const driver = new Driver(socket); await driver.call('Runtime.enable'); await driver.call('Page.enable'); return driver; }
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('No isolated Electron debugging target');
}

async function clickText(driver, scope, label) {
  const expr = `(()=>{const b=[...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find(b=>b.textContent.trim()===${JSON.stringify(label)});if(!b||b.disabled||!b.getClientRects().length)return false;b.scrollIntoView({block:'nearest'});b.click();return true})()`;
  await driver.until(expr);
}
async function fill(driver, selector, text) {
  await driver.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('QA input missing');e.focus();const p=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(p,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
}

async function exercise(driver, surface, calls, capture) {
  await driver.until("!!document.querySelector('.team-execution')");
  await driver.until("document.querySelector('.team-execution').textContent.includes('尚未建立任务图')");
  await clickText(driver, '.team-execution', '编辑任务图');
  const selector = '.team-editor textarea[aria-label="任务图 JSON"]';
  const sample = await driver.evaluate(`document.querySelector(${JSON.stringify(selector)}).value`), plan = JSON.parse(sample);
  assert.equal(plan.tasks.length, 4); plan.title = 'Synthetic schema-valid task graph';
  const draft = JSON.stringify(plan, null, 2); await fill(driver, selector, draft);
  await clickText(driver, '.team-execution', '保存任务图');
  await driver.until("document.querySelectorAll('.team-task-row').length===4");
  const recorded = await calls(), save = recorded.find(c => c.name === 'team.plan');
  assert(save?.args.requestId && save.args.expectedVersion === 0); assert.deepEqual(save.args.tasks, plan.tasks);
  await clickText(driver, '.team-execution', '编辑任务图');
  const rows = await driver.evaluate("[...document.querySelectorAll('.team-task-row')].map(e=>e.textContent)");
  assert(rows[0].includes('已验收') && rows[1].includes('已产出') && rows[2].includes('受阻') && rows[2].includes('Synthetic scope conflict'));
  const contrast = await driver.evaluate(`(()=>{const rgb=c=>c.match(/[0-9.]+/g).map(Number), luminance=c=>rgb(c).slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[.2126,.7152,.0722][i],0);return ['.team-execution header strong','.team-task-row strong','.team-task-row .team-blocker'].map(selector=>{const element=document.querySelector(selector),foreground=getComputedStyle(element).color;let parent=element,background='rgb(255,255,255)';while(parent){const color=getComputedStyle(parent).backgroundColor,parts=rgb(color);if(parts.length===3||parts[3]>0.99){background=color;break}parent=parent.parentElement}const a=luminance(foreground),b=luminance(background);return {selector,foreground,background,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)}})})()`);
  const before = (await calls()).length; await clickText(driver, '.team-execution', '刷新预览');
  await driver.until("document.querySelectorAll('.team-task-row').length===4");
  await new Promise(resolve => setTimeout(resolve, 120));
  const refreshCalls = (await calls()).slice(before); assert(refreshCalls.some(c => c.name === 'team.preview')); assert(!refreshCalls.some(c => /^team\.(plan|control|claim|recheck|budget|repair)$/.test(c.name)), 'Refresh must be read-only');
  await capture(surface + '-panel');
  await driver.click('.team-task-row:nth-child(2)');
  await driver.until("document.querySelector('.team-task-detail pre')?.textContent.includes('frontend')");
  await clickText(driver, '.team-task-detail', '上下文');
  await driver.until("document.querySelector('.team-task-detail pre')?.textContent.includes('Synthetic context first page')");
  await clickText(driver, '.team-task-detail', '下一页');
  await driver.until("document.querySelector('.team-task-detail pre')?.textContent.includes('Synthetic context second page')");
  await clickText(driver, '.team-task-detail', '上一页');
  await driver.until("document.querySelector('.team-task-detail pre')?.textContent.includes('Synthetic context first page')");
  if (surface === 'remote') {
    await clickText(driver, '.team-task-detail', '证据与验收');
    await clickText(driver, '.team-task-detail', '真实验收执行台');
    await driver.until("[...document.querySelectorAll('.team-task-detail [role=status]')].some(e=>e.textContent.includes('Synthetic remote WindowsVerification unavailable'))");
    assert(!(await calls()).some(c => c.name === 'windows.verification.start'));
    await capture(surface + '-unavailable');
  } else await capture(surface + '-context');
  await clickText(driver, '.team-execution', '编辑任务图'); plan.title = 'QA_REJECT keep this exact edited draft';
  const failedDraft = JSON.stringify(plan, null, 2); await fill(driver, selector, failedDraft);
  await clickText(driver, '.team-execution', '保存任务图');
  await driver.until("document.querySelector('.team-error')?.textContent.includes('Synthetic plan persistence rejected')");
  assert.equal(await driver.evaluate(`document.querySelector(${JSON.stringify(selector)}).value`), failedDraft);
  assert.equal(await driver.evaluate("localStorage.getItem('relay.team.plan.11111111-1111-4111-8111-111111111111')"), failedDraft);
  await capture(surface + '-draft-retained');
  const dimensions = await driver.evaluate("({width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,bodyWidth:document.body.scrollWidth,panelWidth:document.querySelector('.team-execution').getBoundingClientRect().width})");
  assert(dimensions.scrollWidth <= dimensions.width + 2 && dimensions.bodyWidth <= dimensions.width + 2, 'Full page horizontal overflow: ' + JSON.stringify(dimensions));
  assert(dimensions.panelWidth > 200, 'Team panel must have usable width');
  assert.deepEqual(await driver.evaluate('window.__teamUiErrors || []'), []);
  return { surface, dimensions, contrast, visualPassed: contrast.every(row => row.ratio >= 4.5), checks: ['production-entry', 'schema-valid-plan-save', 'read-only-preview-refresh', 'accepted-produced-blocked-rendering', 'contract-context-pagination', 'failed-save-draft-retained', ...(surface === 'remote' ? ['WindowsVerification-unavailable-feedback'] : []), 'no-page-horizontal-overflow', 'no-JS-exceptions'], calls: await calls(), passed: true };
}

async function run() {
  await fs.mkdir(output, { recursive: true });
  const version = require('../../package.json').version, report = { schemaVersion: 1, sourceVersion: version, status: 'running', mode: 'production-desktop-and-remote-bundles-synthetic-IPC-and-HTTP', nativeE2E: false, realModelRequests: 0, realUserDataRead: false, hiddenElectron: true, layouts: [], limitations: ['IPC and HTTP responses, task state progression, context and verification availability are synthetic.', 'No native task scheduler, model, real process execution or actual Windows verification is exercised.', 'Remote production UI has a fixed dark theme; light900 applies to desktop.'] };
  const { fixture } = require('./workspace-visual.cjs'), { extendWindowsFixture } = require('./windows-commercial-fixture.cjs');
  try {
    report.bundles = [];
    for (const directory of ['dist/renderer', 'dist/server/ui']) for (const file of (await fs.readdir(path.join(root, directory))).filter(file => /\.(js|css|html)$/.test(file))) { const relative = directory + '/' + file, bytes = await fs.readFile(path.join(root, relative)); report.bundles.push({ file: relative, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }); }
    for (const [theme, width, height] of [['dark', 1440, 1000], ['light', 900, 900]]) {
      const backend = teamFixture({ theme }), server = await fakeServer(backend, version), profile = await fs.mkdtemp(path.join(output, 'profile-' + theme + '-')), preload = path.join(profile, 'preload.cjs');
      await fs.writeFile(preload, `const {contextBridge,ipcRenderer}=require('electron');\n(${fixture.toString()})(${JSON.stringify({ theme, language: 'zh-CN' })});\n(${extendWindowsFixture.toString()})(${JSON.stringify({ version })});\nconst qa=(${teamFixture.toString()})(${JSON.stringify({ theme })}), original=window.relay.command;\nwindow.relay.snapshot=async()=>qa.snapshot();window.relay.command=async(name,args)=>{const result=await qa.command(name,args);return result===undefined?original(name,args):result};localStorage.setItem('relay.inspector','false');\ncontextBridge.exposeInMainWorld('relay',window.relay);contextBridge.exposeInMainWorld('teamQa',{calls:()=>JSON.parse(JSON.stringify(qa.calls)),capture:name=>ipcRenderer.invoke('team-qa-capture',name)});\n`);
      const listener = net.createServer(); await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve)); const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
      const env = { ...process.env, RELAY_TEAM_UI_CONFIG: JSON.stringify({ profile, preload, width, height, origin: server.origin }) }; delete env.ELECTRON_RUN_AS_NODE;
      const child = spawn(require('electron'), [__filename, `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', '--disable-gpu'], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let driver, stderr = '', stage = 'launch'; child.stdout.resume(); child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-6000); });
      const layout = { theme, width, height, profile: path.relative(root, profile), surfaces: [], passed: false };
      try {
        driver = await connect(port, child);
        driver.consoleErrors = [];
        driver.socket.on('message', raw => { const event = JSON.parse(raw.toString()); if (event.method === 'Runtime.consoleAPICalled' && event.params.type === 'error') driver.consoleErrors.push(event.params.args.map(a => a.description || a.value).join(' ')); });
        await driver.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await driver.call('Page.addScriptToEvaluateOnNewDocument', { source: "window.__teamUiErrors=[];addEventListener('error',e=>__teamUiErrors.push(e.message));addEventListener('unhandledrejection',e=>__teamUiErrors.push(String(e.reason)));sessionStorage.setItem('relay.remote.language','zh-CN');" });
        const capture = async label => { stage = label; await driver.evaluate("(async()=>{await document.fonts.ready;for(const a of document.getAnimations()){if(a.effect?.getComputedTiming().iterations!==Infinity){try{a.finish()}catch{}}}await new Promise(r=>setTimeout(r,80));})()"); const image = await driver.evaluate(`window.teamQa.capture(${JSON.stringify(`${theme}-${width}-${label}.png`)})`); assert(image.bytes > 2000 && image.width === width && image.height === height, 'Hidden screenshot must cover the requested viewport: ' + JSON.stringify(image)); };
        stage = 'desktop-entry'; await driver.call('Page.navigate', { url: pathToFileURL(path.join(root, 'dist/renderer/index.html')).href });
        await driver.until("!!document.querySelector('.agent-shell')");
        await driver.until(`document.querySelector('.desktop-shell')?.dataset.colorScheme===${JSON.stringify(theme)}`);
        await driver.click('[aria-label="会话信息"]'); await clickText(driver, '.workbench-tab-list', '代理');
        layout.surfaces.push(await exercise(driver, 'desktop', () => driver.evaluate('window.teamQa.calls()'), capture));
        stage = 'remote-entry'; await driver.call('Page.navigate', { url: server.origin + '/' });
        await driver.until("!!document.querySelector('.connect-card input[type=password]')");
        await fill(driver, '.connect-card input[type=password]', 'synthetic-team-ui-only'); await driver.click('.connect-card button[type=submit]');
        await driver.click('.remote-task-list button');
        layout.surfaces.push(await exercise(driver, 'remote', async () => structuredClone(backend.calls), capture));
        assert.deepEqual(driver.errors, []); assert.deepEqual(driver.consoleErrors, []); layout.rendererErrors = driver.errors; layout.consoleErrors = driver.consoleErrors; layout.functionalPassed = true; layout.passed = layout.surfaces.every(surface => surface.visualPassed);
        layout.visualFindings = layout.surfaces.flatMap(surface => surface.contrast.filter(row => row.ratio < 4.5).map(row => ({ surface: surface.surface, ...row, issue: 'Team text or blocker contrast is below 4.5' })));
      } catch (error) { layout.error = `${stage}: ${error.message}`; layout.stderr = stderr; if (driver) { layout.rendererErrors = driver.errors; layout.consoleErrors = driver.consoleErrors; await fs.writeFile(path.join(output, `${theme}-${width}-failure-dom.json`), JSON.stringify(await driver.evaluate("({url:location.href,text:document.body.innerText,html:document.body.innerHTML,errors:window.__teamUiErrors,calls:window.teamQa?.calls()})").catch(() => ({})), null, 2)); const shot = await driver.call('Page.captureScreenshot', { format: 'png' }).catch(() => null); if (shot) await fs.writeFile(path.join(output, `${theme}-${width}-failure.png`), Buffer.from(shot.data, 'base64')); } }
      finally { if (driver) await driver.call('Browser.close').catch(() => {}); if (child.exitCode === null) await new Promise(resolve => { const timer = setTimeout(resolve, 2000); child.once('exit', () => { clearTimeout(timer); resolve(); }); }); driver?.close(); if (child.exitCode === null) child.kill(); await server.close(); report.layouts.push(layout); }
    }
    report.status = report.layouts.every(l => l.passed) ? 'passed' : 'failed';
    report.functionalStatus = report.layouts.every(l => l.functionalPassed) ? 'passed' : 'failed';
    report.visualStatus = report.layouts.every(l => l.surfaces.length === 2 && l.surfaces.every(s => s.visualPassed)) ? 'passed' : 'failed';
    for (const bundle of report.bundles) assert.equal(createHash('sha256').update(await fs.readFile(path.join(root, bundle.file))).digest('hex'), bundle.sha256, 'UI bundle changed during QA: ' + bundle.file);
  } catch (error) { report.status = 'failed'; report.error = error.stack; }
  report.finishedAt = new Date().toISOString(); await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  await fs.writeFile(path.join(output, 'report.md'), `Team Execution production UI validation: ${report.status}\n\nReal desktop and remote dist bundles were loaded in two sequential hidden Electron processes, with isolated profiles and synthetic IPC / loopback HTTP. Native E2E: false. Real model requests: 0. No real user data or credentials were read.\n\nFunctional: ${report.functionalStatus || 'failed'}. Visual: ${report.visualStatus || 'failed'}.\n\n${report.layouts.map(layout => `${layout.theme} ${layout.width}×${layout.height}: ${layout.passed ? 'passed' : 'failed'}${layout.error ? ' — ' + layout.error : ''}\n${layout.surfaces.map(surface => `- ${surface.surface}: page width ${surface.dimensions.scrollWidth}/${surface.dimensions.width}; primary text contrast ${surface.contrast.map(row => row.ratio.toFixed(2)).join(', ')}; ${surface.checks.join(', ')}`).join('\n')}`).join('\n\n')}\n\nRemote production UI is fixed dark; light900 refers to the desktop theme. Synthetic task outcomes are fixture data, not proof of scheduler, process, model, or actual Windows verification correctness. See report.json for bundle SHA256 provenance, request records, computed contrast, and exceptions.\n`);
  console.log(JSON.stringify({ status: report.status, report: path.join(output, 'report.json'), layouts: report.layouts.map(l => ({ theme: l.theme, width: l.width, passed: l.passed, error: l.error })) }, null, 2));
  if (report.status !== 'passed') process.exitCode = 1;
}
if (process.versions.electron) void host().catch(error => { console.error(error.stack); require('electron').app.exit(1); });
else if (require.main === module) void run().catch(error => { console.error(error.stack); process.exitCode = 1; });
module.exports = { teamFixture };
