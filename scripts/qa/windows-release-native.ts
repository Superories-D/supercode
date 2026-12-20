// Windows-only, synthetic native smoke. Never opens a real account/profile.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { spawnWindowsDomain, inspectWindowsDomain, stopWindowsDomain, releaseWindowsDomain } from '../../src/core/windows-domain';
import { windowsPowerShellEnv, protectDataDirectory } from '../../src/core/powershell';

async function main() {
  if (process.platform !== 'win32') throw Error('Native release acceptance requires Windows; no simulated pass is recorded.');
  const root = process.cwd(), parent = await fs.realpath(os.tmpdir());
  const fixture = await fs.mkdtemp(path.join(parent, 'relay-native-release-'));
  const report: { schemaVersion: number; platform: string; checks: string[]; modelRequests: number; status: string; error?: string } = { schemaVersion: 1, platform: process.platform, checks: [], modelRequests: 0, status: 'running' };
  let nonce: string | undefined;
  try {
    await protectDataDirectory(path.join(root, 'scripts/windows/protect-directory.ps1'), fixture);
    report.checks.push('Private temporary profile protected by Windows ACL');
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
    const script = "Add-Type -AssemblyName System.Security; $text=[Text.Encoding]::UTF8.GetBytes('Relay synthetic encryption acceptance'); $scope=[Security.Cryptography.DataProtectionScope]::CurrentUser; $sealed=[Security.Cryptography.ProtectedData]::Protect($text,$null,$scope); $plain=[Security.Cryptography.ProtectedData]::Unprotect($sealed,$null,$scope); if([Convert]::ToBase64String($text) -ne [Convert]::ToBase64String($plain)){throw 'DPAPI round trip failed'}; [Console]::Write('DPAPI_OK')";
    const encrypted = await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 15000, maxBuffer: 8192, env: windowsPowerShellEnv() });
    assert.equal(encrypted.stdout, 'DPAPI_OK');
    report.checks.push('Current-user DPAPI encrypt/decrypt with synthetic content');
    const home = path.join(fixture, 'Owned process 测试'); await fs.mkdir(home);
    // Keep ownership evidence even if launch fails after the native host starts.
    nonce = randomUUID();
    const child = await spawnWindowsDomain(process.execPath, ['-e', "process.stdout.write('READY\\n');setInterval(()=>{},1000)"], home, { ...process.env }, nonce);
    const exited = once(child, 'close');
    // The process can fail before the readiness wait reaches the later close await.
    void exited.catch(() => undefined);
    await new Promise<void>((resolve, reject) => {
      let output = ''; const timer = setTimeout(() => reject(Error('Native child did not become ready')), 15000);
      child.stdout.on('data', chunk => { output += chunk; if (output.includes('READY\n')) { clearTimeout(timer); resolve(); } });
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('close', () => { clearTimeout(timer); if (!output.includes('READY\n')) reject(Error('Native child exited before ready')); });
    });
    const running = await inspectWindowsDomain(home, nonce); assert(running.attested && running.active > 0);
    report.checks.push('Unicode/space path native Job Object launch and ownership attestation');
    const stopped = await stopWindowsDomain(home, nonce); assert.equal(stopped.active, 0); await exited;
    await releaseWindowsDomain(home, nonce); nonce = undefined;
    await assert.rejects(fs.access(path.join(home, 'relay-owner.json')));
    report.checks.push('Exact owned Job Object termination and durable ownership release');
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed'; report.error = error instanceof Error ? error.message : String(error); throw error;
  } finally {
    let cleanupSafe = !nonce;
    if (nonce) {
      try { cleanupSafe = (await stopWindowsDomain(path.join(fixture, 'Owned process 测试'), nonce)).active === 0; }
      catch { cleanupSafe = false; }
    }
    await fs.mkdir(path.join(root, 'qa-output'), { recursive: true });
    await fs.writeFile(path.join(root, 'qa-output/windows-native-release.json'), JSON.stringify(report, null, 2));
    if (path.dirname(await fs.realpath(fixture)) !== parent || !path.basename(fixture).startsWith('relay-native-release-')) throw Error('Unexpected temporary profile location');
    if (cleanupSafe) await fs.rm(fixture, { recursive: true, force: true });
    else console.error('Retained the synthetic fixture because native shutdown was not confirmed: ' + fixture);
  }
  console.log(JSON.stringify(report, null, 2));
}
void main().catch(error => { console.error(error.message); process.exitCode = 1; });
