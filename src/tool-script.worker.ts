import init, { compile, evaluate, dispose } from '../runtime/starlark/pkg/starlark_probe.js';
import wasmUrl from '../runtime/starlark/pkg/starlark_probe_bg.wasm?url';
import { validateToolScriptPresentation } from '../tool-scripts.ts';

type Task = { requestId:number; revision:string; source:string; context:string };
const scripts = new Map<string,string>();
const scope = self as unknown as { postMessage: (value:unknown)=>void; onmessage: ((event:MessageEvent<Task>)=>void)|null };
void init({module_or_path:wasmUrl}).then(()=>{
scope.onmessage=({data})=>{
  try {
    const old=scripts.get(data.revision);
    if(old!==data.source){
      if(old!==undefined) dispose(data.revision);
      else if(scripts.size>=32){
        const oldest=scripts.keys().next().value!;
        dispose(oldest);scripts.delete(oldest);
      }
      compile(data.revision,data.source);
      scripts.set(data.revision,data.source);
    }
    const value=validateToolScriptPresentation(JSON.parse(evaluate(data.revision,data.context)));
    scope.postMessage({requestId:data.requestId,value});
  }catch(error){
    // A WASM trap can leave its allocator or runtime inconsistent. Never
    // accept further calls on that instance; the host replaces the worker.
    scope.postMessage({requestId:data.requestId,failed:true,trap:error instanceof WebAssembly.RuntimeError});
  }
};
scope.postMessage({ready:true});
}).catch(()=>{throw new Error("Starlark runtime initialization failed")});
