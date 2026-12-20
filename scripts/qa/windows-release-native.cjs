const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { build } = require('esbuild');
(async () => {
  if (process.platform !== 'win32') throw Error('This acceptance gate requires Windows.');
  const root = path.resolve(__dirname, '../..');
  const folder = path.join(root, 'qa-output/windows-release');
  const file = path.join(folder, 'native.cjs');
  await fs.mkdir(folder, { recursive: true });
  await build({ entryPoints: [path.join(root, 'scripts/qa/windows-release-native.ts')], outfile: file, bundle: true, platform: 'node', format: 'cjs', target: 'node22' });
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file], { cwd: root, env: process.env, windowsHide: true, stdio: 'inherit' });
    child.once('error', reject); child.once('exit', code => code === 0 ? resolve() : reject(Error('Native acceptance failed: ' + code)));
  });
})().catch(error => { console.error(error.message); process.exitCode = 1; });
