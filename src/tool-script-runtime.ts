import { validateToolScriptPresentation, type LoadedToolScript, type ToolScriptContext, type ToolScriptPresentation } from '../tool-scripts.ts';

type Entry = { key:string; script:LoadedToolScript; context:string };
type Active = Entry & { requestId:number };
type Cached = { value:ToolScriptPresentation|undefined };
const MAX_CACHE=512, MAX_QUEUE=128, MAX_BYTES=256*1024;
const EXECUTION_MS=150, STARTUP_MS=8_000;
export class ToolScriptRuntime {
  private worker?:Worker;
  private ready=false;
  private warmResolve?:()=>void;
  private stopped=false;
  private active?:Active;
  private timer?:ReturnType<typeof setTimeout>;
  private lastId=0;
  private revision=0;
  private queue=new Map<string,Entry>();
  private results=new Map<string,Cached>();
  private listeners=new Set<()=>void>();
  private readonly createWorker:()=>Worker;
  constructor(createWorker=()=>new Worker(new URL('./tool-script.worker.ts',import.meta.url),{type:'module'})){this.createWorker=createWorker;}
  subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>this.listeners.delete(listener);};
  snapshot=()=>this.revision;
  lookup(script:LoadedToolScript, context:ToolScriptContext):ToolScriptPresentation|undefined {
    if(this.stopped || script.source.length>65_536 || script.revision.length>128)return;
    let serialized:string;
    try{serialized=JSON.stringify(context);}catch{return;}
    if(new TextEncoder().encode(serialized).length>MAX_BYTES)return;
    const key=JSON.stringify([script.id,script.revision,serialized]);
    if(this.results.has(key))return this.results.get(key)?.value;
    if(this.active?.key===key || this.queue.has(key) || this.queue.size>=MAX_QUEUE)return;
    this.queue.set(key,{key,script,context:serialized});
    // Render callers must never start the worker or publish state synchronously.
    queueMicrotask(()=>this.pump());
  }
  private publish(key:string,value:ToolScriptPresentation|undefined){
    this.results.set(key,{value});
    if(this.results.size>MAX_CACHE)this.results.delete(this.results.keys().next().value!);
    this.revision++;
    for(const listener of this.listeners)listener();
  }
  private clearTimer(){if(this.timer!==undefined)clearTimeout(this.timer);this.timer=undefined;}
  private stopWorker(){
    this.clearTimer();this.worker?.terminate();this.worker=undefined;this.ready=false;
    this.warmResolve?.();this.warmResolve=undefined;
  }
  private failActive(){
    const active=this.active;this.active=undefined;this.stopWorker();
    if(active)this.publish(active.key,undefined);
    this.pump();
  }
  warm():Promise<void>{
    if(this.ready || this.stopped)return Promise.resolve();
    return new Promise(resolve=>{this.warmResolve=resolve;this.pump(true);if(!this.worker){this.warmResolve=undefined;resolve();}});
  }
  private pump(warming=false){
    if(this.stopped || this.active || (!warming && !this.queue.size))return;
    if(!this.worker){
      let worker:Worker;
      try{worker=this.createWorker();}catch{
        for(const key of this.queue.keys())this.publish(key,undefined);
        this.queue.clear();return;
      }
      this.worker=worker;
      const fail=()=>{
        if(this.worker!==worker)return;
        if(this.active)this.failActive();
        else {
          const keys=[...this.queue.keys()];this.queue.clear();this.stopWorker();
          for(const key of keys)this.publish(key,undefined);
        }
      };
      worker.onerror=fail;worker.onmessageerror=fail;
      worker.onmessage=({data})=>{
        if(this.worker!==worker)return;
        if(data?.ready===true && !this.ready){this.clearTimer();this.ready=true;this.warmResolve?.();this.warmResolve=undefined;this.pump();return;}
        const active=this.active;if(!active || data?.requestId!==active.requestId)return;
        this.clearTimer();this.active=undefined;
        let value:ToolScriptPresentation|undefined;
        if(!data.failed){try{value=validateToolScriptPresentation(data.value??null);}catch{/* native fallback */}}
        if(data.trap)this.stopWorker();
        this.publish(active.key,value);this.pump();
      };
      this.timer=setTimeout(fail,STARTUP_MS);
      return;
    }
    if(!this.ready || !this.queue.size)return;
    const entry=this.queue.values().next().value!;
    this.queue.delete(entry.key);
    const requestId=++this.lastId;
    this.active={...entry,requestId};
    this.timer=setTimeout(()=>this.failActive(),EXECUTION_MS);
    try{this.worker.postMessage({requestId,revision:entry.script.revision,source:entry.script.source,context:entry.context});}
    catch{this.failActive();}
  }
  dispose(){this.stopped=true;this.stopWorker();this.active=undefined;this.queue.clear();this.results.clear();this.listeners.clear();}
}
