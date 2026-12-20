import { expect, it } from 'vitest';
import { createRequire } from 'node:module';
import vm from 'node:vm';
const require = createRequire(import.meta.url);
const { fixture } = require('../scripts/qa/workspace-visual.cjs');
const { extendWindowsFixture } = require('../scripts/qa/windows-commercial-fixture.cjs');
function bridge() {
  const storage = new Map();
  const context = vm.createContext({ window: {}, structuredClone, Date, localStorage: { getItem: (key: string) => storage.get(key) || null, setItem: (key: string, value: string) => storage.set(key, value) } });
  vm.runInContext(`(${fixture.toString()})(${JSON.stringify({ theme: 'dark', language: 'en' })})`, context);
  vm.runInContext(`(${extendWindowsFixture.toString()})(${JSON.stringify({ version: '0.7.0-beta.1' })})`, context);
  return context.window.relay;
}
it('fixture startup and partial settings use the same IPC result shapes as the production services', async () => {
  const relay = bridge();
  expect((await relay.command('cli.status')).phase).toBe('ready');
  const before = await relay.command('windows.system.read');
  expect(before.settings.preferences.notifications.attention).toBe(true);
  const saved = await relay.command('windows.settings.save', { revision: 0, patch: { notifications: { completed: false } } });
  expect(saved.revision).toBe(1); expect(saved.preferences.notifications.attention).toBe(true);
  expect(saved.preferences.notifications.completed).toBe(false);
  await expect(relay.command('windows.settings.save', { revision: 0, patch: {} })).rejects.toThrow();
  expect((await relay.command('windows.support.preview')).report.privacy.taskContent).toBe(false);
});
it('renderer acceptance fixtures fail closed if navigation submits model work', async () => {
  const relay = bridge();
  for (const name of ['job.add', 'workflow.add', 'chat.send', 'chat.submit', 'chat.creation.submit', 'chat.goal.create', 'chat.agent.open']) await expect(relay.command(name, {})).rejects.toThrow('never start');
  expect((await relay.snapshot()).jobs.every((job: any) => job.state === 'completed')).toBe(true);
});
