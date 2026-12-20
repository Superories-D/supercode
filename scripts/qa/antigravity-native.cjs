const {build}=require('esbuild');
const fs=require('node:fs/promises');
const path=require('node:path');
(async()=>{
  const root=path.resolve('qa-output/antigravity-native');await fs.mkdir(root,{recursive:true});
  const outfile=path.join(root,'native.cjs');
  await build({entryPoints:['scripts/qa/antigravity-native.ts'],bundle:true,platform:'node',format:'cjs',outfile});
  require(outfile);
})().catch(error=>{console.error(error);process.exitCode=1;});
