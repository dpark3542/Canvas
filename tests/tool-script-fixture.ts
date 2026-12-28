import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import init,{compile,evaluate,dispose} from '../runtime/starlark/pkg/starlark_probe.js';
import { readBuiltinToolScripts } from '../server/tool-rendering-files.ts';
import { toolPresentation as presentation, type ToolState } from '../src/activity.ts';
import { validateToolScriptPresentation, validateToolScriptRegistrations, type LoadedToolScript, type ToolScriptResolver } from '../tool-scripts.ts';
await init({module_or_path:await readFile(new URL('../runtime/starlark/pkg/starlark_probe_bg.wasm',import.meta.url))});
const builtins=await readBuiltinToolScripts();
const cached=new Set<string>();
const resolve:ToolScriptResolver=(rule,context)=>{
  if(!cached.has(rule.revision)){
    if(cached.size>=32){const oldest=cached.values().next().value!;dispose(oldest);cached.delete(oldest);}
    compile(rule.revision,rule.source);cached.add(rule.revision);
  }
  return validateToolScriptPresentation(JSON.parse(evaluate(rule.revision,JSON.stringify(context))));
};
export function toolPresentation(name:string,args:unknown,state:ToolState,rules:readonly LoadedToolScript[]=[],server?:string,clock?:{startedAtMs?:number;now:number}){
  return presentation(name,args,state,[...rules,...builtins],server,clock,resolve);
}
export function scripts(rows:Array<{id:string;match:'shell'|'native'|'mcp';target:string;source:string}>):LoadedToolScript[]{
  return rows.map(({source,...row})=>({...validateToolScriptRegistrations([{...row,script:row.id+'.star'}])[0],source,revision:createHash('sha256').update(source).digest('hex')}));
}
