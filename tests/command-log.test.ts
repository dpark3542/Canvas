import {toolPresentation} from './tool-script-fixture.ts';
const commandLogKind=(command:string)=>toolPresentation('bash',{command},'complete').rule?.log;
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commandLogParts } from '../src/command-log.ts';

test('recognizes build and package commands, including literal output limiters', () => {
  for (const command of ['cargo test', 'cargo build 2>&1 | tail -n 10', '/bin/zsh -lc "cargo check"', 'cargo clippy']) assert.equal(commandLogKind(command), 'cargo', command);
  for (const command of ['g++ main.cpp', 'clang++-19 main.cpp |& head']) assert.equal(commandLogKind(command), 'compiler', command);
  assert.equal(commandLogKind('rustc main.rs'), 'rustc');
  for (const command of ['pip install requests', 'pip3.12 download requests', 'python -m pip check', 'python3 -m pip install x | tail']) assert.equal(commandLogKind(command), 'pip', command);
  for (const command of ['echo cargo test', 'python script.py', 'cargo test --message-format=json', 'rustc --error-format=json main.rs', 'pip list --format=json', 'pip list --format json', 'cargo run', 'cargo test | arbitrary']) assert.equal(commandLogKind(command), undefined, command);
});

test('only decorates recognized log text, preserving content and line endings', () => {
  const raw = "   Compiling demo v0.1.0\r\nwarning: unused import\nmain.cpp:2:3: error: expected ';'\nnormal line of stdout\ntest a::b ... ok\ntest c ... FAILED\ntest result: FAILED. 1 passed; 1 failed\n";
  const parts = commandLogParts(raw, ['cargo','compiler'])!;
  assert.equal(parts.map(p => p.text).join(''), raw);
  assert.deepEqual(parts.filter(p => p.tone).map(p => [p.text, p.tone]), [
    ['Compiling','progress'], ['warning','warning'], ['error','error'], ['ok','success'], ['FAILED','error'], ['FAILED','error'],
  ]);
  assert.equal(commandLogParts('ordinary test output: ok\n', ['cargo']), undefined);
  assert.equal(commandLogParts(raw, []), undefined);
  assert.equal(commandLogParts('running 1 test\r\nfailures:\n', ['cargo']), undefined);
  const pip = 'Collecting numpy\n  Downloading numpy.whl\nSuccessfully installed numpy-1.0\nWARNING: example warning\nERROR: no matching distribution\n[notice] A new release\n';
  const parsed = commandLogParts(pip, ['pip'])!;
  assert.equal(parsed.map(p => p.text).join(''), pip);
  assert.deepEqual(parsed.filter(p => p.tone).map(p => p.tone), ['warning','error','note']);
  assert.equal(commandLogParts('x'.repeat(128001), ['cargo']), undefined);
});

test('fallback matches upstream ANSI colors, not a universal semantic palette', () => {
  const color = (line: string, kind: 'cargo' | 'compiler' | 'pip') => commandLogParts(line, [kind])?.find(p => p.tone)?.style?.color;
  assert.equal(color('Compiling sample', 'cargo'), '#008000');
  assert.equal(color('warning: unused variable', 'cargo'), '#808000');
  assert.equal(color('main.cpp:2:9: warning: unused variable', 'compiler'), '#800080');
  assert.equal(color('test something ... ignored', 'cargo'), '#808000');
  assert.equal(color('ERROR: failed', 'pip'), '#800000');
  assert.equal(color('Successfully installed sample', 'pip'), undefined);
});
