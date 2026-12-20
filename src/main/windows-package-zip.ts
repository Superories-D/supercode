import { constants, promises as fs } from "node:fs";
import { inflateRaw } from "node:zlib";
import { promisify } from "node:util";
import { TextDecoder } from "node:util";
import { packageManifestSchema,type WindowsPackageManifest,type WindowsPackageFile } from "../shared/windows-packages";
import { vaultPathSchema } from "../shared/vault";
import { sha256 } from "./vault-bundle";
const inflate=promisify(inflateRaw),utf8=new TextDecoder("utf-8",{fatal:true});
const crcTable=Uint32Array.from({length:256},(_,index)=>{let value=index;for(let bit=0;bit<8;bit++)value=value&1?0xedb88320^(value>>>1):value>>>1;return value>>>0;});
export function packageCrc32(bytes:Uint8Array){let crc=0xffffffff;for(const byte of bytes)crc=crcTable[(crc^byte)&255]^(crc>>>8);return (crc^0xffffffff)>>>0;}
interface Row {path:string;flags:number;method:number;crc:number;packed:number;bytes:number;offset:number;name:Buffer}
export interface InspectedPackageZip {archiveSha256:string;manifestSha256:string;manifest:WindowsPackageManifest;files:WindowsPackageFile[];contents:Map<string,Buffer>;bytes:number}
const fail=()=>new Error("ZIP 结构、路径或完整性无效");
function extra(bytes:Buffer){let at=0;const seen=new Set<number>();while(at<bytes.length){if(at+4>bytes.length)throw fail();const id=bytes.readUInt16LE(at),size=bytes.readUInt16LE(at+2);if(id===1||seen.has(id)||at+4+size>bytes.length)throw fail();seen.add(id);at+=4+size;}}
/** Reads only the fixed, bounded package format; never invokes an extractor or shell.
 * Central/local headers, descriptors, CRC, complete SHA256 and exact inventory all agree.
 * No directories, links, special files, encryption, ZIP64, extra unlisted files or traversal.
 */
