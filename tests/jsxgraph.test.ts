import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGraph } from '../src/jsxgraph-spec.ts';

const a = { id: 'A', type: 'point', at: [0, 0] };
const b = { id: 'B', type: 'point', at: [2, 2] };
const line = { id: 'AB', type: 'line', refs: ['A', 'B'] };

test('JSXGraph supports related geometric objects and algorithm-independent steps', () => {
  const spec = parseGraph(JSON.stringify({ elements: [a, b, line, { id: 'G', type: 'glider', at: [1, 1], refs: ['AB'] }], steps: [
    { label: 'Start', active: 'A' }, { label: 'Along AB', active: 'G', highlight: ['AB'] },
  ] }));
  assert.equal(spec.axes, false);
  assert.deepEqual(spec.steps[1], { label: 'Along AB', active: 'G', highlight: ['AB'] });
  assert.throws(() => parseGraph(JSON.stringify({ elements: [a, line, b] })));
  assert.throws(() => parseGraph(JSON.stringify({ elements: [a], steps: [{ label: 'Start', active: 'B' }] })));
});

test('JSXGraph parses arithmetic, parameter bindings, and parametric curves', () => {
  const { axes, elements } = parseGraph(JSON.stringify({ sliders: [{ name: 'a', min: -2, max: 2, value: 1 }], plots: ['a*x^2 - 2^3^2 + sin(pi/2)', '2^-2 + -x^2'] }));
  assert.equal(axes, true);
  const [, first, second] = elements;
  assert(first?.type === 'plot' && second?.type === 'plot');
  assert.equal(first.formula(3, new Map([['a', 2]])), -493);
  assert.equal(second.formula(3, new Map()), -8.75);
  const [curve] = parseGraph(JSON.stringify({ elements: [{ id: 'c', type: 'curve', fx: 'cos(t)', fy: 'sin(t)', domain: [0, 6.283] }] })).elements;
  assert(curve.type === 'curve');
  assert.equal(curve.fx(0, new Map()), 1);
  assert.equal(curve.fy(0, new Map()), 0);
});

test('JSXGraph rejects code, arbitrary element injection and oversized input', () => {
  for (const expr of ['alert(1)', 'globalThis.location', 'x; 2', 'x**2', '(1,2)', 'x[0]', 'x.toString()', 'x+foo', 'constructor']) {
    assert.throws(() => parseGraph(JSON.stringify({ plots: [expr] })), expr);
  }
  assert.throws(() => parseGraph(JSON.stringify({ elements: [{ type: 'text', id: 'T' }] })));
  assert.throws(() => parseGraph(JSON.stringify({ elements: [{ ...a, innerHTML: '<img src=x>' }] })));
  assert.throws(() => parseGraph(JSON.stringify({ elements: [{ ...a, id: '<b>A</b>' }] })));
  assert.throws(() => parseGraph(' '.repeat(17000) + '{"plots":["x"]}'));
});
