import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { assertBuild } from './build-state.mjs';

export function assertWindowsExecutable(bytes, architecture = 'x64') {
  if (bytes.length < 64 || bytes.toString('ascii', 0, 2) !== 'MZ') throw Error('Windows native host has no PE header');
  const pe = bytes.readUInt32LE(60);
  if (pe < 64 || pe + 24 > bytes.length || bytes.readUInt32LE(pe) !== 0x4550) throw Error('Windows native host has an invalid PE header');
  const machine = bytes.readUInt16LE(pe + 4);
  if (architecture === 'x64' ? machine !== 0x8664 : ![0x14c, 0x8664].includes(machine)) throw Error('Unexpected Windows executable architecture');
}
export async function verifyWindowsBuild(root = process.cwd(), { requireNative = true } = {}) {
  const manifest = await assertBuild(root);
  const required = ['dist/main/main.cjs', 'dist/main/preload.cjs', 'dist/main/history-import-worker.cjs', 'dist/main/operations-worker.cjs', 'dist/main/windows-verification-worker.cjs', 'dist/renderer/index.html', 'dist/renderer/app.js', 'dist/renderer/app.css', 'dist/assets/relay.ico', 'dist/assets/relay.png', 'dist/notices/dependencies.json', 'dist/notices/THIRD-PARTY-NOTICES.txt'];
  for (const name of required) {
    const stat = await fs.lstat(path.join(root, name));
    if (!stat.isFile() || stat.isSymbolicLink() || !stat.size) throw Error('Missing or unsafe Windows build product: ' + name);
    if (!manifest.products.some(p => p.name === name)) throw Error('Windows product absent from manifest: ' + name);
  }
  if (requireNative) {
    const native = path.join(root, 'dist/native/RelayJobHost.exe');
    const stat = await fs.lstat(native);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024 * 1024) throw Error('Invalid Windows native host');
    assertWindowsExecutable(await fs.readFile(native));
    if (manifest.platform !== 'win32') throw Error('Installers require a build produced on Windows');
  }
  return { schemaVersion: 1, version: manifest.version, source: manifest.source, nativeVerified: requireNative, target: 'windows-x64', checkedAt: new Date().toISOString(), products: required.length + Number(requireNative) };
}

export function assertFreshWindowsArtifacts(root, version, artifactPaths) {
  if (!Array.isArray(artifactPaths)) throw Error('Installer provenance requires artifacts from the current electron-builder run');
  const expected = [`Supercode-Setup-${version}-x64.exe`, `Supercode-Portable-${version}-x64.exe`];
  const actual = artifactPaths.filter(file => typeof file === 'string' && /\.exe$/i.test(file)).map(file => path.resolve(file));
  const wanted = expected.map(name => path.resolve(root, 'release', name));
  if (actual.length !== 2 || new Set(actual).size !== 2 || wanted.some(file => !actual.includes(file))) throw Error('Both current-version installers must belong to the same completed build');
  return expected;
}

export async function writeWindowsChecksums(root = process.cwd(), { artifactPaths } = {}) {
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const expected = assertFreshWindowsArtifacts(root, pkg.version, artifactPaths);
  const checked = await verifyWindowsBuild(root);
  const release = path.join(root, 'release');
  const entries = await fs.readdir(release, { withFileTypes: true });
  const artifacts = [];
  for (const name of expected) {
    const found = entries.find(entry => entry.name === name);
    if (!found?.isFile() || found.isSymbolicLink()) throw Error('Missing Windows artifact: ' + name);
    const bytes = await fs.readFile(path.join(release, name));
    // NSIS and portable launchers may be x86 even when the payload is x64.
    assertWindowsExecutable(bytes, 'bootstrap');
    artifacts.push({ name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  const base = `Supercode-${checked.version}-Windows`;
  await fs.writeFile(path.join(release, `${base}-SHA256SUMS.txt`), artifacts.map(a => `${a.sha256}  ${a.name}`).join('\n') + '\n');
  await fs.writeFile(path.join(release, `${base}-provenance.json`), JSON.stringify({ ...checked, generatedBy: 'electron-builder-afterAllArtifactBuild', signing: 'Inspect Authenticode on each artifact; hashes do not establish publisher trust.', artifacts }, null, 2) + '\n');
  return artifacts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const action = process.argv[2] || 'verify';
  const run = action === 'verify' ? verifyWindowsBuild(process.cwd(), { requireNative: !process.argv.includes('--source-only') }) : Promise.reject(Error('Use verify [--source-only]. Installer checksums are created by npm run package:win after a fresh build.'));
  void run.then(value => console.log(JSON.stringify(value, null, 2))).catch(error => { console.error(error.message); process.exitCode = 1; });
}
