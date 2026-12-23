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

test('split commands receive independent customizations, not the first matching rule for the whole call', () => {
  const rules = validateToolRenderingRules([
    { id: 'cat-custom', match: 'shell', target: 'cat', icon: 'file', headline: 'Open {target}' },
    { id: 'rg-custom', match: 'shell', target: 'rg', icon: 'search', headline: 'Find {target}' },
  ]);
  const command = "cat first.txt; python -c 'x = 2;\nprint(x)'; rg needle src | head -n 3; cat second.txt";
  const result = toolPresentation('bash', { command }, 'complete', rules);
  assert.equal(result.rule, undefined);
  assert.equal(result.customIcon, undefined);
  assert.equal(result.target, command);
  assert.deepEqual(result.steps?.map(step => step.presentation.rule?.id), ['cat-custom', undefined, 'rg-custom', 'cat-custom']);
  assert.deepEqual(result.steps?.map(step => step.presentation.icon), ['file', 'python', 'search', 'file']);
  assert.deepEqual(result.steps?.map(step => step.presentation.hint), ['Open first.txt', "python -c 'x = 2;\nprint(x)'", 'Find needle', 'Open second.txt']);
  assert.equal(result.steps?.[2].command, 'rg needle src | head -n 3');
  assert.equal(result.steps?.[2].headlineCommand, 'rg needle src');
});

test('rg pipelines with a literal line limit retain the search and its output renderer', () => {
  for (const suffix of ['head', 'head -20', 'head -n 20', 'head -n20', 'head --lines=20', 'head --lines 20', '/usr/bin/head -n 20', 'tail -n 20']) {
    const command = `rg -n "left|right" src | ${suffix}`;
    const view = toolPresentation('bash', { command }, 'complete');
    assert.equal(view.icon, 'search', command);
    assert.equal(view.label, 'Searched for');
    assert.equal(view.hint, 'left|right');
    assert.equal(view.rule?.output, 'search-results');
    assert.equal('sourceCommand' in view && view.sourceCommand, command);
    assert.deepEqual(shellDisplaySteps(command + '\ncat README.md')?.[0], { command, headlineCommand: 'rg -n "left|right" src' });
  }
  const raw = 'src/main.ts:11:8:const needle = 42;\n';
  assert.deepEqual(searchGroups(raw, 'rg -n --column needle src | head'), searchGroups(raw, 'rg -n --column needle src'));
  assert.deepEqual(searchGroups(raw, 'rg -n --column needle src | head')?.[0].lines[0].matches, [[6, 12]]);
  const files = toolPresentation('bash', { command: 'rg --files src | head' }, 'complete');
  assert.equal(files.icon, 'folder');
  assert.equal(files.hint, 'src');
  for (const command of ['rg foo | head other.txt', 'rg foo | head > report', 'rg foo | head | wc -l', 'rg foo || head', 'rg foo | head -n "$LIMIT"']) {
    const view = toolPresentation('bash', { command }, 'complete');
    assert.equal(view.icon, 'terminal', command);
    assert.equal(view.rule, undefined);
  }
});

test('literal output limits preserve the producer presentation, including custom rules', () => {
  const rules = validateToolRenderingRules([{ id: 'make', match: 'shell', target: 'make', output: 'text', icon: 'code' }]);
  for (const [producer, filter, icon, format] of [
    ['git status --short', 'head -10', 'git', 'git-status'],
    ['git diff --stat', 'tail -n 5', 'git', 'git-diff'],
    ['ls src', 'head | tail -n 2', 'folder', undefined],
    ['nl -ba src/app.ts', "sed -n '2,4p'", 'file', 'numbered-lines'],
    ['jq . data.json', 'head -c 200', 'terminal', 'json'],
    ['python3 script.py', 'tail -n 5', 'python', undefined],
    ['cargo test', 'tail -n 5', 'rust', undefined],
    ['g++ main.cpp -o main', 'head -n 20', 'cpp', undefined],
    [String.raw`& "C:\Program Files\LLVM\bin\clang++.exe" main.cpp`, 'Select-Object -First 8', 'cpp', undefined],
    ["python -c 'x = 2;\nprint(x)'", 'head', 'python', undefined],
    ['node script.js', 'head', 'node', undefined],
    ['npm test', 'head -n 5', 'npm', undefined],
    ['Get-Content file.txt', 'Select-Object -First 8', 'file', undefined],
    ['make test', 'tail --lines=10', 'terminal', 'text'],
  ] as const) {
    const command = producer + ' | ' + filter;
    const view = toolPresentation('bash', { command }, 'complete', rules);
    const plain = toolPresentation('bash', { command: producer }, 'complete', rules);
    assert.equal(view.icon, icon, command);
    assert.equal(view.customIcon, plain.customIcon, command);
    assert.equal(view.label, plain.label, command);
    assert.equal(view.rule?.output, format, command);
    assert.equal('sourceCommand' in view ? view.sourceCommand : view.target, command);
    assert.equal(shellDisplaySteps(command + '; echo done')?.[0].command, command);
  }
  for (const command of [
    'git status | tail -f', 'ls | head other.txt', 'git status | head > out',
    'ls | sed -n "1,5p" another-file', 'ls | sed -i "1,5d"',
    'ls | sort -o output', 'ls | uniq input.txt', 'ls | cat other.txt', 'ls # comment | head', 'ls | Select-Object -First 4 -Property Name',
  ]) {
    const view = toolPresentation('bash', { command }, 'complete');
    assert.equal(view.icon, 'terminal', command);
    assert.equal(view.rule, undefined, command);
  }
  assert.equal(toolPresentation('bash', { command: 'ls | sort | head' }, 'complete').icon, 'folder');
  assert.equal(toolPresentation('bash', { command: 'rg needle src | uniq' }, 'complete').icon, 'search');
  assert.equal(toolPresentation('bash', { command: 'git diff | sort' }, 'complete').rule?.output, 'text');
  assert.equal(toolPresentation('bash', { command: 'cat a.txt | cat | head' }, 'complete').icon, 'file');
  for (const [command, icon] of [
    ['cargo test 2>&1 | tail -n 10', 'rust'],
    ['g++ main.cpp |& head', 'cpp'],
    ['rg needle src 2>&1 | head', 'search'],
    ['python -c "print(1)" |& head', 'python'],
  ] as const) {
    const display = toolPresentation('bash', { command }, 'complete');
    assert.equal(display.icon, icon, command);
    assert.equal(toolPresentation('bash', { command: command + '; echo done' }, 'complete').steps?.[0].presentation.icon, icon);
    assert.equal(display.target === command || 'sourceCommand' in display && display.sourceCommand === command, true);
  }
  assert.equal(toolPresentation('bash', { command: 'rg needle src 2>&1 | head' }, 'complete').rule?.output, 'text');
  const custom = validateToolRenderingRules([{ id: 'make-headline', match: 'shell', target: 'make', headline: '{phase}: {command}' }]);
  assert.equal(toolPresentation('bash', { command: 'make test | head' }, 'complete', custom).hint, 'Ran: make test');
});
