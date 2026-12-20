// Production renderer + real durable Windows services. Only model Workers and
// unrelated desktop settings are synthetic. No Codex or network access is used.
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict'), net = require('node:net');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../..');

async function fixtureHost() {
  const { app, BrowserWindow, ipcMain } = require('electron');
  const config = JSON.parse(process.env.RELAY_MISSION_QA_CONFIG || '{}');
  if (!path.isAbsolute(config.profile || '') || !path.basename(config.profile).startsWith('relay-ui-fixture-')) throw Error('Isolated mission QA profile required');
  app.setName('Supercode Mission Acceptance'); app.setPath('userData', config.profile); app.disableHardwareAcceleration();
  await app.whenReady();
  const win = new BrowserWindow({ width: config.width, height: config.height, useContentSize: true, frame: false, show: false, backgroundColor: '#171918',
    webPreferences: { preload: config.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false } });
  const { missionBackend } = require(config.backend);
  console.error('Mission QA: initializing durable services');
  const changed = snapshot => { if (!win.webContents.isDestroyed()) win.webContents.send('qa:snapshot', snapshot); };
  const backendOptions = { seed: config.seed !== false, migrationArchive: config.migrationArchive };
  let backend = await missionBackend(config.profile, changed, backendOptions), restarting = false, loseReply = '', cancelFeedbackExport = false, failFeedbackDetail = false;
  ipcMain.handle('qa:lose-reply', (_event, name) => { if (!['windows.workbench.review.submit'].includes(name)) throw Error('Unsupported fixture reply loss'); loseReply = name; });
  ipcMain.handle('qa:cancel-feedback-export', () => { cancelFeedbackExport = true; });
  ipcMain.handle('qa:fail-feedback-detail', () => { failFeedbackDetail = true; });
  console.error('Mission QA: loading production renderer');
  ipcMain.handle('qa:snapshot', () => backend.snapshot());
  ipcMain.handle('qa:command', async (_event, name, args) => {
    if (restarting) throw Error('QA backend is restarting');
    if (cancelFeedbackExport && name === 'windows.feedback.export') { cancelFeedbackExport = false; return { canceled: true }; }
    if (failFeedbackDetail && name === 'windows.feedback.detail') { failFeedbackDetail = false; throw Error('QA simulated source detail read failure; original feedback is retained'); }
    if (name === 'qa.restart') {
      restarting = true;
      try { await backend.close(); backend = await missionBackend(config.profile, changed, backendOptions); changed(backend.snapshot()); return backend.snapshot(); }
      finally { restarting = false; }
    }
    const value = await backend.command(name, args);
    if (loseReply === name) { loseReply = ''; throw Error('QA simulated reply loss after real durable commit'); }
    return value;
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  win.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: !/^(file|data|devtools|blob):/.test(request.url) }));
  const downloads = path.join(config.profile, 'downloads'); await fs.mkdir(downloads, { recursive: true });
  win.webContents.session.on('will-download', (event, item) => {
    const filename = item.getFilename();
    if (!/^feedback-[a-f0-9-]{36}\.json$/.test(filename)) { event.preventDefault(); return; }
    item.setSavePath(path.join(downloads, filename));
  });
  await win.loadFile(path.join(root, 'dist/renderer/index.html')); win.show();
  app.on('window-all-closed', () => app.quit());
}

