import {createHash} from "node:crypto";
import {promises as fs} from "node:fs";
import path from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {gunzipSync} from "node:zlib";
import {resolveAntigravityCli} from "./antigravity-cli";

const execFileAsync = promisify(execFile);
const MANIFEST_BASE = "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app";
const STORAGE_PREFIX = "/antigravity-public/antigravity-cli/";
const locks = new Map<string, Promise<string>>();

export interface AntigravityInstallOptions {
  fetch?: typeof fetch;
  runVersion?: (cliPath: string) => Promise<string>;
}

function platformName(): string {
  const arch = process.arch === "x64" ? "amd64" : process.arch === "arm64" ? "arm64" : undefined;
  if (!arch) throw Error(`Unsupported Antigravity CLI architecture: ${process.arch}`);
  const os = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : process.platform === "linux" ? "linux" : undefined;
  if (!os) throw Error(`Unsupported Antigravity CLI platform: ${process.platform}`);
  const report=process.platform==="linux"?process.report.getReport() as {header?:{glibcVersionRuntime?:string}}:undefined;
  const musl = process.platform === "linux" && !report?.header?.glibcVersionRuntime;
  return `${os}_${arch}${musl ? "_musl" : ""}`;
}

function archiveBinary(archive: Buffer): Buffer {
  const tar = gunzipSync(archive);
  for (let offset=0; offset+512<=tar.length;) {
    const header=tar.subarray(offset,offset+512);
    if (header.every(byte=>byte===0)) break;
    const name=header.subarray(0,100).toString("utf8").replace(/\0.*$/s,"");
    const prefix=header.subarray(345,500).toString("utf8").replace(/\0.*$/s,"");
    const fileName=prefix ? `${prefix}/${name}` : name;
    const sizeText=header.subarray(124,136).toString("ascii").replace(/\0.*$/s,"").trim();
    const size=/^[0-7]+$/.test(sizeText) ? parseInt(sizeText,8) : -1;
    if (size<0 || offset+512+size>tar.length) throw Error("Invalid Antigravity release archive");
    const type=header[156];
    if (fileName === "antigravity" && (type===0 || type===48)) return Buffer.from(tar.subarray(offset+512,offset+512+size));
    offset+=512+Math.ceil(size/512)*512;
  }
  throw Error("Antigravity release archive did not contain its binary");
}

async function readVersion(cliPath: string): Promise<string> {
  const {stdout} = await execFileAsync(cliPath, ["--version"], {windowsHide:true,shell:false,timeout:15000,maxBuffer:16384,env:{...process.env,AGY_CLI_DISABLE_AUTO_UPDATE:"true"}});
  const value = stdout.trim();
  const match = value.match(/(?:^|\s)v?(\d+\.\d+\.\d+(?:[-+][\w.-]+)?)(?:\s|$)/);
  if (!match) throw Error("Antigravity CLI did not return version information");
  return match[1];
}

export async function probeAntigravityCli(configured: string, runVersion: (cliPath: string) => Promise<string> = readVersion) {
  if (!configured || /[\r\n\0]/.test(configured)) throw Error("Antigravity CLI path is invalid");
  const resolved=await resolveAntigravityCli(configured);
  if (resolved.prefix.length) throw Error("Antigravity CLI must be the official native agy executable");
  const cliPath = resolved.executable;
  const stat = await fs.stat(cliPath);
  if (!stat.isFile()) throw Error("Antigravity CLI path is not a file");
  return {available:true as const,cliPath:configured,version:await runVersion(cliPath)};
}

function validHash(actual: Buffer, expected: string): boolean {
  const normalized = expected.trim();
  if (/^[a-f\d]{128}$/i.test(normalized)) return createHash("sha512").update(actual).digest("hex") === normalized.toLowerCase();
  const base64 = normalized.replace(/^sha512[-:]/i, "");
  if (!/^[A-Za-z\d+/]+={0,2}$/.test(base64)) return false;
  try {
    const wanted = Buffer.from(base64, "base64");
    return wanted.length === 64 && createHash("sha512").update(actual).digest().equals(wanted);
  } catch { return false; }
}

