import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import init, { compile, evaluate, dispose } from '../runtime/starlark/pkg/starlark_probe.js';

test('bundled Starlark runs frozen pure functions and bounds caller-controlled work', async () => {
  const wasm = await init({ module_or_path: await readFile(new URL('../runtime/starlark/pkg/starlark_probe_bg.wasm', import.meta.url)) });
  const input = JSON.stringify({phase:'Ran', args:{argv:['git','status']}});
  compile('valid', 'def render(ctx):\n  return {"headline":ctx["phase"]+" "+ctx["args"]["argv"][1]}');
  for (let i = 0; i < 100; i++) assert.deepEqual(JSON.parse(evaluate('valid', input)), { headline:'Ran status' });

  for (const [id, source, expected] of [
    ['mutate', 'def render(ctx):\n  ctx["args"]["argv"].append("bad")\n  return {}', /Immutable/],
    ['global', 'a=[]\ndef render(ctx):\n  a.append(1)\n  return {}', /Immutable/],
    ['load', 'load("other.star", "foo")\ndef render(ctx):\n  return {}', /No imports/],
    ['fs', 'def render(ctx):\n  return open("/etc/passwd")', /not found/],
    ['network', 'def render(ctx):\n  return fetch("https://example.com")', /not found/],
    ['ticks', 'def render(ctx):\n  x=0\n  for n in range(10000000):\n    x+=n\n  return x', /10000 ticks/],
    ['heap', 'def render(ctx):\n  return "x"*3000000', /Heap memory limit/],
    ['return', 'def render(ctx):\n  return "x"*10000', /result too large/],
  ] as const) {
    assert.throws(() => { compile(id,source); evaluate(id,input); }, error => expected.test(String(error)), id);
    dispose(id);
  }
  assert.throws(() => wasm.memory.grow(512), /Maximum memory size exceeded/);
  dispose('valid');
  assert.throws(() => evaluate('valid', input), error => String(error).includes('not registered'));
});
