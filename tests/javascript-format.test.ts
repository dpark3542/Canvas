import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prettyJavaScript } from '../src/javascript-format.ts';

test('inline JavaScript is formatted without execution and invalid input remains exact', async () => {
  assert.equal(await prettyJavaScript('const x={a:1};console.log(x)'), 'const x = { a: 1 };\nconsole.log(x);');
  assert.equal(await prettyJavaScript('function f(x){return x+1}\n'), 'function f(x) {\n  return x + 1;\n}\n');
  assert.equal(await prettyJavaScript('throw new Error("not executed")'), 'throw new Error("not executed");');
  for (const source of ['const =', 'x'.repeat(32_001), '']) assert.equal(await prettyJavaScript(source),source);
});
