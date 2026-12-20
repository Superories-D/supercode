const { build } = require("esbuild");
const fs = require("node:fs/promises");
const path = require("node:path");
if (process.argv.includes("--rotation")) process.env.RELAY_QA_SUBAGENT_ROTATION = "1";
(async () => {
  const directory = path.resolve("qa-output/subagents");
  await fs.mkdir(directory, { recursive: true });
  const outfile = path.join(directory, "native.cjs");
  await build({ entryPoints: ["scripts/qa/subagents-native.ts"], bundle: true, platform: "node", format: "cjs", outfile });
  require(outfile);
})().catch(error => { console.error(error); process.exitCode = 1; });
