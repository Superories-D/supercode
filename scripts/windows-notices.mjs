// Ship the exact installed production dependency licenses with Windows builds.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export async function writeWindowsNotices(root = process.cwd()) {
  const lock = JSON.parse(await fs.readFile(path.join(root, 'package-lock.json'), 'utf8'));
  const output = path.join(root, 'dist', 'notices');
  await fs.mkdir(output, { recursive: true });
  const inventory = [], texts = [];
  for (const [relative, info] of Object.entries(lock.packages || {}).sort(([a], [b]) => a.localeCompare(b))) {
    if (!relative || info.dev || info.devOptional || !relative.startsWith('node_modules/')) continue;
    if (relative.split('/').includes('..')) throw Error('Unsafe dependency path in lockfile');
    const directory = path.join(root, relative);
    let metadata;
    try { metadata = JSON.parse(await fs.readFile(path.join(directory, 'package.json'), 'utf8')); }
    catch (error) { if (info.optional && error.code === 'ENOENT') continue; throw Error('Missing production dependency: ' + relative); }
    if (metadata.version !== info.version) throw Error('Installed dependency differs from lockfile: ' + relative);
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const licenses = [];
    for (const entry of entries.filter(e => e.isFile() && /^(?:license|licence|copying|notice)(?:[._-]|$)/i.test(e.name))) {
      const buffer = await fs.readFile(path.join(directory, entry.name));
      if (buffer.length > 2 * 1024 * 1024) throw Error('Unexpectedly large license: ' + relative);
      licenses.push({ file: entry.name, sha256: createHash('sha256').update(buffer).digest('hex') });
      texts.push(`\n${'='.repeat(72)}\n${metadata.name} ${metadata.version} — ${entry.name}\n${'='.repeat(72)}\n${buffer.toString('utf8')}\n`);
    }
    inventory.push({ name: metadata.name, version: metadata.version, license: metadata.license || info.license || 'SEE PACKAGE LICENSE', source: relative, licenses });
  }
  // This is an inventory, not a legal assertion of license compatibility.
  await fs.writeFile(path.join(output, 'dependencies.json'), JSON.stringify({ schemaVersion: 1, dependencies: inventory }, null, 2) + '\n');
  await fs.writeFile(path.join(output, 'THIRD-PARTY-NOTICES.txt'), 'Supercode — third-party production dependency notices\n\nGenerated from the pinned package-lock.json and installed package licenses.\nElectron and Chromium notices are also shipped by the Windows packager.\n' + texts.join(''));
  await fs.copyFile(path.join(root, 'LICENSE'), path.join(output, 'Supercode-LICENSE.txt'));
  return inventory;
}
