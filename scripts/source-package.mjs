// Dependency-free, deterministic source delivery for Windows developers.
// Intentionally ZIP32 only: oversized projects fail instead of producing a corrupt archive.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { crc32 } from './windows-assets.mjs';

const directories = ['src', 'tests', 'scripts', 'docs', 'build-resources', 'deploy', '.github'];
const rootFiles = ['README.zh-CN.md', 'CONTRIBUTING.md', 'SECURITY.md', 'package.json', 'package-lock.json', 'tsconfig.json', 'vitest.config.ts', 'README.md', 'LICENSE', '.gitignore'];
const excludedDirectories = new Set(['node_modules', '.git', 'dist', 'release', 'runtime', 'qa-output', 'coverage', '__pycache__', '.cache']);
const maxTotal = 256 * 1024 * 1024, maxFile = 32 * 1024 * 1024, manifestName = 'SOURCE-MANIFEST.json';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export function safeArchivePath(name) {
  if (typeof name !== 'string' || !name || name.startsWith('/') || name.includes('\\') || /[\x00-\x1f<>:"|?*]/.test(name)) return false;
  return name.split('/').every(part => part && part !== '.' && part !== '..' && !/[. ]$/.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}
function privateName(name) {
  return /^(?:\.env(?:\..*)?|auth\.json|state(?:\.previous)?\.json|ipc-token|http-token|credentials\.json)$/i.test(name) || /\.(?:vault|pem|key|pfx|p12|log|age)$/i.test(name);
}
export async function sourceFiles(root = process.cwd()) {
  const result = [], seen = new Set(); let total = 0;
  async function collect(relative, optional = false) {
    const name = path.basename(relative);
    if (excludedDirectories.has(name)) return;
    let stat;
    try { stat = await fs.lstat(path.join(root, relative)); }
    catch (error) { if (optional && error.code === 'ENOENT') return; throw error; }
    if (stat.isSymbolicLink()) throw Error('Source package refuses symlinks: ' + relative);
    if (privateName(name)) throw Error('Remove private or runtime files from source inputs: ' + relative);
    if (!safeArchivePath(relative)) throw Error('Source path is not Windows-portable: ' + relative);
    if (stat.isDirectory()) {
      for (const item of (await fs.readdir(path.join(root, relative))).sort()) await collect(relative + '/' + item);
    } else if (stat.isFile()) {
      const key = relative.normalize('NFC').toLowerCase();
      if (seen.has(key)) throw Error('Case-insensitive Windows filename collision: ' + relative);
      seen.add(key);
      if (stat.size > maxFile || (total += stat.size) > maxTotal) throw Error('Source package exceeds its documented size limit');
      const bytes = await fs.readFile(path.join(root, relative));
      if (bytes.length !== stat.size) throw Error('Source changed while packaging: ' + relative);
      result.push({ path: relative, bytes, sha256: digest(bytes) });
    } else throw Error('Source package requires regular files: ' + relative);
  }
  for (const name of rootFiles) await collect(name, !['package.json', 'package-lock.json', 'README.md', 'LICENSE'].includes(name));
  for (const name of directories) await collect(name, true);
  return result.sort((a, b) => a.path.localeCompare(b.path, 'en'));
}
export function zipSourceEntries(entries) {
  if (entries.length > 65534) throw Error('ZIP32 entry limit exceeded');
  const local = [], directory = [], seen = new Set(); let offset = 0, total = 0;
  for (const entry of entries) {
    if (!safeArchivePath(entry.name) || seen.has(entry.name.toLowerCase())) throw Error('Unsafe or duplicate archive entry');
    seen.add(entry.name.toLowerCase());
    const name = Buffer.from(entry.name, 'utf8'), bytes = Buffer.from(entry.bytes);
    if (name.length > 65535 || bytes.length > maxFile || (total += bytes.length) > maxTotal) throw Error('ZIP32 source size limit exceeded');
    const packed = deflateRawSync(bytes, { level: 9 }), crc = crc32(bytes), header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt16LE(8, 8);
    header.writeUInt16LE(33, 12); // 1980-01-01, reproducible independent of filesystem mtimes.
    header.writeUInt32LE(crc, 14); header.writeUInt32LE(packed.length, 18); header.writeUInt32LE(bytes.length, 22); header.writeUInt16LE(name.length, 26);
    local.push(header, name, packed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8); central.writeUInt16LE(8, 10);
    central.writeUInt16LE(33, 14); central.writeUInt32LE(crc, 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    directory.push(central, name); offset += header.length + name.length + packed.length;
  }
  const centralBytes = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBytes.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, centralBytes, end]);
}
export function readSourceArchive(archive) {
  if (!Buffer.isBuffer(archive) || archive.length < 22 || archive.length > maxTotal + 16 * 1024 * 1024) throw Error('Invalid source archive size');
  const end = archive.length - 22;
  if (archive.readUInt32LE(end) !== 0x06054b50 || archive.readUInt16LE(end + 20) !== 0 || archive.readUInt32LE(end + 4) !== 0) throw Error('Unsupported or damaged source ZIP');
  const count = archive.readUInt16LE(end + 10), start = archive.readUInt32LE(end + 16), size = archive.readUInt32LE(end + 12);
  if (count !== archive.readUInt16LE(end + 8) || start + size !== end) throw Error('Damaged source ZIP directory');
  const files = new Map(), seen = new Set(); let pos = start, total = 0, previousEnd = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > end || archive.readUInt32LE(pos) !== 0x02014b50) throw Error('Damaged ZIP entry');
    const packed = archive.readUInt32LE(pos + 20), bytes = archive.readUInt32LE(pos + 24), length = archive.readUInt16LE(pos + 28), offset = archive.readUInt32LE(pos + 42);
    const extra = archive.readUInt16LE(pos + 30), comment = archive.readUInt16LE(pos + 32);
    // This verifier accepts the deterministic regular-file format emitted above.
    // A matching content hash must never authorize a symlink/device/directory
    // that an extractor would interpret differently from the manifest.
    if (pos + 46 + length + extra + comment > end || archive.readUInt16LE(pos + 4) !== 20 || archive.readUInt16LE(pos + 6) !== 20 || archive.readUInt16LE(pos + 8) !== 0x800 || archive.readUInt16LE(pos + 10) !== 8 || extra !== 0 || comment !== 0 || archive.readUInt16LE(pos + 34) !== 0 || archive.readUInt16LE(pos + 36) !== 0 || archive.readUInt32LE(pos + 38) !== 0) throw Error('Unsupported ZIP entry metadata');
    const nameBytes = archive.subarray(pos + 46, pos + 46 + length), name = nameBytes.toString('utf8');
    if (!Buffer.from(name, 'utf8').equals(nameBytes) || !safeArchivePath(name) || seen.has(name.normalize('NFC').toLowerCase()) || !name.startsWith('supercode/')) throw Error('Unsafe ZIP entry name');
    seen.add(name.normalize('NFC').toLowerCase());
    if (offset !== previousEnd || offset + 30 > start || archive.readUInt32LE(offset) !== 0x04034b50) throw Error('Invalid ZIP entry offset');
    const localLength = archive.readUInt16LE(offset + 26), localExtra = archive.readUInt16LE(offset + 28), dataStart = offset + 30 + localLength + localExtra;
    if (dataStart + packed > start || localLength !== length || !archive.subarray(offset + 30, offset + 30 + length).equals(nameBytes)) throw Error('ZIP entry names disagree');
    if (archive.readUInt16LE(offset + 4) !== 20 || localExtra !== 0 || archive.readUInt16LE(offset + 6) !== 0x800 || archive.readUInt16LE(offset + 8) !== 8 || archive.readUInt32LE(offset + 18) !== packed || archive.readUInt32LE(offset + 22) !== bytes) throw Error('ZIP entry headers disagree');
    if (bytes > maxFile || (total += bytes) > maxTotal) throw Error('Source archive expansion limit exceeded');
    let content;
    try { content = inflateRawSync(archive.subarray(dataStart, dataStart + packed), { maxOutputLength: Math.min(maxFile, bytes + 1) }); }
    catch { throw Error('Damaged source ZIP data'); }
    if (content.length !== bytes || crc32(content) !== archive.readUInt32LE(pos + 16) || crc32(content) !== archive.readUInt32LE(offset + 14)) throw Error('Source ZIP checksum failed');
    files.set(name.slice('supercode/'.length), content); previousEnd = dataStart + packed; pos += 46 + length + extra + comment;
  }
  if (pos !== end || previousEnd !== start) throw Error('Unaccounted source ZIP bytes');
  return files;
}
export function verifySourceArchive(archive) {
  const files = readSourceArchive(archive), raw = files.get(manifestName);
  if (!raw) throw Error('Source manifest is missing');
  let manifest;
  try { manifest = JSON.parse(raw.toString('utf8')); } catch { throw Error('Source manifest is invalid'); }
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.files) || manifest.files.length !== files.size - 1) throw Error('Source inventory count mismatch');
  const seen = new Set();
  for (const entry of manifest.files) {
    if (!safeArchivePath(entry.path) || seen.has(entry.path) || entry.path === manifestName) throw Error('Source inventory contains an invalid entry');
    seen.add(entry.path);
    const bytes = files.get(entry.path);
    if (!bytes || bytes.length !== entry.bytes || digest(bytes) !== entry.sha256) throw Error('Source inventory checksum mismatch: ' + entry.path);
  }
  if (digest(Buffer.from(JSON.stringify(manifest.files))) !== manifest.sourceTreeSha256) throw Error('Source tree fingerprint mismatch');
  for (const required of ['package.json', 'package-lock.json', 'README.md', 'LICENSE']) if (!files.has(required)) throw Error('Source package is incomplete: ' + required);
  const pkg = JSON.parse(files.get('package.json').toString('utf8'));
  if (pkg.version !== manifest.version || pkg.name !== manifest.name) throw Error('Source manifest version/name does not match package.json');
  return { version: manifest.version, files: manifest.files.length, bytes: archive.length, sha256: digest(archive), sourceTreeSha256: manifest.sourceTreeSha256 };
}
export async function packageSource(root = process.cwd(), destination) {
  const entries = await sourceFiles(root), pkg = JSON.parse(entries.find(e => e.path === 'package.json').bytes.toString('utf8'));
  if (typeof pkg.version !== 'string' || !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/.test(pkg.version)) throw Error('Invalid package version for source delivery');
  const inventory = entries.map(e => ({ path: e.path, bytes: e.bytes.length, sha256: e.sha256 }));
  const manifest = { schemaVersion: 1, name: pkg.name, version: pkg.version, scope: 'Supercode source: desktop, Web and managed team execution', sourceTreeSha256: digest(Buffer.from(JSON.stringify(inventory))), files: inventory };
  const archive = zipSourceEntries([...entries.map(e => ({ name: 'supercode/' + e.path, bytes: e.bytes })), { name: 'supercode/' + manifestName, bytes: Buffer.from(JSON.stringify(manifest, null, 2) + '\n') }]);
  const verified = verifySourceArchive(archive);
  // Detect edits made after a source file was read, instead of mixing iterations.
  const current = await sourceFiles(root);
  if (JSON.stringify(current.map(e => [e.path, e.sha256])) !== JSON.stringify(entries.map(e => [e.path, e.sha256]))) throw Error('Sources changed while packaging; retry after edits finish');
  const output = destination || path.join(root, 'release', `Supercode-Windows-Source-${pkg.version}.zip`);
  await fs.mkdir(path.dirname(output), { recursive: true });
  const temporary = output + '.tmp-' + randomUUID();
  try {
    await fs.writeFile(temporary, archive, { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, output);
  } finally { await fs.rm(temporary, { force: true }); }
  await fs.writeFile(output + '.sha256', `${verified.sha256}  ${path.basename(output)}\n`, { mode: 0o600 });
  return { ...verified, file: output };
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  async function runCommand() {
    if (process.argv[2] === 'verify') {
      const version = JSON.parse(await fs.readFile('package.json', 'utf8')).version;
      const file = process.argv[3] || path.join('release', `Supercode-Windows-Source-${version}.zip`);
      return verifySourceArchive(await fs.readFile(file));
    }
    if (process.argv[2] && process.argv[2] !== 'pack') throw Error('Use pack or verify [archive.zip]');
    return packageSource();
  }
  void runCommand().then(result => console.log(JSON.stringify(result, null, 2))).catch(error => { console.error(error.message); process.exitCode = 1; });
}
