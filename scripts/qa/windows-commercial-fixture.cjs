// Extends the existing Windows UI fixture. All data and operations are synthetic.
function extendWindowsFixture({ version }) {
  const original = window.relay.command;
  const now = Date.now();
  const view = {
    available: true,
    settings: { revision: 0, preferences: { taskbarProgress: true, notifications: { completed: true, attention: true, quietHours: { enabled: false, start: '22:00', end: '08:00' }, snoozeUntil: 0 } } },
    startup: { supported: false, reason: '开发环境不设置 Windows 登录启动项', enabled: false, launchHidden: false },
    presence: { active: 0, queued: 0, paused: 0, attention: 0, dispatchPaused: false, kind: 'idle' },
    recovery: { state: 'healthy', reloads: 0, updatedAt: now },
    shutdown: { state: 'idle', completed: [] },
    about: { appVersion: version, sourceVersion: version + '-source', platform: 'win32', arch: 'x64', osRelease: '10.0.26100', electron: '44.7.0', chromium: '146.0.0', node: '24.0.0', mode: 'development', build: { source: 'a'.repeat(64), createdAt: new Date(now).toISOString(), version } },
    health: { checkedAt: now, checks: [{ id: 'platform', status: 'ok', title: 'Windows 平台', detail: 'Windows x64' }, { id: 'encryption', status: 'ok', title: '系统凭据加密', detail: '合成测试状态' }], memory: { processBytes: 104857600, freeSystemBytes: 8589934592, totalSystemBytes: 17179869184 }, disk: { availableBytes: 107374182400 } },
  };
  const report = { schemaVersion: 1, generatedAt: new Date(now).toISOString(), privacy: { taskContent: false, accountIdentities: false, paths: false, rawLogs: false, excluded: ['prompts', 'credentials', 'paths'] }, environment: { appVersion: version, platform: 'win32' }, tasks: { total: 3 }, accounts: { total: 3 } };
  window.qaFixture = { calls: [], version };
  window.relay.command = async (name, args) => {
    window.qaFixture.calls.push({ name, args });
    if (name === 'chat.submission.identity') return '99999999-9999-4999-8999-999999999999';
    if (name === 'cli.status' || name === 'cli.ensure') return { phase: 'ready', version: 'codex-cli 0.162.1', path: 'C:\\Synthetic\\codex.exe', updatedAt: now };
    if (name === 'windows.system.read') return structuredClone(view);
    if (name === 'windows.settings.save') {
      if (args.revision !== view.settings.revision) throw Error('设置已被其他操作修改，请刷新后重试');
      const patch = args.patch || {};
      view.settings.preferences = { ...view.settings.preferences, ...patch, notifications: { ...view.settings.preferences.notifications, ...patch.notifications } }; view.settings.revision++;
      return structuredClone(view.settings);
    }
    if (name === 'windows.support.preview') return { id: '11111111-2222-4333-8444-555555555555', createdAt: now, expiresAt: now + 900000, report };
    if (name === 'windows.support.export') return { saved: false };
    if (name === 'windows.preferences.status') return { revision: 0, source: 'primary', recovered: false, preserved: 0 };
    if (name === 'clipboard.writeText') return true;
    if (name === 'windows.notifications.test') return { delivered: true };
    if (name === 'chat.read') return original(name, args);
    if (name === 'choose.directory') return null;
    if (/^(job\.add|workflow\.add|chat\.(send|submit|creation\.submit|goal\.create|agent\.open))$/.test(name)) throw Error('UI acceptance must never start a model request');
    return original(name, args);
  };
}
module.exports = { extendWindowsFixture };
