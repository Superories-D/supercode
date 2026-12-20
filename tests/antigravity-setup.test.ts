import {afterEach,describe,expect,it,vi} from "vitest";
import {promises as fs} from "node:fs";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {gzipSync} from "node:zlib";
import {installAntigravityCli,probeAntigravityCli} from "../src/core/antigravity-setup";

const roots: string[] = [];
afterEach(async()=>{ await Promise.all(roots.splice(0).map(root=>fs.rm(root,{recursive:true,force:true}))); vi.restoreAllMocks(); });
async function tempRoot() { const root=await fs.mkdtemp(path.join(os.tmpdir(),"agy-setup-test-")); roots.push(root); return root; }
function fixture(payload: Buffer, sha512 = createHash("sha512").update(payload).digest("hex"),fileName="agy.exe") {
  const fetcher=vi.fn(async (input: RequestInfo|URL) => {
    const url=String(input);
    if (url.includes("/manifests/")) return new Response(JSON.stringify({version:"1.5.7",url:`https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.7/windows-x64/${fileName}`,sha512}));
    return new Response(Uint8Array.from(payload));
  }) as unknown as typeof fetch;
  return fetcher;
}

describe("Antigravity CLI managed setup",()=>{
  it("rejects a bad checksum without executing or installing the payload",async()=>{
    const root=await tempRoot(), payload=Buffer.from("untrusted"), runVersion=vi.fn(async()=>"1.5.7");
    await expect(installAntigravityCli(root,{fetch:fixture(payload,"0".repeat(128)),runVersion})).rejects.toThrow(/SHA-512/);
    expect(runVersion).not.toHaveBeenCalled();
    await expect(fs.stat(path.join(root,"antigravity-cli","agy.exe"))).rejects.toThrow();
  });

  it("verifies the manifest payload before use and serializes same-root installs",async()=>{
    const root=await tempRoot(), payload=Buffer.from("verified cli payload"), fetch=fixture(payload), runVersion=vi.fn(async()=>"1.5.7");
    const [a,b]=await Promise.all([installAntigravityCli(root,{fetch,runVersion}),installAntigravityCli(root,{fetch,runVersion})]);
    expect(a).toBe(path.join(root,"antigravity-cli",process.platform === "win32" ? "agy.exe" : "agy"));
    expect(b).toBe(a);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(runVersion).toHaveBeenCalledTimes(1);
    expect(await fs.readFile(a)).toEqual(payload);
  });

  it("probes the configured path and returns the discovered version",async()=>{
    const root=await tempRoot(), cli=path.join(root,"agy.exe");
    await fs.writeFile(cli,"placeholder");
    await expect(probeAntigravityCli(cli,async()=>"1.5.7")).resolves.toEqual({available:true,cliPath:cli,version:"1.5.7"});
  });

  it("reuses a verified archive extraction and replaces a changed installed binary",async()=>{
    const root=await tempRoot(),payload=Buffer.from("official archive binary"),header=Buffer.alloc(512);
    header.write("antigravity");header.write(payload.length.toString(8).padStart(11,"0"),124);header[156]=48;
    const archive=gzipSync(Buffer.concat([header,payload,Buffer.alloc(512-payload.length),Buffer.alloc(1024)]));
    const fetch=fixture(archive,undefined,"agy.tar.gz"),runVersion=vi.fn(async()=>"1.5.7");
    const cli=await installAntigravityCli(root,{fetch,runVersion});
    expect(await fs.readFile(cli)).toEqual(payload);
    await installAntigravityCli(root,{fetch,runVersion});
    expect(fetch).toHaveBeenCalledTimes(3);
    await fs.writeFile(cli,"changed binary");
    await installAntigravityCli(root,{fetch,runVersion});
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(await fs.readFile(cli)).toEqual(payload);
  });
});
