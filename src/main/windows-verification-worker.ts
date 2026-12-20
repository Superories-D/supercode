import { promises as fs, createReadStream } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { atomicWrite } from "../core/store";
import { verificationWorkerRequestSchema, type VerificationWorkerExit } from "./windows-verification-protocol";

// This wrapper is itself the root of a Windows Job Object. Every child it starts
// inherits that ownership, including test runners that spawn further children.
async function main() {
  if (process.platform !== "win32") throw Error("Windows verification worker is unavailable on this platform");
  const requestFile = process.argv[2];
  if (!requestFile || !path.isAbsolute(requestFile)) throw Error("Verification request is missing");
  const request = verificationWorkerRequestSchema.parse(JSON.parse(await fs.readFile(requestFile, "utf8")));
  const home = await fs.realpath(path.dirname(requestFile));
  if ((await fs.realpath(process.cwd())).toLowerCase() !== home.toLowerCase()) throw Error("Verification runtime home does not match");
  const actual = await fs.realpath(request.executable);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(actual)) hash.update(chunk);
  if (hash.digest("hex") !== request.executableSha256) throw Error("Verification executable changed after preview");
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS; delete env.NODE_EXTRA_CA_CERTS;
  delete env.OPENAI_API_KEY; delete env.CODEX_HOME;
  let issue: string | undefined;
  const child = spawn(actual, request.args, { cwd: request.cwd, env, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.pipe(process.stdout); child.stderr.pipe(process.stderr);
  child.once("error", error => { issue = error.message.slice(0, 4000); });
  const result = await new Promise<VerificationWorkerExit>(resolve => child.once("close", (exitCode, signal) =>
    resolve({version: 1, id: request.id, exitCode, signal, ...(issue ? {issue} : {})})));
  await atomicWrite(path.join(home, "verification-exit.json"), JSON.stringify(result));
  // The target's own exit code is in its durable receipt; wrapper/host failures
  // cannot accidentally satisfy a recipe that expects a non-zero exit code.
  process.exitCode = 0;
}
void main().catch(error => {
  process.stderr.write(`Verification wrapper failed: ${error instanceof Error ? error.message.slice(0, 4000) : "unknown error"}\n`);
  process.exitCode = 70;
});
