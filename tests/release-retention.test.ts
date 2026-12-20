import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// Scripts intentionally remain plain JavaScript outside the application tsconfig.
const { planReleasePrune, applyReleasePrune } = await import('../scripts/' + 'prune-release-artifacts.mjs');
const run = promisify(execFile);
const version = '0.8.0-beta.9';
const old = '0.8.0-beta.8';
const installer = (kind: string, v = version) => `Supercode-${kind}-${v}-x64.exe`;
const metadata = (v: string) => ['provenance.json', 'SHA256SUMS.txt', 'verification.json'].map(suffix => `Supercode-${v}-Windows-${suffix}`);
const source = (v: string) => [`Supercode-Windows-Source-${v}.zip`, `Supercode-Windows-Source-${v}.zip.sha256`];
let root: string, release: string;
const write = (name: string, contents = 'fixture bytes') => fs.writeFile(path.join(release, name), contents);

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'relay-release-retention-')));
  release = path.join(root, 'release');
  await fs.mkdir(release);
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ version }));
  await write(installer('Setup'));
  await write(installer('Portable'));
});
afterEach(async () => {
  // Only this test's resolved mkdtemp directory is ever removed.
  expect(path.basename(root)).toMatch(/^relay-release-retention-/);
  await fs.rm(root, { recursive: true, force: true });
});

