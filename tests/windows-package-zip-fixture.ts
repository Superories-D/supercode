import { deflateRawSync } from "node:zlib";
import { promises as fs } from "node:fs";
import path from "node:path";
import { packageCrc32 } from "../src/main/windows-package-zip";
/** Test-only interoperable classic ZIP writer; production uses the existing native Vault archive. */
export function packageZipFixture(files:{path:string;bytes:Buffer}[],options:{deflate?:boolean;descriptor?:boolean}={}){
 const locals:Buffer[]=[],central:Buffer[]=[];let offset=0;
 for(const file of files){const name=Buffer.from(file.path),bytes=options.deflate?deflateRawSync(file.bytes):file.bytes,crc=packageCrc32(file.bytes),flags=0x800|(options.descriptor?8:0),method=options.deflate?8:0,local=Buffer.alloc(30),header=Buffer.alloc(46);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(20,4);local.writeUInt16LE(flags,6);local.writeUInt16LE(method,8);if(!options.descriptor){local.writeUInt32LE(crc,14);local.writeUInt32LE(bytes.length,18);local.writeUInt32LE(file.bytes.length,22);}local.writeUInt16LE(name.length,26);
  header.writeUInt32LE(0x02014b50);header.writeUInt16LE(20,4);header.writeUInt16LE(20,6);header.writeUInt16LE(flags,8);header.writeUInt16LE(method,10);header.writeUInt32LE(crc,16);header.writeUInt32LE(bytes.length,20);header.writeUInt32LE(file.bytes.length,24);header.writeUInt16LE(name.length,28);header.writeUInt32LE(offset,42);locals.push(local,name,bytes);let descriptor=Buffer.alloc(0);if(options.descriptor){descriptor=Buffer.alloc(16);descriptor.writeUInt32LE(0x08074b50);descriptor.writeUInt32LE(crc,4);descriptor.writeUInt32LE(bytes.length,8);descriptor.writeUInt32LE(file.bytes.length,12);locals.push(descriptor);}central.push(header,name);offset+=local.length+name.length+bytes.length+descriptor.length;
 }
 const directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...locals,directory,end]);
}
export async function packageZipDirectory(directory:string,files:{path:string}[]){return packageZipFixture(await Promise.all(files.map(async file=>({path:file.path,bytes:await fs.readFile(path.join(directory,file.path))}))),{deflate:true,descriptor:true});}
