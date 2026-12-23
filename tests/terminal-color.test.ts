import { test } from 'node:test';
import assert from 'node:assert/strict';
import { terminalParts } from '../src/terminal-color.ts';

test('native ANSI colors, truecolor, indexed and resets are displayed without changing text', () => {
  const parts = terminalParts('plain \x1b[1;35mwarn\x1b[0m \x1b[38;2;12;34;56mRGB\x1b[39m \x1b[38;5;196mred\x1b[0m')!;
  assert.equal(parts.map(p => p.text).join(''), 'plain warn RGB red');
  assert.deepEqual(parts.find(p => p.text === 'warn')?.style, {color:'#800080', fontWeight:700});
  assert.equal(parts.find(p => p.text === 'RGB')?.style?.color, 'rgb(12, 34, 56)');
  assert.equal(parts.find(p => p.text === 'red')?.style?.color, 'rgb(255, 0, 0)');
  assert.equal(terminalParts('plain'), undefined);
  assert.equal(terminalParts('\x1b[38:2::7:8:9mRGB')?.[0].style?.color, 'rgb(7, 8, 9)');
});