describe('local release artifact retention', () => {
  it.each([
    ['0.8.0-beta.9', '0.8.0-beta.10', false],
    ['0.8.0-beta.10', '0.8.0-beta.9', true],
    ['0.8.0-beta.9', '0.8.0', false],
    ['0.8.0', '0.8.0-beta.10', true],
    ['0.8.0-beta.9+build.1', '0.8.0-beta.9+build.2', false],
    ['0.8.0+build.1', '0.8.0+build.2', false],
    ['0.8.0-beta.9', '0.8.0-beta.9a', false],
    ['0.8.0-beta.9a', '0.8.0-beta.9', true],
    ['0.8.0-beta.9', '0.8.0-beta.9.1', false],
    ['0.8.9', '0.8.10', false],
    ['0.8.10', '0.8.9', true],
  ])('current %s only prunes candidate %s when strictly older (%s)', async (current, candidate, prunable) => {
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ version: current }));
    for (const kind of ['Setup', 'Portable']) await write(installer(kind, current as string));
    const files = [installer('Setup', candidate as string), installer('Portable', candidate as string), `${installer('Setup', candidate as string)}.blockmap`, ...metadata(candidate as string), ...source(candidate as string)];
    for (const name of files) await write(name);
    const desktop = `desktop-${candidate}`;
    await fs.mkdir(path.join(release, desktop));
    await fs.writeFile(path.join(release, desktop, 'keep.exe'), 'app bytes');
    const candidatePaths = [...files, desktop].map(name => path.join(release, name));
    const plan = await planReleasePrune(root);
    expect(plan.refused).toEqual([]);
    expect(plan.targets.filter((target: { path: string }) => candidatePaths.includes(target.path))).toHaveLength(prunable ? candidatePaths.length : 0);
    const result = await applyReleasePrune(plan);
    expect(result.failed).toEqual([]);
    for (const target of candidatePaths) {
      if (prunable) await expect(fs.stat(target)).rejects.toMatchObject({ code: 'ENOENT' });
      else expect(await fs.stat(target)).toBeDefined();
    }
    for (const kind of ['Setup', 'Portable']) expect(await fs.readFile(path.join(release, installer(kind, current as string)), 'utf8')).toBe('fixture bytes');
  });

  it('plans without mutation, removes exact historical artifacts, and preserves all current artifacts and win-unpacked', async () => {
    const current = [...metadata(version), ...source(version), `${installer('Setup')}.blockmap`];
    const historical = [installer('Setup', old), installer('Portable', old), `${installer('Setup', old)}.blockmap`, ...metadata(old), ...source(old)];
    for (const name of [...current, ...historical]) await write(name);
    for (const name of [`desktop-${version}`, 'desktop-0.6.29', 'desktop-0.6.30', 'win-unpacked']) {
      await fs.mkdir(path.join(release, name, 'nested'), { recursive: true });
      await fs.writeFile(path.join(release, name, 'nested', 'app.exe'), 'app bytes');
    }
    const plan = await planReleasePrune(root);
    expect(plan.ready).toBe(true);
    expect(plan.refused).toEqual([]);
    expect(plan.targets.map((target: { path: string }) => path.basename(target.path)).sort()).toEqual([...historical, 'desktop-0.6.29', 'desktop-0.6.30'].sort());
    for (const name of historical) expect(await fs.readFile(path.join(release, name), 'utf8')).toBe('fixture bytes');
    const result = await applyReleasePrune(plan);
    expect(result.failed).toEqual([]);
    expect(result.deleted).toHaveLength(historical.length + 2);
    expect((await fs.readdir(release)).sort()).toEqual([installer('Setup'), installer('Portable'), ...current, `desktop-${version}`, 'win-unpacked'].sort());
    expect(await fs.readFile(path.join(release, 'win-unpacked/nested/app.exe'), 'utf8')).toBe('app bytes');
  });

  it.each(['Setup', 'Portable'])('deletes nothing when current %s is absent or empty, including after planning', async kind => {
    const target = path.join(release, installer(kind));
    await write(installer('Setup', old));
    const initial = await planReleasePrune(root);
    await fs.unlink(target);
    let plan = await planReleasePrune(root);
    expect(plan.ready).toBe(false);
    expect(plan.targets).toEqual([]);
    expect((await applyReleasePrune(initial)).deleted).toEqual([]);
    await fs.writeFile(target, '');
    plan = await planReleasePrune(root);
    expect(plan.ready).toBe(false);
    expect((await applyReleasePrune(plan)).deleted).toEqual([]);
    expect(await fs.readFile(path.join(release, installer('Setup', old)), 'utf8')).toBe('fixture bytes');
  });

  it('leaves lookalike names, unknown files, nested installers and non-desktop directories alone', async () => {
    const names = [
      `${installer('Setup', old)}.bak`, `prefix-${installer('Setup', old)}`, `Supercode-Setup-${old}-unknown.exe`,
      'Supercode-Setup-01.2.3-x64.exe', 'Supercode-Setup-latest-x64.exe',
      `${installer('Portable', old)}.blockmap`, 'Supercode-0.7.0-Windows-checksums.txt',
      'desktop-0.6.29.backup', 'other.exe', 'builder-debug.yml',
    ];
    for (const name of names) await write(name);
    await fs.mkdir(path.join(release, 'archives'));
    await fs.writeFile(path.join(release, 'archives', installer('Setup', old)), 'nested');
    const plan = await planReleasePrune(root);
    expect(plan.targets).toEqual([]);
    expect((await applyReleasePrune(plan)).deleted).toEqual([]);
    for (const name of names) expect(await fs.readFile(path.join(release, name), 'utf8')).toBe('fixture bytes');
  });

  it.each(['external', 'internal'])('refuses a desktop junction to an %s target without following it', async kind => {
    const destination = path.join(kind === 'external' ? root : release, 'untouched');
    await fs.mkdir(destination);
    await fs.writeFile(path.join(destination, 'keep.txt'), 'keep');
    await fs.symlink(destination, path.join(release, 'desktop-0.6.29'), process.platform === 'win32' ? 'junction' : 'dir');
    await write(installer('Setup', old));
    const plan = await planReleasePrune(root);
    expect(plan.refused).toHaveLength(1);
    expect(plan.refused[0].reason).toMatch(/symlink|junction/);
    await expect(applyReleasePrune(plan)).rejects.toThrow(/nothing deleted/);
    expect(await fs.readFile(path.join(destination, 'keep.txt'), 'utf8')).toBe('keep');
    expect(await fs.readFile(path.join(release, installer('Setup', old)), 'utf8')).toBe('fixture bytes');
  });

  it('refuses links deep in a desktop tree before deleting any of its files', async () => {
    const desktop = path.join(release, 'desktop-0.6.29');
    const outside = path.join(root, 'outside');
    await fs.mkdir(desktop);
    await fs.mkdir(outside);
    await fs.writeFile(path.join(desktop, 'first.txt'), 'keep too');
    await fs.writeFile(path.join(outside, 'keep.txt'), 'outside');
    await fs.symlink(outside, path.join(desktop, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    const plan = await planReleasePrune(root);
    expect(plan.targets).toEqual([]);
    expect(plan.refused).toHaveLength(1);
    await expect(applyReleasePrune(plan)).rejects.toThrow(/nothing deleted/);
    expect(await fs.readFile(path.join(desktop, 'first.txt'), 'utf8')).toBe('keep too');
    expect(await fs.readFile(path.join(outside, 'keep.txt'), 'utf8')).toBe('outside');
  });

  it('rejects a linked release root and a desktop swapped for a junction after planning', async () => {
    const outside = path.join(root, 'outside');
    const desktop = path.join(release, 'desktop-0.6.29');
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, 'keep.txt'), 'outside');
    await fs.mkdir(desktop);
    const plan = await planReleasePrune(root);
    await fs.rmdir(desktop);
    await fs.symlink(outside, desktop, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(applyReleasePrune(plan)).rejects.toThrow(/nothing deleted/);
    await fs.unlink(desktop);
    await fs.rename(release, path.join(root, 'saved-release'));
    await fs.symlink(path.join(root, 'saved-release'), release, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(planReleasePrune(root)).rejects.toThrow(/Unsafe release ancestor/);
    expect(await fs.readFile(path.join(outside, 'keep.txt'), 'utf8')).toBe('outside');
  });

  it('ignores forged outside/noncandidate deletion requests and rejects a changed package version', async () => {
    const outside = path.join(root, 'keep.txt');
    await fs.writeFile(outside, 'outside');
    await write('keep.txt');
    const plan = await planReleasePrune(root);
    plan.targets.push({ path: outside, kind: 'file', bytes: 1 }, { path: path.join(release, 'keep.txt'), kind: 'file', bytes: 1 });
    expect((await applyReleasePrune(plan)).deleted).toEqual([]);
    expect(await fs.readFile(outside, 'utf8')).toBe('outside');
    expect(await fs.readFile(path.join(release, 'keep.txt'), 'utf8')).toBe('fixture bytes');
    await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ version: old }));
    await write(installer('Setup', old));
    await write(installer('Portable', old));
    await expect(applyReleasePrune(plan)).rejects.toThrow(/version changed/);
  });

  it('defaults to CLI dry-run and only applies with --apply, entirely inside a copied temp project', async () => {
    await fs.mkdir(path.join(root, 'scripts'));
    const script = path.join(root, 'scripts', 'prune-release-artifacts.mjs');
    await fs.copyFile(path.resolve('scripts/prune-release-artifacts.mjs'), script);
    const historical = installer('Setup', old);
    await write(historical);
    const preview = JSON.parse((await run(process.execPath, [script], { cwd: root })).stdout);
    expect(preview.mode).toBe('dry-run');
    expect(preview.targets).toHaveLength(1);
    expect(await fs.readFile(path.join(release, historical), 'utf8')).toBe('fixture bytes');
    const applied = JSON.parse((await run(process.execPath, [script, '--apply'], { cwd: root })).stdout);
    expect(applied.deleted).toEqual([path.join(release, historical)]);
    expect(await fs.readFile(path.join(release, installer('Setup')), 'utf8')).toBe('fixture bytes');
  });

  it('build hook prunes only after checksum success for both artifacts from this run', async () => {
    await fs.mkdir(path.join(root, 'scripts'));
    const hook = path.join(root, 'scripts', 'after-artifacts-windows.cjs');
    await fs.copyFile(path.resolve('scripts/after-artifacts-windows.cjs'), hook);
    await fs.copyFile(path.resolve('scripts/prune-release-artifacts.mjs'), path.join(root, 'scripts', 'prune-release-artifacts.mjs'));
    await fs.writeFile(path.join(root, 'scripts', 'windows-release.mjs'), `export async function writeWindowsChecksums(root, {artifactPaths}) { if (artifactPaths.includes('fail')) throw Error('checksum failure'); }`);
    const afterBuild = createRequire(import.meta.url)(hook);
    const historical = installer('Setup', old);
    await write(historical);
    await afterBuild({ artifactPaths: [path.join(release, installer('Setup'))] });
    expect(await fs.readFile(path.join(release, historical), 'utf8')).toBe('fixture bytes');
    const artifactPaths = ['Setup', 'Portable'].map(kind => path.join(release, installer(kind)));
    await expect(afterBuild({ artifactPaths: [...artifactPaths, 'fail'] })).rejects.toThrow('checksum failure');
    expect(await fs.readFile(path.join(release, historical), 'utf8')).toBe('fixture bytes');
    await afterBuild({ artifactPaths });
    await expect(fs.stat(path.join(release, historical))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(path.join(release, installer('Portable')), 'utf8')).toBe('fixture bytes');
  });
});
