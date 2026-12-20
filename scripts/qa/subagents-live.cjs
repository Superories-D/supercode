// Explicit opt-in: this uses the existing CLI subscription for a small read-only
// real-model acceptance task. Credentials are never copied to the test home.
if(process.env.RELAY_QA_SUBAGENTS_LIVE !== '1'&&!process.argv.includes('--live'))throw Error('Use --live or RELAY_QA_SUBAGENTS_LIVE=1 to run real subscription inference.');
const {build}=require('esbuild');
const path=require('node:path');
const fs=require('node:fs/promises');
(async()=>{
  const outfile=path.resolve('qa-output/subagents/live.cjs');await fs.mkdir(path.dirname(outfile),{recursive:true});
  await build({entryPoints:['scripts/qa/subagents-live.ts'],bundle:true,platform:'node',format:'cjs',outfile});
  require(outfile);
})().catch(error=>{console.error(error.message);process.exitCode=1;});
