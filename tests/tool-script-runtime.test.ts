import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolScriptRuntime } from '../src/tool-script-runtime.ts';
import type { LoadedToolScript, ToolScriptContext } from '../tool-scripts.ts';

class FakeWorker {
  onmessage?: (event:{data:unknown})=>void;
  onerror?:()=>void;
  onmessageerror?:()=>void;
  sent: Array<{requestId:number}>=[];
  terminated=false;
  postMessage(message:{requestId:number}){this.sent.push(message);}
  terminate(){this.terminated=true;}
  deliver(data:unknown){this.onmessage?.({data});}
}
const script:LoadedToolScript={id:'git',match:'shell',targets:['git'],script:'git.star',source:'def render(ctx):\n  return {}',revision:'v1'};
const context:ToolScriptContext={name:'bash',target:'git',phase:'Ran',state:'complete',args:{}};
const microtasks=()=>new Promise<void>(resolve=>queueMicrotask(resolve));
test('runtime queues asynchronously, caches validated responses and rejects bad outputs',async()=>{
  const fake=new FakeWorker();
  const runtime=new ToolScriptRuntime(()=>fake as unknown as Worker);
  try{
    assert.equal(runtime.lookup(script,context),undefined);
    assert.equal(fake.sent.length,0);
    await microtasks();
    fake.deliver({ready:true});
    assert.equal(fake.sent.length,1);
    fake.deliver({requestId:fake.sent[0].requestId,value:{headline:'Ran Git'}});
    assert.equal(runtime.lookup(script,context)?.headline,'Ran Git');
    assert.equal(runtime.lookup(script,{...context,state:'error'}),undefined);
    await microtasks();
    fake.deliver({requestId:fake.sent[1].requestId,value:{command:'unexpected'}});
    assert.equal(runtime.lookup(script,{...context,state:'error'}),undefined);
    await microtasks();
    assert.equal(fake.sent.length,2);
  }finally{runtime.dispose();}
});
test('runtime terminates a stalled worker and leaves the caller on fallback',async()=>{
  const fake=new FakeWorker();
  const runtime=new ToolScriptRuntime(()=>fake as unknown as Worker);
  try{
    runtime.lookup(script,context);
    await microtasks();
    fake.deliver({ready:true});
    await new Promise(resolve=>setTimeout(resolve,200));
    assert.equal(fake.terminated,true);
    assert.equal(runtime.lookup(script,context),undefined);
  }finally{runtime.dispose();}
});

test('startup prepares the worker before the first tool presentation', async () => {
  const fake = new FakeWorker();
  let created = 0;
  const runtime = new ToolScriptRuntime(() => { created++; return fake as unknown as Worker; });
  try {
    const warming = runtime.warm();
    assert.equal(created, 1);
    fake.deliver({ ready: true });
    await warming;
    runtime.lookup(script, context);
    await microtasks();
    assert.equal(created, 1);
    assert.equal(fake.sent.length, 1);
    fake.deliver({ requestId: fake.sent[0].requestId, value: { headline: 'Ran Git' } });
    assert.equal(runtime.lookup(script, context)?.headline, 'Ran Git');
  } finally { runtime.dispose(); }
});
