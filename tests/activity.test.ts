import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Block, ToolExecution } from '../shared.ts';
import { activityDuration, activityParts, executionDuration, explorationSummary, toolArguments, toolDuration, toolKind, shellCommandLabel, toolPresentation, toolPreview, toolState } from '../src/activity.ts';

const result = { content: [{ type: 'text' as const, text: 'output' }], details: {} };
const call = (id: string, name = 'read'): Extract<Block, { type: 'toolCall' }> => ({ type: 'toolCall', id, name, arguments: { path: id } });

test('tool labels use native outcomes, not the end of an assistant message', () => {
  assert.equal(toolState(undefined, true), 'pending');
  assert.equal(toolState(undefined, false), 'incomplete');
  const execution: ToolExecution = { toolName: 'bash', args: {}, running: true, result };
  assert.equal(toolState(execution, true), 'running', 'Partial output is not completion.');
  assert.equal(toolState(execution, false), 'incomplete', 'A settled run cannot shimmer indefinitely.');
  assert.equal(toolState({ ...execution, running: false }, true), 'complete');
  assert.equal(toolState({ ...execution, running: false, isError: true }, false), 'error');
  assert.equal(toolPresentation('bash', { command: 'npm test' }, 'running').label, 'Running');
  assert.equal(toolPresentation('bash', { command: 'npm test' }, 'complete').label, 'Ran');
  assert.equal(toolPresentation('powershell', { command: 'Get-ChildItem' }, 'running').label, 'Running');
  assert.equal(toolPresentation('extension_command', { command: 'native command' }, 'complete').kind, 'command');
  assert.equal(toolPresentation('read', { path: 'a' }, 'incomplete').label, 'Read not completed');
  assert.equal(toolPresentation('read', { path: 'a' }, 'error').label, 'Read failed');
});

test('readable tool summaries retain the full target and authoritative arguments', () => {
  const args = { path: '/a/project/src/example.ts' };
  const display = toolPresentation('read', args, 'complete');
  assert.equal(display.label, 'Read'); assert.equal(display.hint, 'example.ts'); assert.equal(display.target, args.path);
  assert.equal(toolPresentation('read', { path: 'C:\\project\\hello.ts' }, 'running').hint, 'hello.ts');
  assert.equal(toolPresentation('edit', args, 'complete').label, 'Edited');
  assert.equal(toolPresentation('write', args, 'complete').label, 'Wrote');
  assert.equal(toolPresentation('grep', { pattern: 'TODO', path: 'src' }, 'running').label, 'Searching');
  assert.equal(toolKind('custom_search'), 'other', 'Do not guess custom-tool semantics from a substring.');
  assert.equal(toolKind('__proto__'), 'other'); assert.equal(toolKind('toString'), 'other');
  assert.equal(toolPresentation('custom_tool', null, 'complete').hint, 'custom_tool');
  assert.equal(toolArguments(args, { toolName: 'read', args: {}, running: false }), args);
  const actual = { path: 'authoritative.ts' };
  assert.equal(toolArguments(args, { toolName: 'read', args: actual, running: true }), actual);
});

test('exploration groups retain order and interleaved reasoning; text and commands form boundaries', () => {
  const thought: Block = { type: 'thinking', thinking: 'retained' };
  const blocks: Block[] = [thought, call('a'), thought, call('b', 'grep'), { type: 'text', text: 'A real boundary.' }, call('c'), call('d', 'bash'), call('e')];
  const parts = activityParts(blocks);
  assert.deepEqual(parts.map(part => [part.type, part.index]), [['block', 0], ['exploration', 1], ['block', 4], ['exploration', 5], ['block', 6], ['exploration', 7]]);
  assert.equal(parts[1].type, 'exploration');
  if (parts[1].type === 'exploration') assert.deepEqual(parts[1].blocks, blocks.slice(1, 4));
  const initial = activityParts([call('a')]);
  const appended = activityParts([call('a'), call('b')]);
  assert.equal(initial[0].index, appended[0].index, 'An appended parallel call keeps the group identity.');
  assert.equal(activityParts([call('a')]).length, 1, 'Grouping cannot reach into another assistant message or turn.');
  const sparse: Block[] = []; sparse[0] = call('a'); sparse[2] = call('b');
  assert.equal(activityParts(sparse).length, 2, 'Unknown streaming positions are not validated adjacency.');
});

