import { expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WINDOWS_APP_ID } from '../src/main/windows-startup';
const require = createRequire(import.meta.url);
const { assertWindowsExecutable, verifyWindowsBuild, assertFreshWindowsArtifacts } = require('../scripts/windows-release.mjs');
const { buildFingerprint, writeBuildManifest, assertBuild } = require('../scripts/build-state.mjs');
const { writeWindowsNotices } = require('../scripts/windows-notices.mjs');

it('matches the desktop identity and both installer names with the Windows release checks', () => {
  const pkg = require('../package.json');
  const lock = require('../package-lock.json');
  expect(pkg).toMatchObject({ name: 'supercode', productName: 'Supercode' });
  for (const entry of [lock, lock.packages['']]) {
    expect(entry).toMatchObject({ name: pkg.name, version: pkg.version });
  }
  expect(pkg.build.appId).toBe('dev.superories.supercode');
  expect(WINDOWS_APP_ID).toBe(pkg.build.appId);
  expect(pkg.build.nsis.shortcutName).toBe(pkg.productName);
  const paths = [pkg.build.nsis, pkg.build.portable].map(target =>
    path.resolve(pkg.build.directories.output, target.artifactName.replace('${version}', pkg.version).replace('${arch}', 'x64')));
  expect(assertFreshWindowsArtifacts(process.cwd(), pkg.version, paths)).toEqual([
    `Supercode-Setup-${pkg.version}-x64.exe`,
    `Supercode-Portable-${pkg.version}-x64.exe`,
  ]);
});

function executable(machine = 0x8664) {
  const bytes = Buffer.alloc(256); bytes.write('MZ'); bytes.writeUInt32LE(128, 60);
  bytes.writeUInt32LE(0x4550, 128); bytes.writeUInt16LE(machine, 132); return bytes;
}
it('validates the native x64 PE and permits x86 installer bootstraps without accepting HTML downloads', () => {
  expect(() => assertWindowsExecutable(executable())).not.toThrow();
  expect(() => assertWindowsExecutable(executable(0x14c))).toThrow('architecture');
  expect(() => assertWindowsExecutable(executable(0x14c), 'bootstrap')).not.toThrow();
  expect(() => assertWindowsExecutable(Buffer.from('<html>not an installer</html>'))).toThrow('PE header');
  const broken = executable(); broken.writeUInt32LE(0xffffffff, 60);
  expect(() => assertWindowsExecutable(broken)).toThrow('PE header');
});

it('does not attribute stale same-version installers to a new build outside its artifact callback', () => {
  const root = path.join(os.tmpdir(), 'relay-current-build');
  const artifacts = ['Setup', 'Portable'].map(kind => path.join(root, 'release', `Supercode-${kind}-1.2.3-x64.exe`));
  expect(() => assertFreshWindowsArtifacts(root, '1.2.3', undefined)).toThrow('current electron-builder run');
  expect(() => assertFreshWindowsArtifacts(root, '1.2.3', [artifacts[0]])).toThrow('same completed build');
  expect(() => assertFreshWindowsArtifacts(root, '1.2.3', [artifacts[0], artifacts[0]])).toThrow('same completed build');
  expect(() => assertFreshWindowsArtifacts(root, '1.2.4', artifacts)).toThrow('same completed build');
  const staleDirectory = artifacts.map(file => path.join(root, 'old', path.basename(file)));
  expect(() => assertFreshWindowsArtifacts(root, '1.2.3', staleDirectory)).toThrow('same completed build');
  expect(assertFreshWindowsArtifacts(root, '1.2.3', [...artifacts, path.join(root, 'release', 'latest.yml')])).toHaveLength(2);
});

it('fingerprints shipped PowerShell/CLI resources, branding, and packaging hooks', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-win-build-'));
  try {
    for (const folder of ['src', 'scripts/windows', 'dist/main', 'build-resources']) await fs.mkdir(path.join(root, folder), { recursive: true });
    const pkg = { version: '1.0.0', build: { extraResources: [{ from: 'scripts/windows', to: 'windows' }, { from: 'scripts/relay.cjs', to: 'relay.cjs' }], beforePack: 'scripts/before-pack-windows.cjs', afterAllArtifactBuild: 'scripts/after-artifacts-windows.cjs' } };
    const inputs = { 'package.json': JSON.stringify(pkg), 'package-lock.json': '{}', 'tsconfig.json': '{}', 'scripts/build.mjs': 'build', 'scripts/build-windows-native.mjs': 'native', 'scripts/build-state.mjs': 'manifest', 'src/main.ts': 'source', 'scripts/windows/protect.ps1': 'protect', 'scripts/relay.cjs': 'cli', 'scripts/before-pack-windows.cjs': 'gate', 'scripts/after-artifacts-windows.cjs': 'artifact-gate', 'build-resources/relay.ico': 'icon', 'dist/main/main.cjs': 'compiled' };
    for (const [name, value] of Object.entries(inputs)) await fs.writeFile(path.join(root, name), value);
    const baseline = await buildFingerprint(root); await writeBuildManifest(root, baseline);
    for (const name of ['scripts/windows/protect.ps1', 'scripts/relay.cjs', 'scripts/before-pack-windows.cjs', 'scripts/after-artifacts-windows.cjs', 'build-resources/relay.ico']) {
      const original = await fs.readFile(path.join(root, name));
      await fs.appendFile(path.join(root, name), '-tampered');
      await expect(assertBuild(root)).rejects.toThrow('stale');
      await fs.writeFile(path.join(root, name), original); await assertBuild(root);
    }
    await expect(verifyWindowsBuild(root, { requireNative: false })).rejects.toThrow();
    pkg.build.extraResources.push({ from: '../outside', to: 'outside' });
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify(pkg));
    await expect(buildFingerprint(root)).rejects.toThrow('relative');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

it('ships exact production licenses, excludes dev dependencies, and fails on dependency mismatch', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-win-notices-'));
  try {
    await fs.mkdir(path.join(root, 'node_modules/demo'), { recursive: true });
    const packages = { '': { version: '1.0.0' }, 'node_modules/demo': { version: '1.2.3', license: 'MIT' }, 'node_modules/dev-only': { version: '1', dev: true } };
    await fs.writeFile(path.join(root, 'package-lock.json'), JSON.stringify({ packages }));
    await fs.writeFile(path.join(root, 'LICENSE'), 'Project license');
    await fs.writeFile(path.join(root, 'node_modules/demo/package.json'), JSON.stringify({ name: 'demo', version: '1.2.3', license: 'MIT' }));
    await fs.writeFile(path.join(root, 'node_modules/demo/LICENSE'), 'Exact demo license');
    expect(await writeWindowsNotices(root)).toMatchObject([{ name: 'demo', version: '1.2.3', licenses: [{ file: 'LICENSE' }] }]);
    expect(await fs.readFile(path.join(root, 'dist/notices/THIRD-PARTY-NOTICES.txt'), 'utf8')).toContain('Exact demo license');
    packages['node_modules/demo'].version = '2.0.0';
    await fs.writeFile(path.join(root, 'package-lock.json'), JSON.stringify({ packages }));
    await expect(writeWindowsNotices(root)).rejects.toThrow('differs from lockfile');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
