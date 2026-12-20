import {promises as fs} from "node:fs";
import path from "node:path";

export async function resolveAntigravityCli(configured:string):Promise<{executable:string;prefix:string[]}> {
  if (!configured || /[\r\n\0]/.test(configured)) throw Error("Antigravity CLI 路径无效");
  const extensions=process.platform==="win32"&&!path.extname(configured)?[".exe",""]:[""];
  const candidates=path.isAbsolute(configured)||/[\\/]/.test(configured)?[path.resolve(configured)]:
    (process.env.PATH||"").split(path.delimiter).filter(Boolean).flatMap(directory=>extensions.map(ext=>path.join(directory,configured+ext)));
  if (configured==="agy"&&process.platform==="win32"&&process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA,"agy","bin","agy.exe"));
  for (const candidate of candidates) {
    try {
      if (!(await fs.stat(candidate)).isFile()) continue;
      const executable=await fs.realpath(candidate);
      if (/\.(cmd|bat|[mc]?js)$/i.test(executable)) throw Error("请选择官方原生 agy 程序");
      return {executable,prefix:[]};
    } catch(error:any) {if (error.code!=="ENOENT"&&error.code!=="ENOTDIR") throw error;}
  }
  throw Error(`找不到 ${configured}，请在设置中安装或选择 Antigravity CLI`);
}