test('exploration status reflects each call without hiding mixed outcomes', () => {
  const blocks = [call('a'), call('b'), call('c', 'grep'), call('d', 'ls'), call('e', 'ls')];
  const tools = Object.fromEntries(blocks.map(b => [b.id, { toolName: b.name, args: b.arguments, running: false, result }]));
  assert.deepEqual(explorationSummary(blocks, tools, false), { label: 'Explored', working: false, failed: 0, incomplete: false });
  tools.b.running = true;
  assert.equal(explorationSummary(blocks, tools, true).label, 'Exploring');
  assert.equal(explorationSummary(blocks, tools, false).label, 'Exploration not completed');
  tools.b.running = false;
  assert.equal(explorationSummary(blocks, { ...tools, c: { ...tools.c, isError: true } }, false).failed, 1);
});

test('command previews materialize only three bounded tail lines; full results remain unchanged', () => {
  const content = [{ type: 'text', text: 'hidden\nfirst\nsecond\nthird\n' }];
  assert.equal(toolPreview(content), 'first\nsecond\nthird');
  assert.equal(content[0].text, 'hidden\nfirst\nsecond\nthird\n');
  assert.equal(toolPreview([{ type: 'text', text: 'one\ntwo' }, { type: 'image', data: 'not rendered' }, { type: 'text', text: 'three\nfour\n' }]), 'two\nthree\nfour');
  assert.equal(toolPreview([{ type: 'text', text: 'x'.repeat(2_000_000) + '\nlast\nline\n' }], 3, 20), 'x'.repeat(20) + '…\nlast\nline');
  assert.equal(toolPreview([{ type: 'text', text: '\x1b[31mfailed\x1b[0m\r\n' }]), 'failed');
  assert.equal(toolPreview(undefined), ''); assert.equal(toolPreview([null]), '');
  assert.equal(toolPreview(content, 0), '');
});

test('durations do not invent measurements for legacy history or invalid values', () => {
  assert.equal(toolDuration(undefined), ''); assert.equal(toolDuration(NaN), ''); assert.equal(toolDuration(-1), '');
  assert.equal(toolDuration(0), '<1s'); assert.equal(toolDuration(999), '<1s');
  assert.equal(toolDuration(1000), '1s'); assert.equal(toolDuration(84_123), '1m 24s');
});

test('activity duration uses the native wall-clock span instead of the longest individual tool', () => {
  const first: ToolExecution = { toolName: 'read', args: {}, running: false, durationMs: 50, startedAtMs: 1_000, completedAtMs: 1_400 };
  const second: ToolExecution = { toolName: 'bash', args: {}, running: false, durationMs: 100, startedAtMs: 4_000, completedAtMs: 9_000 };
  assert.equal(executionDuration(first), 400);
  assert.equal(activityDuration([first, second]), 8_000);
  assert.equal(activityDuration([second], 11_000), 7_000);
  assert.equal(activityDuration([second], 3_900), 0);
  assert.equal(activityDuration([undefined], 11_000), undefined);
  assert.equal(activityDuration([{ toolName: 'read', args: {}, running: false, durationMs: 50 }]), 50);
  assert.equal(activityDuration([{ toolName: 'read', args: {}, running: false, durationMs: 50 }, { toolName: 'read', args: {}, running: false, durationMs: 100 }]), undefined);
});

test('shows the inner command for familiar shell launchers without changing quoted command arguments', () => {
  assert.equal(shellCommandLabel('  git status --short  '), 'git status --short');
  assert.equal(shellCommandLabel(String.raw`"C:\WINDOWS\system32\cmd.exe" /c ' git status --short --branch'`), 'git status --short --branch');
  assert.equal(shellCommandLabel(String.raw`"C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe" -Command 'git ls-tree -r --full-tree HEAD'`), 'git ls-tree -r --full-tree HEAD');
  assert.equal(shellCommandLabel(String.raw`"C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -Command 'Write-Output "hello world"'`), 'Write-Output "hello world"');
  assert.equal(shellCommandLabel(`/bin/zsh -lc 'git status --short'`), 'git status --short');
  assert.equal(shellCommandLabel(String.raw`cmd /s /c "C:\Program Files\git.exe" --help "quoted argument"`), String.raw`"C:\Program Files\git.exe" --help "quoted argument"`);
  assert.equal(shellCommandLabel('powershell.exe -File test.ps1'), 'powershell.exe -File test.ps1');
  assert.equal(shellCommandLabel(`python -c 'print("hi")'`), `python -c 'print("hi")'`);
});
