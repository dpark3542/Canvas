import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initSync, Workspace, PositionEncoding } from '@astral-sh/ruff-wasm-web';
import { formatPythonSource } from '../src/python-format.ts';

const require = createRequire(import.meta.url);
initSync({ module: readFileSync(join(dirname(require.resolve('@astral-sh/ruff-wasm-web')), 'ruff_wasm_bg.wasm')) });
const formatter = new Workspace({ format: { 'quote-style': 'preserve' } }, PositionEncoding.Utf16);

test('Python command source uses Ruff standard multiline formatting', () => {
  for (const [source, expected] of [
    ['x=1;print(x)', 'x = 1\nprint(x)'],
    ['if x: print(x);print(2)', 'if x:\n    print(x)\n    print(2)'],
    ['def f(x):return x+1', 'def f(x):\n    return x + 1'],
    ["s='a;b';print(s) # comment", "s = 'a;b'\nprint(s)  # comment"],
    ['x=1\n', 'x = 1\n'],
    ['print("hi")', 'print("hi")'],
    ['a=1\n# fmt: off\nb=2;c=3\n# fmt: on\nd=4', 'a = 1\n# fmt: off\nb=2;c=3\n# fmt: on\nd = 4'],
  ]) {
    assert.equal(formatPythonSource(source, formatter), expected);
    assert.equal(formatPythonSource(expected, formatter), expected);
  }
});

test('invalid, unavailable and oversized Python retains the original input', () => {
  for (const source of ['x=', 'if x:', 'print(', 'x=1;'.repeat(9000)]) {
    assert.equal(formatPythonSource(source, formatter), source);
  }
  assert.equal(formatPythonSource('x=1', { format() { throw new Error('unavailable'); } }), 'x=1');
});
