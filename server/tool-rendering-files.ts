import { readdir, open, realpath, stat as pathStat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { validateToolScriptRegistrations, type LoadedToolScript, type ToolScriptRegistration } from '../tool-scripts.ts';

const bundledDirectory = fileURLToPath(new URL('../tool-customizations/', import.meta.url));
async function readBounded(root:string, name:string, max:number) {
  const base=await realpath(root);
  const path=resolve(base,name);
  const actual=await realpath(path);
  // Scripts and manifests are user-supplied source, not a general file
  // reader. Never follow symlinks outside the registration directory.
  if (!actual.startsWith(base+sep) || actual!==path) throw new Error('Invalid script path');
  const file=await open(actual, constants.O_RDONLY | (process.platform==='win32'?0:constants.O_NOFOLLOW|constants.O_NONBLOCK));
  try {
    const stat=await file.stat();
    if (!stat.isFile() || stat.size>max) throw new Error('Invalid script file');
    const buffer=Buffer.alloc(max+1);
    let bytesRead=0;
    while(bytesRead<buffer.length) {
      const part=await file.read(buffer,bytesRead,buffer.length-bytesRead,bytesRead);
      if(!part.bytesRead)break;
      bytesRead+=part.bytesRead;
    }
    const current=await pathStat(path);
    if(bytesRead>max || bytesRead!==stat.size || current.dev!==stat.dev || current.ino!==stat.ino || current.mtimeMs!==stat.mtimeMs || current.size!==stat.size || await realpath(path)!==actual) throw new Error('Invalid script file');
    return new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,bytesRead));
  } finally { await file.close(); }
}
async function loadScript(directory:string, rule:ToolScriptRegistration, builtin=false):Promise<LoadedToolScript> {
  const source=await readBounded(directory,rule.script,65_536);
  return {...rule,source,revision:createHash('sha256').update(source).digest('hex'),...(builtin && {builtin:true})};
}
export async function readBuiltinToolScripts() {
  const manifest=JSON.parse(await readBounded(bundledDirectory,'manifest.json',8192));
  return Promise.all(validateToolScriptRegistrations(manifest).map(rule=>loadScript(bundledDirectory,rule,true)));
}
export async function readToolRenderingFiles(directory:string) {
  const entries=await readdir(directory,{withFileTypes:true}).catch((error:NodeJS.ErrnoException)=>error.code==='ENOENT'?[]:undefined);
  if (!entries) return;
  const candidates:LoadedToolScript[]=[];
  for(const entry of entries.filter(entry=>entry.isFile() && /^[\w.-]+\.json$/.test(entry.name)).sort((a,b)=>a.name.localeCompare(b.name,'en')).slice(0,100)) {
    try {
      const rule=validateToolScriptRegistrations([JSON.parse(await readBounded(directory,entry.name,8192))])[0];
      if(rule.id.startsWith('builtin-')) throw new Error('Reserved ID');
      candidates.push(await loadScript(directory,rule));
    } catch { /* Legacy, malformed or unreadable configurations are ignored. */ }
  }
  return candidates.filter(rule=>{
    const { source, revision, ...manifest }=rule;
    return candidates.every(other=>{
      if(other===rule)return true;
      const {source:_source,revision:_revision,...otherManifest}=other;
      try {validateToolScriptRegistrations([manifest,otherManifest]);return true;}catch{return false;}
    });
  });
}
