// Production renderer in an isolated Electron shell with a synthetic IPC bridge.
// Uses the project's existing Electron + ws dependencies, no browser download.
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const assert = require('node:assert/strict'), net = require('node:net');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '../..');

async function fixtureHost() {
  const { app, BrowserWindow } = require('electron');
  const config = JSON.parse(process.env.RELAY_UI_QA_CONFIG || '{}');
  if (!path.isAbsolute(config.profile || '') || !path.basename(config.profile).startsWith('relay-ui-fixture-')) throw Error('An isolated QA profile is required');
  app.setName('Supercode UI Acceptance'); app.setPath('userData', config.profile);
  app.disableHardwareAcceleration();
  await app.whenReady();
  const win = new BrowserWindow({ width: config.width, height: config.height, useContentSize: true, frame: false, show: false, backgroundColor: '#171918', webPreferences: { preload: config.preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.session.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  win.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: !/^(file|data|devtools):/.test(request.url) }));
  await win.loadFile(path.join(root, 'dist/renderer/index.html')); win.show();
  app.on('window-all-closed', () => app.quit());
}

class Driver {
  constructor(socket) {
    this.socket = socket; this.pending = new Map(); this.sequence = 0; this.errors = [];
    socket.on('message', raw => {
      const message = JSON.parse(raw.toString());
      if (message.method === 'Runtime.exceptionThrown') this.errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
      const pending = this.pending.get(message.id);
      if (pending) { this.pending.delete(message.id); clearTimeout(pending.timer); message.error ? pending.reject(Error(message.error.message)) : pending.resolve(message.result); }
    });
    socket.on('close', () => { for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(Error('QA renderer disconnected')); } this.pending.clear(); });
  }
  call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.sequence, timer = setTimeout(() => { this.pending.delete(id); reject(Error('QA CDP timeout: ' + method)); }, 12000);
      this.pending.set(id, { resolve, reject, timer }); this.socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }
  async until(expression, timeout = 12000) {
    const deadline = Date.now() + timeout;
    do { if (await this.evaluate(expression)) return; await new Promise(resolve => setTimeout(resolve, 80)); } while (Date.now() < deadline);
    throw Error('UI condition not reached: ' + expression);
  }
  async click(selector) {
    await this.until(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return !!e&&!e.disabled&&!!e.getClientRects().length})()`);
    const found = await this.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e||e.disabled||!e.getClientRects().length)return false;e.click();return true})()`);
    assert(found, 'Clickable UI element missing: ' + selector);
  }
  async key(key, modifiers = 0, code) {
    const virtual = key === 'Escape' ? 27 : key === 'Enter' ? 13 : key === 'P' ? 80 : key === ',' ? 188 : undefined;
    await this.call('Input.dispatchKeyEvent', { type: 'keyDown', key, modifiers, ...(code ? { code } : {}), ...(virtual ? { windowsVirtualKeyCode: virtual } : {}) });
    await this.call('Input.dispatchKeyEvent', { type: 'keyUp', key, modifiers, ...(code ? { code } : {}), ...(virtual ? { windowsVirtualKeyCode: virtual } : {}) });
  }
  async text(selector, value) {
    await this.evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw Error('Input missing');e.focus();const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  }
  close() { this.socket.close(); }
}
async function connect(port, child, launchError) {
  const WebSocket = require('ws'), deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (launchError()) throw Error('Fixture Electron could not start: ' + launchError().message);
    if (child.exitCode !== null) throw Error('Fixture Electron exited: ' + child.exitCode);
    try {
      const pages = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json();
      const page = pages.find(p => p.type === 'page' && p.url.startsWith('file:'));
      if (page) {
        const url = new URL(page.webSocketDebuggerUrl);
        if (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1' || Number(url.port) !== port) throw Error('Unexpected QA debugging endpoint');
        const socket = new WebSocket(url.toString(), { handshakeTimeout: 3000 });
        await new Promise((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
        const driver = new Driver(socket); await driver.call('Runtime.enable'); return driver;
      }
    } catch (error) { if (/Unexpected QA/.test(error.message)) throw error; }
    await new Promise(resolve => setTimeout(resolve, 120));
  }
  throw Error('Fixture Electron did not expose its local debugging endpoint');
}
async function acceptance() {
  const { fixture } = require('./workspace-visual.cjs');
  const { extendWindowsFixture } = require('./windows-commercial-fixture.cjs');
  const version = require('../../package.json').version;
  const output = path.join(root, 'qa-output'); await fs.mkdir(output, { recursive: true });
  const report = { schemaVersion: 1, sourceVersion: version, hostPlatform: process.platform, mode: 'production-renderer-synthetic-IPC', nativeWindowsVerification: false, modelRequests: 0, layouts: [], status: 'running' };
  try {
    const executable = require('electron');
    await fs.access(executable);
    for (const [theme, language, width, height] of [['dark', 'zh-CN', 1440, 1000], ['light', 'zh-CN', 900, 850], ['dark', 'en', 900, 850], ['light', 'ja', 1100, 900], ['dark', 'zh-TW', 1000, 850]]) {
      const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-ui-fixture-'));
      const preload = path.join(profile, 'preload.cjs');
      await fs.writeFile(preload, `const {contextBridge}=require('electron');\n(${fixture.toString()})(${JSON.stringify({ theme, language })});\n(${extendWindowsFixture.toString()})(${JSON.stringify({ version })});\ncontextBridge.exposeInMainWorld('relay',window.relay);\ncontextBridge.exposeInMainWorld('qa',{calls:()=>JSON.parse(JSON.stringify(window.qaFixture.calls))});\n`);
      const listener = net.createServer(); await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
      const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
      const headless = process.platform === 'linux' && process.env.RELAY_UI_QA_HEADLESS === '1';
      const env = { ...process.env, RELAY_UI_QA_CONFIG: JSON.stringify({ profile, preload, width, height, headless }) }; delete env.ELECTRON_RUN_AS_NODE;
      const fixtureFlags = headless ? ['--ozone-platform=headless', '--disable-gpu', '--disable-dev-shm-usage', ...(process.getuid?.() === 0 ? ['--no-sandbox'] : [])] : [];
      const child = spawn(executable, [__filename, `--remote-debugging-port=${port}`, '--remote-debugging-address=127.0.0.1', ...fixtureFlags], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let stderr = '', driver, launchError, stage = 'launch';
      child.once('error', error => { launchError = error; });
      child.stdout.resume();
      child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-5000); });
      try {
        driver = await connect(port, child, () => launchError);
        await driver.call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await driver.call('Page.bringToFront');
        const screenshot = async label => {
          stage = 'capture-' + label;
          await driver.evaluate("(async()=>{await Promise.race([document.fonts.ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('QA fonts did not settle')),5000))]);for(const a of document.getAnimations()){if(a.effect?.getComputedTiming().iterations!==Infinity){try{a.finish()}catch{}}}await new Promise(resolve=>setTimeout(resolve,40));})()");
          const result = await driver.call('Page.captureScreenshot', { format: 'png', fromSurface: true, captureBeyondViewport: false, clip: { x: 0, y: 0, width, height, scale: 1 } });
          const bytes = Buffer.from(result.data, 'base64');
          assert(bytes.length > 2000 && bytes.readUInt32BE(16) === width && bytes.readUInt32BE(20) === height, 'Screenshot must contain the full requested viewport, not an empty headless surface');
          await fs.writeFile(path.join(output, `windows-commercial-${theme}-${language}-${width}-${label}.png`), bytes);
        };
        await driver.until("!!document.querySelector('.agent-shell')");
        assert.deepEqual(await driver.evaluate('({width:innerWidth,height:innerHeight})'), { width, height }, 'Actual renderer viewport must match the layout under test');
        await driver.until(`document.documentElement.lang===${JSON.stringify(language)} && document.querySelector('.desktop-shell')?.dataset.colorScheme===${JSON.stringify(theme)}`);
        await driver.click('[data-testid="windows-home-button"]');
        await driver.until("!!document.querySelector('[data-testid=windows-workspace]')");
        assert.equal(await driver.evaluate("document.documentElement.scrollWidth>innerWidth+2"), false, 'Window must not overflow horizontally');
        const metrics = await driver.evaluate("[...document.querySelectorAll('.ww-metrics strong')].map(e=>e.textContent)"); assert.equal(metrics.length, 4);
        await screenshot('workspace');
        await driver.key('P', 10, 'KeyP');
        await driver.until("!!document.querySelector('[data-testid=windows-command-palette]')");
        assert(await driver.evaluate("document.activeElement?.getAttribute('role')==='combobox' && !!document.activeElement.closest('dialog[open]')"), 'Command palette traps initial focus in a native dialog');
        await screenshot('commands');
        const contrast = await driver.evaluate("(()=>{const light=c=>c.match(/[0-9.]+/g).slice(0,3).map(v=>v/255).map(v=>v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4).reduce((n,v,i)=>n+v*[0.2126,0.7152,0.0722][i],0);const b=light(getComputedStyle(document.querySelector('.ww-command-palette').closest('.modal')).backgroundColor);return [...document.querySelectorAll('.ww-command-hint,.ww-command-group,.ww-command-result small,.ww-command-palette>footer')].map(e=>{const a=light(getComputedStyle(e).color);return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)});})()");
        assert(contrast.length > 0 && contrast.every(value => value >= 4.5), 'Command palette secondary text must retain readable contrast in each theme');
        await driver.text('[data-testid="windows-command-palette"] input', 'zzzz_no_matching_command');
        await driver.until("document.querySelectorAll('[data-testid=windows-command-palette] [role=option]').length===0");
        await driver.key('Escape'); await driver.until("!document.querySelector('[data-testid=windows-command-palette]')");
        await driver.click('.ww-metrics button:nth-child(4)');
        await driver.until("!!document.querySelector('[data-testid=task-center]')");
        await driver.until("document.querySelectorAll('[data-testid=windows-task-list] [data-job-id]').length>0");
        await screenshot('tasks');
        await driver.evaluate("document.querySelector('[data-testid=windows-task-list]').scrollIntoView({block:'start'})");
        await screenshot('task-list');
        await driver.text('[data-testid="windows-task-search"]', 'zzzz_no_matching_task');
        await driver.until("document.querySelector('[data-testid=windows-task-search]').value==='zzzz_no_matching_task' && document.querySelectorAll('[data-testid=windows-task-list] [data-job-id]').length===0");
        await driver.text('[data-testid="windows-task-search"]', '');
        await driver.until("document.querySelectorAll('[data-testid=windows-task-list] [data-job-id]').length>0");
        await driver.click('[data-testid="windows-task-list"] [data-job-id] .wt-task-annotation > button');
        await driver.until("!!document.querySelector('[data-testid=task-notebook]')");
        await screenshot('notebook');
        await driver.key('Escape');
        await driver.until("!document.querySelector('[data-testid=task-notebook]')");
        await driver.key(',', 2, 'Comma');
        await driver.until("!!document.querySelector('.settings-page')");
        await driver.click('[data-testid="windows-system-tab"]');
        await driver.until("!!document.querySelector('[data-testid=windows-system-settings]')");
        await driver.click('[data-testid="windows-support-tab"]');
        await driver.until("!!document.querySelector('[data-testid=windows-support-center]')");
        await driver.click('[data-testid="windows-support-preview"]');
        await driver.until("!!document.querySelector('[data-testid=windows-support-report]')");
        const preview = await driver.evaluate("document.querySelector('[data-testid=windows-support-report]').textContent");
        assert(preview.includes('schemaVersion') && !preview.includes('D:\\Projects'), 'Preview must contain safe report content');
        assert.equal(await driver.evaluate("document.documentElement.scrollWidth>innerWidth+2"), false);
        await screenshot('support');
        await driver.evaluate("document.querySelector('[data-testid=windows-support-report]').scrollIntoView({block:'center'})");
        await screenshot('support-report');
        const calls = await driver.evaluate('window.qa.calls()');
        assert(!calls.some(call => /^(job\.add|workflow\.add|chat\.(send|submit|creation\.submit|goal\.create|agent\.open))$/.test(call.name)), 'Navigation cannot start a task');
        assert.deepEqual(driver.errors, []);
        report.layouts.push({ theme, language, width, height, checks: ['workspace', 'command-keyboard-modal', 'command-text-contrast', 'empty-search', 'task-filter', 'local-notebook', 'system-settings', 'support-preview', 'no-overflow', 'no-task-submission'], passed: true });
      } catch (error) { throw Error(`${theme}/${language}/${width}/${stage}: ${error.message}\n${stderr}`); }
      finally {
        if (driver) await driver.call('Browser.close').catch(() => {});
        if (child.exitCode === null) await new Promise(resolve => { const timer = setTimeout(resolve, 3000); child.once('exit', () => { clearTimeout(timer); resolve(); }); });
        driver?.close();
        if (child.exitCode === null) child.kill(); // This dedicated fixture shell contains no real jobs.
        if (child.exitCode === null) await new Promise(resolve => { const timer = setTimeout(resolve, 3000); child.once('exit', () => { clearTimeout(timer); resolve(); }); });
        if (child.exitCode !== null) await fs.rm(profile, { recursive: true, force: true });
      }
    }
    report.status = 'passed'; console.log(JSON.stringify(report, null, 2));
  } catch (error) { report.status = 'failed'; report.error = error.message; throw error; }
  finally { await fs.writeFile(path.join(output, 'windows-commercial-ui.json'), JSON.stringify(report, null, 2)); }
}
if (process.versions.electron) void fixtureHost().catch(error => { console.error(error.message); require('electron').app.exit(1); });
else if (require.main === module) void acceptance().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { Driver };