async function request<T>(fetcher: typeof fetch, url: string, consume: (response: Response) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(),url.includes("/manifests/")?30000:300000);
  try {
    const response = await fetcher(url,{signal:controller.signal,redirect:"error"});
    if (!response.ok) throw Error(`Antigravity download failed (${response.status})`);
    return await consume(response);
  } finally { clearTimeout(timer); }
}

async function performInstall(dataRoot: string, options: AntigravityInstallOptions): Promise<string> {
  const root = path.resolve(dataRoot,"antigravity-cli");
  const cliPath = path.join(root,process.platform === "win32" ? "agy.exe" : "agy");
  const fetcher = options.fetch ?? fetch;
  const manifest = await request(fetcher,`${MANIFEST_BASE}/manifests/${platformName()}.json`,response=>response.json()) as {version?:unknown;url?:unknown;sha512?:unknown};
  if (typeof manifest.version !== "string" || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(manifest.version) || typeof manifest.url !== "string" || typeof manifest.sha512 !== "string") throw Error("Invalid Antigravity release manifest");
  let downloadUrl: URL;
  try { downloadUrl = new URL(manifest.url); } catch { throw Error("Invalid Antigravity binary URL"); }
  if (downloadUrl.protocol !== "https:" || downloadUrl.hostname !== "storage.googleapis.com" || !downloadUrl.pathname.startsWith(STORAGE_PREFIX) || downloadUrl.username || downloadUrl.password) throw Error("Antigravity binary URL is outside the official storage bucket");

  await fs.mkdir(root,{recursive:true,mode:0o700});
  const receiptPath=path.join(root,"installed.json");
  try {
    const existing = await fs.readFile(cliPath);
    const receipt=JSON.parse(await fs.readFile(receiptPath,"utf8").catch(()=>"null"));
    const fromVerifiedArchive=receipt?.version===manifest.version && receipt?.url===manifest.url &&
      receipt?.archiveSha512===manifest.sha512 && typeof receipt?.binarySha512==="string" && validHash(existing,receipt.binarySha512);
    if (validHash(existing,manifest.sha512) || fromVerifiedArchive) {
      const version = options.runVersion ? await options.runVersion(cliPath) : await readVersion(cliPath);
      if (version === manifest.version) return cliPath;
    }
  } catch { /* missing, invalid or nonfunctional installation: stage a verified replacement */ }

  const downloaded = await request(fetcher,manifest.url,async response=>Buffer.from(await response.arrayBuffer()));
  if (!validHash(downloaded,manifest.sha512)) throw Error("Antigravity CLI SHA-512 verification failed");
  const bytes = downloadUrl.pathname.endsWith(".tar.gz") ? archiveBinary(downloaded) : downloaded;
  const staging = path.join(root,`.agy-${process.pid}-${Date.now()}.tmp`);
  try {
    await fs.writeFile(staging,bytes,{flag:"wx",mode:0o700});
    if (process.platform !== "win32") await fs.chmod(staging,0o755);
    // Only execute after checksum verification and atomic placement.
    await fs.rename(staging,cliPath);
  } finally { await fs.rm(staging,{force:true}).catch(()=>{}); }
  const version = options.runVersion ? await options.runVersion(cliPath) : await readVersion(cliPath);
  if (version !== manifest.version) throw Error(`Installed Antigravity CLI version ${version} does not match manifest ${manifest.version}`);
  await fs.writeFile(receiptPath,JSON.stringify({version,url:manifest.url,archiveSha512:manifest.sha512,binarySha512:createHash("sha512").update(bytes).digest("hex")}),{mode:0o600});
  return cliPath;
}

export function installAntigravityCli(dataRoot: string, options: AntigravityInstallOptions = {}): Promise<string> {
  const key = path.resolve(dataRoot,"antigravity-cli");
  const prior = locks.get(key);
  if (prior) return prior;
  const work = performInstall(dataRoot,options).finally(()=>{ if (locks.get(key) === work) locks.delete(key); });
  locks.set(key,work);
  return work;
}
