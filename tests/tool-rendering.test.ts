import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateToolRenderingRules } from '../tool-rendering.ts';
import { toolPresentation } from '../src/activity.ts';
import { numberedLines, searchGroups, shellDisplaySteps, simpleShellArgs, splitMatchedTokens } from '../src/tool-renderers.ts';

test('validates old metadata and only accepts exact matches, safe icons and template fields', () => {
  assert.deepEqual(validateToolRenderingRules(undefined), []);
  assert.equal(validateToolRenderingRules([{ id: 'x', match: 'shell', target: 'rg', icon: '💤', headline: '{phase} {command}' }])[0].icon, '💤');
  for (const row of [{ target: 'rg.*$' }, { icon: '<img>' }, { icon: '🙂💤' }, { headline: '{javascript}' }, { match: 'mcp' }]) {
    assert.throws(() => validateToolRenderingRules([{ id: 'x', match: 'shell', target: 'rg', ...row }]));
  }
  assert.throws(() => validateToolRenderingRules([{ id: 'x', match: 'shell', target: 'rg' }, { id: 'y', match: 'shell', target: 'RG.exe' }]), /Duplicate tool match/);
});

test('applies custom rule to tool presentation and leaves unmatched tools unchanged', () => {
  const rules = validateToolRenderingRules([
    { id: 'jq', match: 'shell', target: 'jq', headline: '{phase}: {command}', icon: 'code', output: 'text' },
    { id: 'mcp', match: 'mcp', target: 'repos/lookup', headline: 'Look up', icon: '🔎' },
    { id: 'native', match: 'native', target: 'sleep', headline: '{phase} {target}' },
  ]);
  const command = '/bin/zsh -lc "jq . report.json"';
  const p = toolPresentation('bash', { command }, 'complete', rules);
  assert.equal(p.target, command);
  assert.equal(p.hint, 'Ran: jq . report.json');
  assert.equal(p.customIcon, 'code');
  assert.equal(p.rule?.output, 'text');
  assert.equal(toolPresentation('repos.lookup', {}, 'complete', rules, 'repos').hint, 'Look up');
  assert.equal(toolPresentation('repos.lookup', {}, 'complete', rules, 'other').rule, undefined);
  assert.equal(toolPresentation('sleep', { durationMs: 2000 }, 'running', rules).hint, 'Sleeping for 2s');
  assert.equal(toolPresentation('bash', { command: 'nl main.py' }, 'complete', rules).rule?.output, 'numbered-lines');
  assert.equal(toolPresentation('bash', { command: 'rg foo .' }, 'complete', rules).rule?.output, 'search-results');
  assert.equal(toolPresentation('bash', { command: 'sleep 2' }, 'complete', rules).icon, 'sleep');
  assert.equal(toolPresentation('bash', { command: 'python main.py' }, 'complete', rules).icon, 'python');
  assert.equal(toolPresentation('bash', { command: 'echo rg' }, 'complete', rules).rule, undefined);
  assert.equal(simpleShellArgs('jq .; printf hello'), undefined);
  assert.deepEqual(simpleShellArgs('"C:\\Tools\\rg.exe" -n "one two" .'), ['C:\\Tools\\rg.exe', '-n', 'one two', '.']);
});

test('parses native line numbers without confusing the plain source or command status', () => {
  assert.deepEqual(numberedLines('     5\tdef foo():\r\n     6\t    pass\r\n', 'nl -ba "my file.py"'), { numbers: ['5', '6'], source: 'def foo():\n    pass', language: 'python' });
  assert.equal(numberedLines('Permission denied', 'nl main.py'), undefined);
});

test('preserves Windows paths, line numbers, colon-prefixed content, and literal hit ranges', () => {
  assert.deepEqual(searchGroups('C:\\code\\a.ts:14:3: Find FIND again\nC:\\code\\a.ts:16:find me\nsrc/b.ts:2:find\n', 'rg -in find .'), [
    { path: 'C:\\code\\a.ts', lines: [{ number: '14', text: '3: Find FIND again', matches: [[3, 7], [8, 12]] }, { number: '16', text: 'find me', matches: [[0, 4]] }] },
    { path: 'src/b.ts', lines: [{ number: '2', text: 'find', matches: [[0, 4]] }] },
  ]);
  assert.equal(searchGroups('rg: failed to open file', 'rg -n foo .'), undefined);
  assert.deepEqual(searchGroups('Read the Setup guide.\n', 'rg Setup README.md'), [{ path: 'README.md', lines: [{ number: undefined, text: 'Read the Setup guide.', matches: [[9, 14]] }] }]);
});

test('maps ripgrep JSON byte offsets to display positions without running user regex', () => {
  const native = (start: number) => JSON.stringify({ type: 'match', data: { path: { text: 'a.ts' }, lines: { text: 'α foo\n' }, line_number: 5, submatches: [{ start, end: 6 }] } });
  assert.deepEqual(searchGroups(native(3), 'rg --json foo .'), [{ path: 'a.ts', lines: [{ number: '5', text: 'α foo', matches: [[2, 5]] }] }]);
  assert.equal(searchGroups(native(1), 'rg --json foo .'), undefined);
});

test('interleaves source colors and exact match ranges without splitting a hit', () => {
  const text = 'const needle = "needle";';
  const tokens = [
    { text: 'const', color: 'keyword' }, { text: ' needle = ' }, { text: '"needle"', color: 'string' }, { text: ';' },
  ];
  const groups = splitMatchedTokens(text, tokens, [[3, 9], [16, 22]]);
  const join = (parts: readonly { text: string }[]) => parts.map(part => part.text).join('');
  assert.equal(groups.map(group => join(group.pieces)).join(''), text);
  const hits = groups.filter(group => group.matched);
  assert.deepEqual(hits.map(group => join(group.pieces)), ['st nee', 'needle']);
  assert.deepEqual(hits[0].pieces.map(part => part.color), ['keyword', undefined]);
  assert.equal(hits[1].pieces[0].color, 'string');
  assert.deepEqual(splitMatchedTokens('α🙂', undefined, [[1, 3]]).map(g => join(g.pieces)), ['α', '🙂']);
});

test('display-only command groups keep pipelines and quotes together', () => {
  const commands = ['rg -n "a|b; c" src | head -n 2', 'tail -n 2 "my file.md"', "sed -n '1,3p' package.json"];
  for (const separator of [' &&\n', '\n', '\r\n', '; ']) {
    const steps = shellDisplaySteps(commands.join(separator));
    assert.deepEqual(steps?.map(step => step.command), commands);
    assert.equal(steps?.[0].headlineCommand, 'rg -n "a|b; c" src');
  }
  assert.deepEqual(shellDisplaySteps('cat a; cat b')?.map(step => step.command), ['cat a', 'cat b']);
  assert.deepEqual(shellDisplaySteps('Get-Content "C:\\Users\\One.txt"; Get-Content "C:\\Users\\Two.txt"')?.map(step => step.headlineCommand),
    ['Get-Content "C:\\Users\\One.txt"', 'Get-Content "C:\\Users\\Two.txt"']);
  for (const input of [
    'cat a', 'rg foo | head -n 2', 'echo "a; b"', 'cat a || cat b; cat c', 'cat a | unknown; cat b',
    'cat a &&', 'cat a; cat <<EOF\ncat b; cat c\nEOF', 'cat a # no; cat b',
    'echo "$(cat a; cat b)"; cat c', 'if cat a; then cat b; fi', 'cat a \\\ncat b; cat c',
  ]) assert.equal(shellDisplaySteps(input), undefined, input);
});