export async function inspectPackageZip(archive:Buffer,limits:{archiveBytes:number;contentBytes:number;files:number;manifestBytes:number}):Promise<InspectedPackageZip>{
 if(archive.length<22||archive.length>limits.archiveBytes)throw Error("ZIP 大小超过允许范围");let end=-1;
 for(let at=archive.length-22;at>=Math.max(0,archive.length-65557);at--)if(archive.readUInt32LE(at)===0x06054b50&&at+22+archive.readUInt16LE(at+20)===archive.length){end=at;break;}
 if(end<0||archive.readUInt16LE(end+4)||archive.readUInt16LE(end+6))throw fail();const count=archive.readUInt16LE(end+10),size=archive.readUInt32LE(end+12),offset=archive.readUInt32LE(end+16);
 if(count<3||count>limits.files+3||count!==archive.readUInt16LE(end+8)||count===0xffff||offset===0xffffffff||size===0xffffffff||offset+size!==end)throw fail();
 const rows:Row[]=[],paths=new Set<string>();let at=offset,total=0;
 for(let index=0;index<count;index++){
  if(at+46>end||archive.readUInt32LE(at)!==0x02014b50)throw fail();const made=archive.readUInt16LE(at+4),needed=archive.readUInt16LE(at+6),flags=archive.readUInt16LE(at+8),method=archive.readUInt16LE(at+10),crc=archive.readUInt32LE(at+16),packed=archive.readUInt32LE(at+20),bytes=archive.readUInt32LE(at+24),names=archive.readUInt16LE(at+28),extras=archive.readUInt16LE(at+30),comments=archive.readUInt16LE(at+32),disk=archive.readUInt16LE(at+34),attributes=archive.readUInt32LE(at+38),local=archive.readUInt32LE(at+42),next=at+46+names+extras+comments;
  if(next>end||needed>20||disk||flags&~0x808||![0,8].includes(method)||packed===0xffffffff||bytes===0xffffffff||local===0xffffffff||local>=offset||!names||names>6000||attributes&0x410)throw fail();
  const mode=attributes>>>16,type=mode&0xf000;if((made>>>8)===3&&type!==0&&type!==0x8000)throw fail();
  const name=archive.subarray(at+46,at+46+names);if(!(flags&0x800)&&name.some(value=>value>127))throw fail();let relative:string;try{relative=utf8.decode(name);vaultPathSchema.parse(relative);}catch{throw fail();}
  if(relative.includes("\\")||relative.endsWith("/")||paths.has(relative.toLowerCase()))throw fail();paths.add(relative.toLowerCase());extra(archive.subarray(at+46+names,at+46+names+extras));total+=bytes;if(total>limits.contentBytes||bytes>limits.contentBytes)throw Error("ZIP 展开内容超过允许范围");
  rows.push({path:relative,flags,method,crc,packed,bytes,offset:local,name});at=next;
 }
 if(at!==end)throw fail();const contents=new Map<string,Buffer>();let localEnd=0;
 for(const row of [...rows].sort((a,b)=>a.offset-b.offset)){
  const start=row.offset;if(start!==localEnd||start+30>offset||archive.readUInt32LE(start)!==0x04034b50)throw fail();const needed=archive.readUInt16LE(start+4),flags=archive.readUInt16LE(start+6),method=archive.readUInt16LE(start+8),crc=archive.readUInt32LE(start+14),packed=archive.readUInt32LE(start+18),bytes=archive.readUInt32LE(start+22),names=archive.readUInt16LE(start+26),extras=archive.readUInt16LE(start+28),data=start+30+names+extras;
  if(needed>20||flags!==row.flags||method!==row.method||names!==row.name.length||data+row.packed>offset||!archive.subarray(start+30,start+30+names).equals(row.name))throw fail();extra(archive.subarray(start+30+names,data));
  if(!(flags&8)&&(crc!==row.crc||packed!==row.packed||bytes!==row.bytes))throw fail();if((flags&8)&&((crc!==0&&crc!==row.crc)||(packed!==0&&packed!==row.packed)||(bytes!==0&&bytes!==row.bytes)))throw fail();
  localEnd=data+row.packed;if(flags&8){const signature=localEnd+4<=offset&&archive.readUInt32LE(localEnd)===0x08074b50;const descriptor=localEnd+(signature?4:0);if(descriptor+12>offset||archive.readUInt32LE(descriptor)!==row.crc||archive.readUInt32LE(descriptor+4)!==row.packed||archive.readUInt32LE(descriptor+8)!==row.bytes)throw fail();localEnd=descriptor+12;}
  if(row.path==="manifest.json"&&row.bytes>limits.manifestBytes)throw Error("迁移资料清单超过允许范围");let bytesOut:Buffer;try{if(row.method===0)bytesOut=Buffer.from(archive.subarray(data,data+row.packed));else{const decoded=await inflate(archive.subarray(data,data+row.packed),{maxOutputLength:Math.max(1,Math.min(limits.contentBytes,row.bytes+1)),info:true}) as unknown as {buffer:Buffer;engine:{bytesWritten:number}};if(decoded.engine.bytesWritten!==row.packed)throw fail();bytesOut=decoded.buffer;}}catch{throw fail();}
  if(bytesOut.length!==row.bytes||packageCrc32(bytesOut)!==row.crc)throw fail();contents.set(row.path,bytesOut);
 }
 if(localEnd!==offset)throw fail();const raw=contents.get("manifest.json"),readme=contents.get("README.md"),checks=contents.get("SHA256SUMS.txt");if(!raw||!readme||!checks)throw fail();let manifest:WindowsPackageManifest;try{manifest=packageManifestSchema.parse(JSON.parse(utf8.decode(raw)));}catch{throw Error("迁移资料包格式或版本不受支持");}
 if(manifest.files.length+3!==contents.size)throw Error("迁移资料包含未列出的文件或缺失文件");for(const file of manifest.files){const value=contents.get(file.path);if(!value||value.length!==file.bytes||sha256(value)!==file.sha256)throw Error("迁移资料文件的完整指纹不一致");}
 const files=[...contents].map(([path,bytes])=>({path,bytes:bytes.length,sha256:sha256(bytes)})).sort((a,b)=>a.path.localeCompare(b.path));
 // SHA256SUMS is descriptive metadata but must enumerate all payload bytes exactly.
 const expected=[{path:"manifest.json",bytes:raw.length,sha256:sha256(raw)},{path:"README.md",bytes:readme.length,sha256:sha256(readme)},...manifest.files].map(file=>`${file.sha256}  ${file.path}`).join("\n")+"\n";
 if(checks.toString("utf8")!==expected)throw Error("迁移资料校验清单不一致");
 return {archiveSha256:sha256(archive),manifestSha256:sha256(raw),manifest,files,contents,bytes:archive.length};
}
export async function readPackageArchive(file:string,maxBytes:number){
 const original=await fs.lstat(file);if(!original.isFile()||original.isSymbolicLink()||original.size>maxBytes||original.size<22)throw Error("请选择允许大小范围内的普通 ZIP 文件");const target=await fs.realpath(file),handle=await fs.open(target,constants.O_RDONLY|(process.platform==="win32"?0:constants.O_NOFOLLOW));
 try{const opened=await handle.stat();if(!opened.isFile()||opened.dev!==original.dev||opened.ino!==original.ino||opened.size!==original.size)throw Error("所选迁移资料在读取时发生变化");const buffer=Buffer.alloc(opened.size);let count=0;while(count<buffer.length){const result=await handle.read(buffer,count,buffer.length-count,count);if(!result.bytesRead)throw Error("所选迁移资料在读取时发生变化");count+=result.bytesRead;}const after=await handle.stat(),current=await fs.stat(file);if(after.size!==opened.size||after.mtimeMs!==opened.mtimeMs||current.dev!==opened.dev||current.ino!==opened.ino||current.size!==opened.size||current.mtimeMs!==opened.mtimeMs||await fs.realpath(file)!==target)throw Error("所选迁移资料在读取时发生变化");return buffer;}finally{await handle.close();}
}
