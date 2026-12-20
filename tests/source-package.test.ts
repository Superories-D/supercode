import { expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const { packageSource, sourceFiles, verifySourceArchive, zipSourceEntries, readSourceArchive, safeArchivePath } = createRequire(import.meta.url)('../scripts/source-package.mjs');

it('packages reproducibly with verifiable complete inventory and excludes build/runtime/dependency trees', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-source-'));
  try {
    await fs.mkdir(path.join(root, 'src')); await fs.mkdir(path.join(root, 'node_modules'));
    for (const [name, value] of Object.entries({ 'package.json': '{"name":"relay","version":"1.2.3"}', 'package-lock.json': '{}', 'README.md': 'Hello', 'LICENSE': 'MIT', 'src/main.ts': 'export const greeting="你好";', 'node_modules/private.key': 'DO NOT SHIP', 'state.json': 'DO NOT SHIP' })) await fs.writeFile(path.join(root, name), value);
    const a = await packageSource(root), before = await fs.readFile(a.file);
    const b = await packageSource(root); expect(a.sha256).toBe(b.sha256);
    expect(verifySourceArchive(before).files).toBe(5);
    const files: Map<string, Buffer> = readSourceArchive(before);
    expect(files.get('src/main.ts')?.toString()).toContain('你好');
    expect([...files.keys()].some(n => n.includes('private') || n === 'state.json')).toBe(false);
    const broken = Buffer.from(before); broken[80] ^= 0xff;
    expect(() => verifySourceArchive(broken)).toThrow();
    await fs.writeFile(path.join(root, 'src/auth.json'), '{"access_token":"private"}');
    await expect(sourceFiles(root)).rejects.toThrow('private or runtime');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

it('refuses path traversal, Windows device names, symlinks and case collisions', async () => {
  for (const name of ['../out', '/abs', 'C:/abs', 'a\\b', 'a/../b', 'a/NUL.txt', 'a/name.', 'a/name ', 'a//b', 'a/name:ads']) {
    expect(safeArchivePath(name)).toBe(false);
    expect(() => zipSourceEntries([{ name, bytes: Buffer.from('x') }])).toThrow();
  }
  expect(safeArchivePath('src/中文.ts')).toBe(true);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'relay-source-link-'));
  try {
    for (const [name, value] of Object.entries({ 'package.json': '{"version":"1.0.0"}', 'package-lock.json': '{}', 'README.md': 'readme', 'LICENSE': 'MIT' })) await fs.writeFile(path.join(root, name), value);
    await fs.mkdir(path.join(root, 'src'));
    if (process.platform !== 'win32') {
      await fs.symlink(path.join(root, 'LICENSE'), path.join(root, 'src/link'));
      await expect(sourceFiles(root)).rejects.toThrow('symlinks'); await fs.unlink(path.join(root, 'src/link'));
      await fs.writeFile(path.join(root, 'src/Task.ts'), 'one'); await fs.writeFile(path.join(root, 'src/task.ts'), 'two');
      await expect(sourceFiles(root)).rejects.toThrow('collision');
    }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

it('rejects missing inventories, inconsistent local names and tampered manifests', () => {
  const noManifest = zipSourceEntries([{ name: 'supercode/a.txt', bytes: Buffer.from('hello') }]);
  expect(() => verifySourceArchive(noManifest)).toThrow('manifest');
  const changedName = Buffer.from(noManifest); changedName[30] = 'x'.charCodeAt(0);
  expect(() => readSourceArchive(changedName)).toThrow('names');
  const invalid = zipSourceEntries([{ name: 'supercode/SOURCE-MANIFEST.json', bytes: Buffer.from('{"schemaVersion":1,"files":[]}') }]);
  expect(() => verifySourceArchive(invalid)).toThrow('fingerprint');
});

it('rejects extractor metadata that changes a verified file into a link, directory, device or multi-disk entry', () => {
  const original = zipSourceEntries([{ name: 'supercode/safe.txt', bytes: Buffer.from('normal content') }]);
  const central = original.readUInt32LE(original.length - 22 + 16);
  const attacks = [
    (zip: Buffer) => { zip.writeUInt16LE(0x0314, central + 4); zip.writeUInt32LE((0o120777 * 65536) >>> 0, central + 38); },
    (zip: Buffer) => { zip.writeUInt32LE(0x10, central + 38); },
    (zip: Buffer) => { zip.writeUInt16LE(0x0314, central + 4); zip.writeUInt32LE((0o020600 * 65536) >>> 0, central + 38); },
    (zip: Buffer) => { zip.writeUInt16LE(1, central + 34); },
    (zip: Buffer) => { zip.writeUInt16LE(1, central + 30); },
    (zip: Buffer) => { zip.writeUInt16LE(45, central + 6); },
  ];
  expect(readSourceArchive(original).get('safe.txt')?.toString()).toBe('normal content');
  for (const mutate of attacks) {
    const altered = Buffer.from(original); mutate(altered);
    expect(() => readSourceArchive(altered)).toThrow('metadata');
  }
});
