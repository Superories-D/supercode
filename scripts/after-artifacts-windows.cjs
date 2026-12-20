// Only the just-completed electron-builder run can create installer provenance.
const path = require('node:path');
module.exports = async function afterAllArtifactBuild(context) {
  const artifactPaths = context.artifactPaths || [];
  if (!artifactPaths.some(file => /\.exe$/i.test(file))) return []; // --dir or other platforms
  const root = path.resolve(__dirname, '..');
  const { writeWindowsChecksums } = await import('./windows-release.mjs');
  await writeWindowsChecksums(root, { artifactPaths });
  const { version } = require('../package.json');
  const current = ['Setup', 'Portable'].map(kind => path.join(root, 'release', `Supercode-${kind}-${version}-x64.exe`));
  if (current.every(file => artifactPaths.some(artifact => typeof artifact === 'string' && path.resolve(artifact) === file))) {
    const { planReleasePrune, applyReleasePrune } = await import('./prune-release-artifacts.mjs');
    const report = await applyReleasePrune(await planReleasePrune(root));
    console.log('Release retention:', JSON.stringify(report));
    if (!report.ready || report.failed.length) throw Error(`Release retention failed: ${report.blockedReason || JSON.stringify(report.failed)}`);
  }
  const base = path.join(root, 'release', `Supercode-${version}-Windows`);
  return [`${base}-SHA256SUMS.txt`, `${base}-provenance.json`];
};
