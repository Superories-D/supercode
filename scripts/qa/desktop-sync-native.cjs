const { build } = require("esbuild");
const path = require("node:path");
const fs = require("node:fs/promises");

(async () => {
  const directory = path.resolve("qa-output/desktop-sync");
  await fs.mkdir(directory, { recursive: true });
  const outfile = path.join(directory, "native.cjs");
  await build({ entryPoints: ["scripts/qa/desktop-sync-native.ts"], bundle: true, platform: "node", format: "cjs", outfile });
  require(outfile);
})().catch(error => { console.error(error); process.exitCode = 1; });
