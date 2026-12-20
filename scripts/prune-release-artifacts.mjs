import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const number = '(?:0|[1-9][0-9]*)';
const identifier = `(?:${number}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
const semver = `${number}\\.${number}\\.${number}(?:-${identifier}(?:\\.${identifier})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?`;
const validVersion = new RegExp(`^${semver}$`);
const patterns = [
  [new RegExp(`^Supercode-(?:Setup|Portable)-(${semver})-(?:x64|arm64|ia32)\\.exe$`), 'file'],
  [new RegExp(`^Supercode-Setup-(${semver})-(?:x64|arm64|ia32)\\.exe\\.blockmap$`), 'file'],
  [new RegExp(`^Supercode-(${semver})-Windows-(?:provenance\\.json|SHA256SUMS\\.txt|verification\\.json)$`), 'file'],
  [new RegExp(`^Supercode-Windows-Source-(${semver})\\.zip(?:\\.sha256)?$`), 'file'],
  [new RegExp(`^desktop-(${semver})$`), 'directory'],
];

// SemVer precedence: build metadata is ignored; numeric identifiers compare numerically.
function compareVersions(left, right) {
  const parse = value => {
    const [, major, minor, patch, prerelease] = value.split('+')[0].match(/^([0-9]+)\.([0-9]+)\.([0-9]+)(?:-(.+))?$/);
    return { core: [major, minor, patch].map(value => BigInt(value)), prerelease: prerelease?.split('.') };
  };
  const a = parse(left), b = parse(right);
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i] < b.core[i] ? -1 : 1;
  }
  if (!a.prerelease || !b.prerelease) return a.prerelease ? -1 : b.prerelease ? 1 : 0;
  for (let i = 0; i < Math.max(a.prerelease.length, b.prerelease.length); i++) {
    const x = a.prerelease[i], y = b.prerelease[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xNumeric = /^[0-9]+$/.test(x), yNumeric = /^[0-9]+$/.test(y);
    if (xNumeric && yNumeric) return BigInt(x) < BigInt(y) ? -1 : 1;
    if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

function samePath(left, right) {
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function inside(release, target) {
  const relative = path.relative(release, target);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// Check every ancestor with lstat before realpath/readdir: never traverse a junction.
async function assertAnchor(root) {
  const release = path.join(root, 'release');
  let cursor = path.parse(release).root;
  for (const component of release.slice(cursor.length).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, component);
    const stat = await fs.lstat(cursor);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error(`Unsafe release ancestor (link or non-directory): ${cursor}`);
    if (!samePath(await fs.realpath(cursor), cursor)) throw Error(`Release ancestor resolves elsewhere: ${cursor}`);
  }
  return release;
}

async function checkedStat(release, target) {
  if (!inside(release, target)) throw Error(`Target escapes release: ${target}`);
  let cursor = release;
  let stat;
  for (const component of path.relative(release, target).split(path.sep)) {
    cursor = path.join(cursor, component);
    stat = await fs.lstat(cursor);
    if (stat.isSymbolicLink()) throw Error(`Refusing symlink/junction: ${cursor}`);
    const real = await fs.realpath(cursor);
    if (!inside(release, real) || !samePath(real, cursor)) throw Error(`Target resolves outside its release path: ${cursor}`);
  }
  if (!stat.isFile() && !stat.isDirectory()) throw Error(`Unsupported release entry: ${target}`);
  return stat;
}

async function scan(release, target, nodes = []) {
  const stat = await checkedStat(release, target);
  let bytes = stat.isFile() ? stat.size : 0;
  if (stat.isDirectory()) {
    for (const name of (await fs.readdir(target)).sort()) bytes += await scan(release, path.join(target, name), nodes);
  }
  nodes.push({ path: target, directory: stat.isDirectory(), dev: stat.dev, ino: stat.ino });
  return bytes;
}

async function currentArtifacts(release, version) {
  for (const kind of ['Setup', 'Portable']) {
    const target = path.join(release, `Supercode-${kind}-${version}-x64.exe`);
    const stat = await checkedStat(release, target);
    if (!stat.isFile() || stat.size === 0) throw Error(`Missing or empty current ${kind}: ${target}`);
  }
}

export async function planReleasePrune(root = projectRoot) {
  root = path.resolve(root);
  const release = await assertAnchor(root);
  const { version } = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  if (typeof version !== 'string' || !validVersion.test(version)) throw Error('package.version must be an exact semantic version');
  const plan = { root, release, version, ready: false, blockedReason: null, targets: [], refused: [] };
  try {
    await currentArtifacts(release, version);
  } catch (error) {
    plan.blockedReason = error.message;
    return plan;
  }
  plan.ready = true;
  for (const name of (await fs.readdir(release)).sort()) {
    const match = patterns.map(([pattern, kind]) => ({ match: name.match(pattern), kind })).find(entry => entry.match);
    if (!match || compareVersions(match.match[1], version) >= 0) continue;
    const target = path.join(release, name);
    try {
      const stat = await checkedStat(release, target);
      if ((match.kind === 'directory') !== stat.isDirectory()) throw Error(`Unexpected entry type: ${target}`);
      const bytes = await scan(release, target);
      plan.targets.push({ path: target, kind: match.kind, bytes });
    } catch (error) {
      plan.refused.push({ path: target, reason: error.message });
    }
  }
  return plan;
}

export async function applyReleasePrune(plan) {
  // Re-plan rather than trusting a stale or caller-modified target list.
  const fresh = await planReleasePrune(plan.root);
  const report = { ...fresh, deleted: [], failed: [] };
  if (!fresh.ready) return report;
  if (!samePath(fresh.release, plan.release) || fresh.version !== plan.version) throw Error('Release root/version changed; create a new prune plan');
  if (fresh.refused.length || plan.refused.length) throw Error(`Unsafe release targets; nothing deleted: ${JSON.stringify(fresh.refused.length ? fresh.refused : plan.refused)}`);
  const requested = new Set(plan.targets.map(target => target.path));
  for (const target of fresh.targets.filter(target => requested.has(target.path))) {
    try {
      await assertAnchor(fresh.root);
      await currentArtifacts(fresh.release, fresh.version);
      const nodes = [];
      await scan(fresh.release, target.path, nodes); // Preflight the entire tree before its first unlink.
      for (const node of nodes) {
        await assertAnchor(fresh.root);
        const stat = await checkedStat(fresh.release, node.path);
        if (stat.dev !== node.dev || stat.ino !== node.ino || stat.isDirectory() !== node.directory) throw Error(`Target changed during pruning: ${node.path}`);
        // Avoid recursive rm: each descendant is independently checked, and links are never followed.
        if (node.directory) await fs.rmdir(node.path);
        else await fs.unlink(node.path);
      }
      report.deleted.push(target.path);
    } catch (error) {
      report.failed.push({ path: target.path, reason: error.message });
      break; // Stop after the first failure; report partial progress explicitly.
    }
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    if (process.argv.slice(2).some(arg => !['--apply', '--dry-run'].includes(arg)) || (process.argv.includes('--apply') && process.argv.includes('--dry-run'))) throw Error('Usage: node scripts/prune-release-artifacts.mjs [--dry-run | --apply]');
    const plan = await planReleasePrune();
    const apply = process.argv.includes('--apply');
    const result = apply ? await applyReleasePrune(plan) : plan;
    console.log(JSON.stringify({ mode: apply ? 'apply' : 'dry-run', ...result }, null, 2));
    if (!result.ready || result.refused.length || result.failed?.length) process.exitCode = 1;
  } catch (error) {
    console.error(`Release pruning failed: ${error.message}`);
    process.exitCode = 1;
  }
}