async function connect(port, child, launchError) {
  const { Driver } = require('./windows-commercial-ui.cjs'), WebSocket = require('ws');
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (launchError()) throw launchError();
    if (child.exitCode !== null) throw Error('QA Electron exited ' + child.exitCode);
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json();
      const page = pages.find(page => page.type === 'page' && page.url.startsWith('file:'));
      if (page) {
        const url = new URL(page.webSocketDebuggerUrl);
        if (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1' || Number(url.port) !== port) throw Error('Unexpected QA endpoint');
        const socket = new WebSocket(url.toString(), { handshakeTimeout: 3000 });
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        const driver = new Driver(socket); await driver.call('Runtime.enable'); return driver;
      }
    } catch (error) { if (/Unexpected QA/.test(error.message)) throw error; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('QA Electron did not expose its renderer');
}

async function acceptance() {
  const { fixture } = require('./workspace-visual.cjs'), { extendWindowsFixture } = require('./windows-commercial-fixture.cjs');
  const version = require('../../package.json').version, output = path.join(root, 'qa-output'); await fs.mkdir(output, { recursive: true });
  const report = { schemaVersion: 1, sourceVersion: version, hostPlatform: process.platform, mode: 'production-renderer-real-durable-services-synthetic-worker', nativeWindowsVerification: false,
    modelRequests: 0, nativeDialogVerification: false, archiveWriter: 'test-classic-zip', layouts: [], checks: [], status: 'running' };
  const layouts = [['dark', 'zh-CN', 1440, 1000], ['light', 'zh-CN', 900, 850], ['dark', 'en', 900, 850], ['light', 'ja', 1100, 900], ['dark', 'zh-TW', 1000, 850]]
    .filter(([, language]) => !process.env.RELAY_QA_LANGUAGE || language === process.env.RELAY_QA_LANGUAGE)
    .filter((_, index) => !process.env.RELAY_QA_FIRST_ONLY || index === 0);
  let migrationArchiveBytes;
  try {
    for (const [theme, language, width, height, fresh = false] of layouts) {
      const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-ui-fixture-')), backend = path.join(profile, 'backend.cjs'), preload = path.join(profile, 'preload.cjs');
      const migrationArchive = fresh ? path.join(profile, 'offline-source.zip') : undefined;
      if (fresh) { assert(migrationArchiveBytes, 'Fresh restore requires the previously exported real ZIP'); await fs.writeFile(migrationArchive, migrationArchiveBytes, { flag: 'wx' }); }
      await require('esbuild').build({ entryPoints: [path.join(__dirname, 'windows-mission-backend.ts')], outfile: backend, bundle: true, platform: 'node', format: 'cjs', target: 'node22', logLevel: 'silent' });
      await fs.writeFile(preload, `const {contextBridge,ipcRenderer}=require('electron');\n(${fixture.toString()})(${JSON.stringify({ theme, language })});\n(${extendWindowsFixture.toString()})(${JSON.stringify({ version })});\nconst oldCommand=window.relay.command;\nwindow.relay.snapshot=()=>ipcRenderer.invoke('qa:snapshot');\nwindow.relay.onSnapshot=fn=>{const handler=(_event,value)=>fn(value);ipcRenderer.on('qa:snapshot',handler);return()=>ipcRenderer.removeListener('qa:snapshot',handler)};\nwindow.relay.command=(name,args)=>/^(windows\\.(workbench|context|playbooks|projectSetup|verification|workActions|workBatches|projectBudgets|workviews|continuity|navigation|routines|blueprints|baselines|traceability|runComparisons|deliveries|milestones|migration|storage|consistency|evidenceSearch|feedback)\\.|delivery\\.|operations\\.read$|chat\\.read$|choose\\.directory$)/.test(name)?ipcRenderer.invoke('qa:command',name,args):oldCommand(name,args);\ncontextBridge.exposeInMainWorld('relay',window.relay);\ncontextBridge.exposeInMainWorld('qa',{metrics:()=>ipcRenderer.invoke('qa:command','qa.metrics'),restart:()=>ipcRenderer.invoke('qa:command','qa.restart'),loseNextReply:name=>ipcRenderer.invoke('qa:lose-reply',name),selectFeedback:path=>ipcRenderer.invoke('qa:command','qa.feedback.select',{path}),cancelFeedbackExport:()=>ipcRenderer.invoke('qa:cancel-feedback-export'),failFeedbackDetail:()=>ipcRenderer.invoke('qa:fail-feedback-detail')});\n`);
      const listener = net.createServer(); await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve)); const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
      const env = { ...process.env, RELAY_MISSION_QA_CONFIG: JSON.stringify({ profile, preload, backend, width, height, seed: !fresh, migrationArchive }) }; delete env.ELECTRON_RUN_AS_NODE;
      const flags = process.platform === 'linux' && process.env.RELAY_UI_QA_HEADLESS === '1' ? ['--ozone-platform=headless', '--disable-gpu', '--disable-dev-shm-usage', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])] : [];
      const child = spawn(require('electron'), [__filename, `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', ...flags], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let driver, launchError, stderr = '', stage = 'launch'; const shots = [];
      child.once('error', error => { launchError = error; }); child.stdout.resume(); child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-6000); });
      try {
        driver = await connect(port, child, () => launchError);
        await driver.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }); await driver.call('Page.bringToFront');
        const screenshot = async label => {
          stage = label; console.log(`[mission-qa] ${theme}/${language}/${width}: ${label}`);
          await driver.evaluate("(async()=>{await Promise.race([document.fonts.ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('QA fonts timeout')),5000))]);for(const a of document.getAnimations()){if(a.effect?.getComputedTiming().iterations!==Infinity){try{a.finish()}catch{}}}await new Promise(resolve=>setTimeout(resolve,40));})()");
          assert.equal(await driver.evaluate('document.documentElement.scrollWidth>innerWidth+2'), false, 'No horizontal overflow at ' + label);
          assert.equal(await driver.evaluate("document.querySelector('[data-testid=windows-navigation-issue]')?.textContent||''"), '', 'No unexpected navigation/history failure at ' + label);
          const result = await driver.call('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false, clip: { x: 0, y: 0, width, height, scale: 1 } });
          const bytes = Buffer.from(result.data, 'base64'); assert(bytes.length > 2000 && bytes.readUInt32BE(16) === width && bytes.readUInt32BE(20) === height, 'Full viewport screenshot required');
          const filename = `windows-mission-${theme}-${language}-${width}-${label}.png`; await fs.writeFile(path.join(output, filename), bytes); shots.push(filename);
        };
        const input = async (selector, value) => {
          await driver.until(`!!document.querySelector(${JSON.stringify(selector)})&&!document.querySelector(${JSON.stringify(selector)}).disabled`);
          await driver.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled)throw Error('Input unavailable');e.focus();const prototype=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:e instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event(e instanceof HTMLSelectElement?'change':'input',{bubbles:true}));})()`);
        };
        const button = async (scope, text) => {
          const expression = `(()=>{const e=[...document.querySelectorAll(${JSON.stringify(scope + ' button')})].find(e=>e.textContent.trim()===${JSON.stringify(text)}&&!e.disabled&&e.getClientRects().length);if(!e)return false;e.click();return true})()`;
          await driver.until(expression);
        };
        await driver.until("!!document.querySelector('.agent-shell')");
        const journeys = require('./windows-mission-journeys.cjs'), journeyContext = { driver, input, button, screenshot, report, profile, rendererFile: path.join(root, 'dist/renderer/index.html') };
        if (fresh) {
          stage = 'fresh-empty-restore'; await journeys.freshRestoreJourney(journeyContext);
        } else {
        await driver.click('[data-testid="windows-home-button"]'); await driver.until("!!document.querySelector('[data-testid=windows-mission-control] [data-work-id]')");
        assert.deepEqual(await driver.evaluate('({width:innerWidth,height:innerHeight})'), { width, height });
        await screenshot('workspace');
        await driver.evaluate("[...document.querySelectorAll('[data-work-id]')].find(e=>e.textContent.includes('交付 Windows 桌面工作区')).click()");
        await driver.until("!!document.querySelector('[data-testid=mission-work-detail]')"); await screenshot('goal');
        await driver.click('#wmc-tab-plan'); await screenshot('plan');
        await driver.click('#wmc-tab-context'); await driver.until("!!document.querySelector('.wc-toolbar')"); await screenshot('context');
        stage = 'navigation-overviews-tools'; await journeys.navigationSmoke(journeyContext);
        if (language === 'zh-CN' && theme === 'dark') {
          stage = 'navigation-draft-guard'; await journeys.draftGuardJourney(journeyContext);
          stage = 'context-knowledge';
          await driver.click('.wc-tabs button:nth-child(2)'); await button('.windows-context-panel', '记录新决策');
          await input('.wc-editor input', '原生工作流的验收依据'); await input('.wc-editor textarea', '必须保存固定输入、真实文件证据和明确接受记录。'); await driver.click('.wc-editor button[type=submit]');
          await driver.until("!!document.querySelector('.wc-note-title') && !document.querySelector('.wc-editor')");
          await driver.click('.wc-tabs button:nth-child(1)'); await button('.wc-toolbar', '制作上下文包');
          await input('.wc-dialog input:not([type=checkbox])', '本次执行的固定来源'); await input('.wc-dialog textarea', 'specification.md'); await driver.click('.wc-dialog input[type=checkbox]');
          await button('.wc-dialog', '读取并预览完整内容'); await driver.until("!!document.querySelector('.wc-contents')"); await screenshot('context-preview');
          await button('.wc-dialog', '保存固定版本'); await driver.until("!!document.querySelector('.wc-dialog code') && !document.querySelector('.wc-dialog textarea')");
          await driver.key('Escape'); await driver.until("!document.querySelector('dialog[open]')"); await button('.wc-pack', '用于本目标');
          await driver.until("document.querySelector('.wmc-unsaved')?.textContent.includes('尚未保存')"); await button('.wmc-work-actions', '保存修改');
          await driver.until("!document.querySelector('.wmc-unsaved')");
          stage = 'prepare'; await driver.click('[data-testid=mission-prepare]'); await driver.until("!!document.querySelector('[data-testid=mission-run-preview]')");
          let metrics = await driver.evaluate('window.qa.metrics()'); assert.equal(metrics.jobs.length, 3); assert.equal(metrics.syntheticWorkers, 0); assert(metrics.jobs.every(job => job.state === 'paused'));
          assert(metrics.jobs.every(job => job.prompt.includes('原生工作流的验收依据')), 'Actual frozen inputs must include the explicitly selected knowledge');
          const workId = metrics.workbench.items.find(item => item.title === '交付 Windows 桌面工作区').id, runId = metrics.workbench.items.find(item => item.id === workId).runs[0].id;
          await screenshot('frozen-input'); await button('[data-testid=mission-run-preview]', '关闭并保留准备结果');
          stage = 'restart-prepared'; await driver.evaluate('window.qa.restart()'); await driver.call('Page.reload'); await driver.until("!!document.querySelector('[data-testid=windows-home-button]')"); await driver.click('[data-testid=windows-home-button]');
          await driver.until(`!!document.querySelector('[data-work-id="${workId}"]')`); await driver.click(`[data-work-id="${workId}"]`); await driver.click('#wmc-tab-runs');
          metrics = await driver.evaluate('window.qa.metrics()'); assert.equal(metrics.jobs.length, 3); assert.equal(metrics.workbench.items.find(item => item.id === workId).runs[0].id, runId); assert.equal(metrics.syntheticWorkers, 0);
          await button('.wmc-run-summary', '核对并启动'); await driver.click('[data-testid=mission-start]'); await driver.until("!document.querySelector('[data-testid=mission-run-preview]')");
          stage = 'dependency-gate'; await driver.until("(async()=>{const m=await window.qa.metrics();return m.jobs.filter(j=>j.state==='completed').length===2&&m.jobs.filter(j=>j.state==='paused').length===1})()", 40000);
          await button('.wmc-run-heading', ''); // Refresh icon has no visible text.
          await driver.until("[...document.querySelectorAll('.wmc-inline-actions button')].some(e=>e.textContent.includes('确认这个阶段'))"); await screenshot('awaiting-human-gate');
          await driver.evaluate("[...document.querySelectorAll('.wmc-inline-actions button')].find(e=>e.textContent.includes('确认这个阶段')).scrollIntoView({block:'center'})"); await screenshot('human-stage-gate');
          await button('[data-testid=mission-execution]', '确认这个阶段'); await input('.wmc-modal textarea', '前置阶段已核对，允许最终交付审阅。'); await button('.wmc-modal', '确认并允许这个阶段');
          await driver.until("(async()=>{const m=await window.qa.metrics();return m.jobs.every(j=>j.state==='completed')})()", 40000);
          await driver.click('#wmc-tab-review'); await driver.until("!!document.querySelector('[data-testid=mission-review-form]')");
          await driver.until("!document.querySelector('[data-testid=mission-review-form] textarea').disabled");
          metrics = await driver.evaluate('window.qa.metrics()'); assert.equal(metrics.workbench.runViews.find(view => view.runId === runId).state, 'awaiting-review', 'Completed model tasks cannot accept the goal');
          assert.equal(await driver.evaluate("document.querySelector('.wmc-review-criteria select').value"), 'unverified');
          await screenshot('review-required');
          await driver.evaluate("document.querySelector('[data-testid=mission-review-form]').scrollIntoView({block:'center'})"); await screenshot('review-criteria');
          await input('.wmc-review-form textarea', 'QA_REVIEW_DRAFT preserved through tab and process reload.');
          await driver.click('#wmc-tab-plan'); await driver.click('#wmc-tab-review');
          assert.equal(await driver.evaluate("document.querySelector('.wmc-review-form textarea').value.includes('QA_REVIEW_DRAFT')"), true);
          await driver.call('Page.reload'); await driver.until("!!document.querySelector('[data-testid=windows-home-button]')"); await driver.click('[data-testid=windows-home-button]'); await driver.until("!!document.querySelector('.wmc-review-form textarea')&&!document.querySelector('.wmc-review-form textarea').disabled");
          assert.equal(await driver.evaluate("document.querySelector('.wmc-review-form textarea').value.includes('QA_REVIEW_DRAFT')"), true, 'Review draft survives renderer restart');
          const criterionCount = await driver.evaluate("document.querySelectorAll('.wmc-review-criteria select').length");
          for (let criterion = 0; criterion < criterionCount; criterion++) await input(`.wmc-review-criteria label:nth-child(${criterion + 1}) select`, 'accepted'); await input('.wmc-review-form .wmc-field-grid select', 'accept');
          await input('.wmc-review-form textarea', '已逐项检查冻结输入、阶段完成状态和固定资料。本次为持久化与交互验收夹具，未调用模型。'); await driver.evaluate("window.qa.loseNextReply('windows.workbench.review.submit')"); await driver.click('.wmc-review-form button[type=submit]');
          await driver.until("!!document.querySelector('[data-testid=mission-pending-execution]') && document.querySelector('[data-testid=mission-pending-execution] button')&&!document.querySelector('[data-testid=mission-pending-execution] button').disabled");
          await screenshot('review-lost-reply'); await button('[data-testid=mission-pending-execution]', '重试原请求'); await driver.until("!document.querySelector('[data-testid=mission-pending-execution]')");
          await driver.until("document.querySelector('.wmc-run-state.accepted')!==null"); await screenshot('accepted');
          metrics = await driver.evaluate('window.qa.metrics()'); assert.equal(metrics.workbench.runViews.find(view => view.runId === runId).state, 'accepted'); assert.equal(metrics.modelRequests, 0); assert.equal(metrics.workbench.items.find(item => item.id === workId).reviews.length, 1, 'Lost reply retry must not duplicate the accepted review');
          assert.equal(metrics.context.notes.length, 1); assert.equal(metrics.context.packs.length, 1); assert.equal(metrics.syntheticWorkers, 3);
          report.checks.push('Explicit knowledge snapshot survives service restart', 'Prepare creates paused stable jobs without execution', 'Dependency stages cannot bypass the human gate', 'Completed jobs remain awaiting review until explicit criteria acceptance', 'Accepted review persists in the real service');
          await button('.wmc-work-list footer', '项目工具'); await driver.until("!!document.querySelector('[data-testid=windows-project-setup]')"); await button('.windows-project-setup header', '检查当前项目');
          await driver.until("!!document.querySelector('.wps-checks')"); await screenshot('project-readiness');
          await driver.key('Escape');
          stage = 'durable-delivery-journey'; const exported = await journeys.durableDeliveryJourney(journeyContext, workId, runId);
          assert(path.resolve(exported.destination).startsWith(profile + path.sep), 'Migration export remains inside its isolated profile');
          migrationArchiveBytes = await fs.readFile(exported.destination);
          assert.equal(require('node:crypto').createHash('sha256').update(migrationArchiveBytes).digest('hex'), exported.sha256, 'Fresh install receives the exact UI-exported archive');
          layouts.push(['light', 'zh-CN', 900, 850, true]);
        } else {
          await driver.click('#wmc-tab-review'); await screenshot('review-empty');
          await driver.click('.wmc-work-list footer button:first-child'); await driver.until("!!document.querySelector('[data-testid=windows-project-setup]')"); await screenshot('project-tools'); await driver.key('Escape');
        }
        }
        assert.deepEqual(driver.errors, [], 'No uncaught renderer errors');
        report.layouts.push({ theme, language, width, height, ...(fresh ? { scenario: 'fresh-install-offline-restore' } : {}), screenshots: shots, rendererErrors: driver.errors, passed: true });
      } catch (error) {
        await fs.writeFile(path.join(output, 'windows-mission-failure.json'), JSON.stringify({ stage, error: error.message, stderr }, null, 2));
        if (driver) {
          try {
            const state = await driver.evaluate("({text:document.body.innerText.slice(-18000),dialogs:document.querySelectorAll('dialog[open]').length,errors:[...document.querySelectorAll('[role=alert]')].map(e=>e.textContent),pendingWorkview:sessionStorage.getItem('relay.windows.workviews.pending.v1')})");
            await fs.writeFile(path.join(output, 'windows-mission-failure.json'), JSON.stringify({ stage, state, stderr }, null, 2));
            const shot = await driver.call('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false, clip: {x:0,y:0,width,height,scale:1} }); await fs.writeFile(path.join(output, 'windows-mission-failure.png'), Buffer.from(shot.data, 'base64'));
          } catch {}
        }
        report.layouts.push({ theme, language, width, height, stage, passed: false, error: error.message }); throw error;
      } finally {
        driver?.close(); if (child.exitCode === null) child.kill();
        if (child.exitCode === null) await new Promise(resolve => { const timer = setTimeout(resolve, 3000); child.once('exit', () => { clearTimeout(timer); resolve(); }); });
        if (child.exitCode !== null) await fs.rm(profile, { recursive: true, force: true });
      }
    }
    report.status = 'passed'; console.log(JSON.stringify(report, null, 2));
  } catch (error) { report.status = 'failed'; report.error = error.message; throw error; }
  finally { await fs.writeFile(path.join(output, 'windows-mission-ui.json'), JSON.stringify(report, null, 2)); }
}

if (process.versions.electron) void fixtureHost().catch(error => { console.error(error); require('electron').app.exit(1); });
else if (require.main === module) void acceptance().catch(error => { console.error(error); process.exitCode = 1; });
