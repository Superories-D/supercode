import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const digest=value=>createHash('sha256').update(value).digest('hex');
async function files(root,relative){
 const directory=path.join(root,relative),result=[];
 for(const item of (await fs.readdir(directory,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
  const name=relative+'/'+item.name;
  if(item.isDirectory())result.push(...await files(root,name));
  else if(item.isFile())result.push(name);
  else throw Error('Build inputs and products must be regular files: '+name);
 }
 return result;
}
export async function buildFingerprint(root=process.cwd()){
 const names=await buildInputs(root);
 const hash=createHash('sha256');for(const name of names.sort())hash.update(JSON.stringify([name,digest(await fs.readFile(path.join(root,name)))]));return hash.digest('hex');
}
export async function buildInputs(root=process.cwd()){
 const names=new Set([...await files(root,'src'),'package.json','package-lock.json','tsconfig.json','scripts/build.mjs','scripts/build-windows-native.mjs','scripts/build-state.mjs']);
 const pkg=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
 async function add(relative,optional=false){
  if(typeof relative!=='string'||!relative||path.isAbsolute(relative)||relative.split(/[\\/]/).includes('..')||/[?*]/.test(relative))throw Error('Build input must be a relative literal path');
  relative=relative.replaceAll('\\','/');
  if(relative.startsWith('dist/'))return; // Generated products are verified separately.
  try{
   const stat=await fs.lstat(path.join(root,relative));
   if(stat.isSymbolicLink())throw Error('Build inputs must not be symlinks: '+relative);
   if(stat.isDirectory())for(const file of await files(root,relative))names.add(file);
   else if(stat.isFile())names.add(relative);
   else throw Error('Build input is not a regular file: '+relative);
  }catch(error){if(!optional||error.code!=='ENOENT')throw error;}
 }
 // Hash the resources actually shipped beside app.asar, including PowerShell.
 for(const resource of pkg.build?.extraResources||[])await add(typeof resource==='string'?resource:resource.from);
 for(const key of ['beforePack','afterPack','afterAllArtifactBuild'])if(pkg.build?.[key])await add(pkg.build[key]);
 for(const file of ['scripts/windows-assets.mjs','scripts/windows-release.mjs','scripts/windows-notices.mjs','scripts/prune-release-artifacts.mjs','build-resources','LICENSE'])await add(file,true);
 return [...names].sort();
}
export async function writeBuildManifest(root=process.cwd(),expectedSource,options={}){
 const source=await buildFingerprint(root);
 if(expectedSource&&source!==expectedSource)throw Error('Sources changed during build; run npm run build again');
 const products=[];for(const name of await files(root,'dist')){
  if(name==='dist/build-manifest.json')continue;
  products.push({name,sha256:digest(await fs.readFile(path.join(root,name)))});
 }
 const {version}=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
 const manifest={schemaVersion:2,version,source,createdAt:new Date().toISOString(),node:process.versions.node,platform:process.platform,arch:process.arch,target:options.target||'all',products};
 await fs.writeFile(path.join(root,'dist/build-manifest.json'),JSON.stringify(manifest,null,2));return manifest;
}
export async function assertBuild(root=process.cwd()){
 let manifest;try{manifest=JSON.parse(await fs.readFile(path.join(root,'dist/build-manifest.json'),'utf8'));}catch{throw Error('Build manifest unavailable; run npm run build before packaging');}
 const {version}=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
 if(manifest.version!==version||manifest.source!==await buildFingerprint(root))throw Error('Compiled output is stale; run npm run build before packaging');
 const names=(await files(root,'dist')).filter(n=>n!=='dist/build-manifest.json').sort(),products=manifest.products;
 if(!Array.isArray(products)||products.length!==names.length||new Set(products.map(p=>p.name)).size!==names.length||products.some(p=>!names.includes(p.name)))throw Error('Build product inventory changed; run npm run build again');
 for(const product of products)if(digest(await fs.readFile(path.join(root,product.name)))!==product.sha256)throw Error('Build product changed: '+product.name+'; run npm run build again');
 return manifest;
}
