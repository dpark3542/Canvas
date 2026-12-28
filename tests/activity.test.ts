import { toolPresentation } from './tool-script-fixture.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ToolExecution } from '../shared.ts';
import { activityDuration, executionDuration, toolArguments, toolKind, shellCommandLabel, toolPreview, toolState } from '../src/activity.ts';
import { formatDuration } from '../src/duration.ts';
import { mixedQuotedSearch, decodedSearch, searchPattern } from './shell-quoting-fixture.ts';
import { simpleShellArgs } from '../src/tool-renderers.ts';

const result = { content: [{ type: 'text' as const, text: 'output' }], details: {} };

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
  assert.equal(toolPresentation('powershell', { command: 'Get-ChildItem' }, 'running').label, 'Listing');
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
  assert.equal(formatDuration(undefined), ''); assert.equal(formatDuration(NaN), ''); assert.equal(formatDuration(-1), '');
  assert.equal(formatDuration(0), '0s'); assert.equal(formatDuration(999), '0s');
  assert.equal(formatDuration(1000), '1s'); assert.equal(formatDuration(84_123), '1m 24s');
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

test('observed work boundaries count quiet gaps without adding tool runtimes', () => {
  const call = { startedAtMs: 15_000, completedAtMs: 16_000 };
  assert.equal(activityDuration([call], undefined, { startedAtMs: 0, endedAtMs: 50_000 }), 50_000);
  assert.equal(activityDuration([], 62_000, { startedAtMs: 50_000 }), 12_000);
  assert.equal(activityDuration([{ startedAtMs: 50_100, completedAtMs: 60_000 }], undefined, { startedAtMs: 50_000, endedAtMs: 62_000 }), 12_000);
  assert.equal(activityDuration([], undefined, { endedAtMs: 50_000 }), undefined);
  assert.equal(activityDuration([{ startedAtMs: 50_300, completedAtMs: 50_800 }], undefined, { startedAtMs: 50_200, endedAtMs: 50_000 }), 600);
});

test('Python commands use the Python icon and descriptive script name without changing input', () => {
  for (const state of ['pending', 'running', 'complete', 'error', 'incomplete'] as const) {
    const command = 'python demo.py';
    const display = toolPresentation('bash', { command }, state);
    assert.equal(display.icon, 'python');
    assert.equal(display.target, command);
    assert.equal(display.hint, 'Python script demo.py');
    assert.equal(toolPresentation('bash', { command: 'echo python' }, state).icon, 'terminal');
  }
});

test('Node.js and npm-family commands use distinct icons without relabeling the command', () => {
  for (const [name, command, icon] of [
    ['bash', 'node script.js', 'node'],
    ['bash', "/bin/zsh -lc 'nodejs script.js'", 'node'],
    ['powershell', String.raw`& "C:\Program Files\nodejs\node.exe" app.js`, 'node'],
    ['bash', 'npm run build', 'npm'],
    ['bash', 'npx eslint .', 'npm'],
    ['bash', String.raw`pwsh -NoProfile -Command '& "C:\Program Files\nodejs\npx.cmd" eslint .'`, 'npm'],
    ['bash', 'corepack npm run test', 'npm'],
    ['bash', 'echo node npm npx', 'terminal'],
    ['bash', 'node script.js && npm test', 'terminal'],
    ['bash', 'pnpm test', 'terminal'],
  ] as const) {
    for (const state of ['running', 'complete', 'error'] as const) {
      const display = toolPresentation(name, { command }, state);
      assert.equal(display.icon, icon, command);
      assert.equal(display.target, command);
    }
  }
});

test('Rust and C++ commands use their language marks across platforms and compiler versions', () => {
  for (const [command, icon] of [
    ['cargo test', 'rust'], ['rustc main.rs', 'rust'], ['rustfmt src/main.rs', 'rust'],
    ['/home/user/.cargo/bin/cargo check', 'rust'], ['rustup toolchain list', 'rust'],
    [String.raw`C:\Users\me\.cargo\bin\cargo.exe test`, 'rust'],
    ['g++ -std=c++20 main.cpp -o main', 'cpp'], ['clang++-19 -Wall main.cc', 'cpp'],
    ['c++ main.cpp', 'cpp'], ['x86_64-w64-mingw32-g++-14 main.cpp', 'cpp'],
    [String.raw`& "C:\Program Files\LLVM\bin\clang++.exe" main.cpp`, 'cpp'],
    ['cl /EHsc main.cpp', 'cpp'], ['clang -x c++ -', 'cpp'], ['gcc main.cpp', 'cpp'],
    ['clang main.c', 'terminal'], ['g++ -x c main.c', 'terminal'], ['cl main.c', 'terminal'],
    ['echo cargo rustc g++', 'terminal'], ['cmake --build build', 'terminal'], ['not-g++ main.cpp', 'terminal'],
  ] as const) {
    for (const state of ['running', 'complete', 'error'] as const) {
      const display = toolPresentation('bash', { command }, state);
      assert.equal(display.icon, icon, command);
      assert.equal(display.target, command);
    }
  }
  const compound = toolPresentation('bash', { command: 'cargo check; g++ main.cpp -o main; cat README.md' }, 'complete');
  assert.deepEqual(compound.steps?.map(step => step.presentation.icon), ['rust', 'cpp', 'file']);
  assert.equal(compound.icon, 'terminal');
});

test('sleep calls show the sleep emoji semantic and requested duration without hiding commands or guessing from compound expressions', () => {
  for (const [name, args, hint] of [
    ['sleep', { durationMs: 30_000 }, '30s'],
    ['clock.sleep', { duration_ms: 1500 }, '1.5s'],
    ['bash', { command: "/bin/zsh -lc 'sleep 20'" }, '20s'],
    ['bash', { command: 'sleep .5' }, '0s'],
    ['powershell', { command: 'Start-Sleep -Milliseconds 250' }, '0s'],
    ['powershell', { command: 'Start-Sleep -Seconds 3' }, '3s'],
  ] as const) {
    for (const state of ['running', 'complete', 'error', 'incomplete'] as const) {
      const presentation = toolPresentation(name, args, state);
      assert.equal(presentation.icon, 'sleep');
      assert.equal(presentation.hint, hint);
      if ('command' in args) {
        assert.equal(presentation.kind, 'command');
        assert.equal(presentation.target, args.command);
      }
    }
  }
  for (const command of ['sleep 1 && echo done', 'sleep "$duration"', 'echo sleep 1', 'sleep 1; rm -i file', 'sleep 1 > log']) {
    assert.equal(toolPresentation('bash', { command }, 'running').icon, 'terminal');
  }
});

test('sleep countdown uses native item start, clamps at zero, and preserves completed duration', () => {
  for (const [name, args] of [['sleep', { durationMs: 30000 }], ['bash', { command: 'sleep 30' }]] as const) {
    const at = (now: number, state: 'running' | 'complete' | 'pending' = 'running', startedAtMs: number | undefined = 1000) => toolPresentation(name, args, state, [], undefined, { now, startedAtMs });
    assert.equal(at(1000).label, 'Sleeping for');
    assert.equal(at(1000).hint, '30s');
    assert.equal(at(6200).hint, '24s');
    assert.equal(at(30000).hint, '1s');
    assert.equal(at(30001).hint, '0s');
    assert.equal(at(40000).hint, '0s');
    assert.equal(at(40000).working, true);
    assert.equal(at(40000, 'complete').hint, '30s');
    assert.equal(at(40000, 'pending').hint, '30s');
  }
  assert.equal(toolPresentation('sleep', { durationMs: 30000 }, 'running', [], undefined, { now: 40000 }).hint, '30s');
});

test('simple shell file reads look like the native read tool and retain their complete command', () => {
  for (const [command, hint] of [
    ['cat src/main.ts', 'main.ts'],
    ['cat "two words.txt"', 'two words.txt'],
    ["sed -n '5,80p' ./src/main.py", 'main.py'],
    ["sed -n '/### Access your submission source/,/### Run the website/p' README.md", 'README.md'],
    ["/bin/zsh -lc \"sed -n '/### Access your submission source/,/### Run the website/p' README.md\"", 'README.md'],
    ["sed -nE '/start/,/end/p' 'two words.md'", 'two words.md'],
    [String.raw`sed -n '/a\/b/,/end/p' README.md`, 'README.md'],
    ["sed --quiet -e '/first/p' -e '5,$p' README.md", 'README.md'],
    ["nl -ba README.md | sed -n '/start/,/end/p'", 'README.md'],
    ["nl -ba README.md | sed -n '/start/,/end/p' -", 'README.md'],
    ["nl -ba src/main.py | sed -n '1,80p'", 'main.py'],
    ["cat src/main.py | head -n 15", 'main.py'],
    ["Get-Content -LiteralPath 'C:/project/demo.ps1' -TotalCount 10", 'demo.ps1'],
    ['cat a.txt b.txt', '2 files'],
    ["/bin/zsh -lc 'nl -ba main.cpp'", 'main.cpp'],
  ]) {
    for (const [state, label] of [['running', 'Reading'], ['complete', 'Read'], ['error', 'Read failed'], ['incomplete', 'Read not completed']] as const) {
      const result = toolPresentation('bash', { command }, state);
      assert.equal(result.kind, 'read', command);
      assert.equal(result.icon, 'file');
      assert.equal(result.hint, hint);
      assert.equal(result.label, label);
      assert.equal('sourceCommand' in result && result.sourceCommand, command);
    }
  }
  for (const command of [
    "sed -i 's/a/b/' file", "sed 's/a/b/' file", "sed -n '1w out.txt' file",
    'sed -n "/$START/,/END/p" file', 'sed -n "/`cmd`/p" file',
    "sed -n '/start/,/end/w other' file", "sed -n '/start/p; e touch other' file",
    'nl -ba file | sed -n "/$START/,/END/p"', "sed -n -e '/x/p' -e 'w out' file",
    'cat file > other', 'cat file | tee other', 'cat file && echo done',
    'cat file || cat other', 'cat file &&', 'cat file; ; cat other',
    'cat file\n# comment\ncat other', 'cat file; cat "$FILE"',
    String.raw`cat file\; cat other`, "cat 'a;cat b'",
    'cat "$FILE"', 'cat *.txt', 'cat', 'nl -ba', 'tail -f file',
    "nl -ba file | sed -n '1p' other", "cat file; rm other",
  ]) assert.notEqual(toolPresentation('bash', { command }, 'complete').kind, 'read', command);
});

test('compound calls are split before classification and retain their shared native command', () => {
  for (const [command, hints] of [
    ["/bin/zsh -lc 'cat a.txt && cat b.txt'", ['a.txt', 'b.txt']],
    ['cat a.txt;\n\ncat b.txt', ['a.txt', 'b.txt']],
    ['cat a.txt; cat a.txt', ['a.txt', 'a.txt']],
    ["nl -ba a.ts | head -n 10\ncat 'two words.py'", ['a.ts', 'two words.py']],
    [`powershell -NoProfile -Command "Get-Content -LiteralPath 'C:/one file.txt'; cat 'C:/two file.txt'"`, ['one file.txt', 'two file.txt']],
  ] as const) {
    const result = toolPresentation('bash', { command }, 'complete');
    assert.equal(result.kind, 'command');
    assert.equal(result.target, command);
    assert.equal(result.hint, '2 commands');
    assert.equal(result.rule, undefined);
    assert.deepEqual(result.steps?.map(step => step.presentation.hint), hints);
    assert.deepEqual(result.steps?.map(step => step.presentation.icon), ['file', 'file']);
  }
});

test('explicit in-place and write commands share edit presentation without losing the real command', () => {
  for (const [command, hint] of [
    ["sed -i 's/a/b/g' src/main.ts", 'main.ts'],
    ["sed -i '' -e 's/a/b/g' src/main.ts", 'main.ts'],
    ["sed -i.bak '5,8d' main.py", 'main.py'],
    ["perl -pi -e 's/a/b/g' src/main.ts", 'main.ts'],
    ["echo 'abc' >> settings.txt", 'settings.txt'],
    ["printf '%s' 'abc' > 'two words.txt'", 'two words.txt'],
    ["cat source.txt > out.txt", 'out.txt'],
    ["cat > config.json <<'EOF'\n{}\nEOF", 'config.json'],
    ["cat <<'EOF' > config.json\n{}\nEOF", 'config.json'],
    ["echo 'abc' | tee -a out.txt", 'out.txt'],
    ["Set-Content -LiteralPath 'C:/project/settings.txt' -Value 'hello'", 'settings.txt'],
    ["Add-Content -Path settings.txt -Value hello", 'settings.txt'],
    ["sed -i 's/a/b/g' first.txt second.txt", '2 files'],
  ]) {
    for (const [state,label] of [['running','Editing'],['complete','Edited'],['error','Edit failed'],['incomplete','Edit not completed']] as const) {
      const result = toolPresentation('bash', { command }, state);
      assert.equal(result.kind, 'edit', command);
      assert.equal(result.icon, 'edit');
      assert.equal(result.hint, hint);
      assert.equal(result.label, label);
      assert.equal('sourceCommand' in result && result.sourceCommand, command);
    }
  }
  for (const command of [
    "sed 's/a/b/' file", "sed -n '1,20p' file", "sed -i 's/a/b/e' file",
    'echo text > /dev/null', 'echo text 2> log.txt', 'echo text > "$OUT"',
    'echo text > file && rm other', 'cat file | wc -l', 'python edit.py',
    "cat > out <<'EOF'\ntext\nEOF\nother command",
    'perl -e "print 1"', 'Set-Content $file text',
  ]) assert.notEqual(toolPresentation('bash', { command }, 'complete').kind, 'edit', command);
});

test('search, list, and Git inspection use semantic labels, not raw shell labels', () => {
  for (const [command, icon, label, hint] of [
    ['rg -n -g "*.ts" needle src', 'search', 'Searched for', 'needle'],
    ["grep -rin -e 'hello world' src", 'search', 'Searched for', 'hello world'],
    ['ls -la src', 'folder', 'Listed', 'src'],
    ["Get-ChildItem -LiteralPath 'some dir'", 'folder', 'Listed', 'some dir'],
    ['git -C repo status --short', 'git', 'Checked Git status', ''],
    ['/bin/zsh -lc "git --no-pager diff --staged"', 'git', 'Viewed diff', ''],
  ]) {
    const result = toolPresentation('bash', { command }, 'complete');
    assert.equal(result.icon, icon, command);
    assert.equal(result.label, label);
    assert.equal(result.hint, hint);
    assert.equal('sourceCommand' in result && result.sourceCommand, command);
  }
  assert.equal(toolPresentation('bash', { command: 'git diff --cached' }, 'complete').rule?.output, 'git-diff');
  assert.equal(toolPresentation('bash', { command: 'git status --porcelain' }, 'complete').rule?.output, 'git-status');
  for (const command of ['git status && git add .', 'git diff > log', 'ls | wc -l', 'rg --help']) {
    assert.equal(toolPresentation('bash', { command }, 'complete').icon, 'terminal', command);
  }
});

test('Git identity comes from the literal executable, not the subcommand', () => {
  for (const command of [
    'git show', 'git show HEAD:src/main.ts', 'git log --oneline', 'git blame main.ts',
    'git rev-parse HEAD', 'git reset --hard', 'git future-subcommand --new-flag',
    'git -c color.ui=always show --format="%h %s" HEAD', "git show --pretty=format:'%h %s' HEAD",
    '/usr/bin/git --no-pager show HEAD', String.raw`& "C:\Program Files\Git\bin\git.exe" show HEAD`,
    "/bin/zsh -lc 'git show HEAD | head -n 20'",
  ]) {
    for (const state of ['running', 'complete', 'error'] as const) {
      const row = toolPresentation('bash', { command }, state);
      assert.equal(row.icon, 'git', command);
      assert.equal(row.kind, 'command', command);
      assert.equal(row.target, command);
      // Known Git subcommands now receive semantic headings. An unknown
      // future subcommand still keeps its complete literal headline.
      if (command.includes('future-subcommand')) assert.equal(row.hint, shellCommandLabel(command));
      else assert.notEqual(row.label, state === 'running' ? 'Running' : state === 'complete' ? 'Ran' : 'Command failed', command);
    }
  }
  const split = toolPresentation('bash', { command: 'git show HEAD; git ls-files; npm test' }, 'complete');
  assert.deepEqual(split.steps?.map(step => step.presentation.icon), ['git', 'git', 'npm']);
  for (const command of ['echo git show', 'python script.py git show', 'notgit show', 'git show > result', 'git show | wc -l']) {
    assert.notEqual(toolPresentation('bash', { command }, 'complete').icon, 'git', command);
  }
});

test('decode mixed quoted shell launcher words before all semantic recognition', () => {
  assert.equal(shellCommandLabel(mixedQuotedSearch), decodedSearch);
  const args = simpleShellArgs(mixedQuotedSearch)!;
  assert.deepEqual(args.slice(0, 6), ['rg', '-n', '-i', '--hidden', '-g', '!.git/**']);
  assert.deepEqual(args.slice(-2), [searchPattern, '.']);
  for (const [state, label] of [['running', 'Searching for'], ['complete', 'Searched for']] as const) {
    const view = toolPresentation('bash', {command: mixedQuotedSearch}, state);
    assert.equal(view.icon, 'search');
    assert.equal(view.label, label);
    assert.equal(view.hint, searchPattern);
    assert.equal('sourceCommand' in view && view.sourceCommand, mixedQuotedSearch);
    assert.equal(view.rule?.output, 'search-results');
  }
  // General shell word serialization, not a special case for rg or particular options.
  for (const inner of ['git show --format="%h %s" HEAD', `rg -g '!*.json' "one two" .`, "python -c 'print(42)'", 'cat "some file.txt"']) {
    const a = "'" + inner.replaceAll("'", "'\"'\"'") + "'";
    const b = '"' + inner.replace(/[\\"$`]/g, char => '\\' + char) + '"';
    // Encode each character using alternating valid adjacent literal fragments.
    const joined = [...inner].map((char, i) => i % 2 === 0 && char !== "'" ? "'" + char + "'" : '"' + char.replace(/[\\"$`]/g, c => '\\' + c) + '"').join('');
    for (const serialized of [a, b, joined]) assert.equal(shellCommandLabel('/bin/bash -lc ' + serialized), inner);
  }
  assert.equal(shellCommandLabel("/bin/zsh -lc 'rg one .' extra"), "'rg one .' extra");
  assert.equal(shellCommandLabel('/bin/zsh -lc "rg one ." && echo done'), '"rg one ." && echo done');
});

test('partial native shell arguments preserve each known executable identity without guessing the command contents', () => {
  for (const [prefix, icon, headline] of [
    ["python3 -c 'from itertools import product,combinations,permutations\nfor k in range(1,10):", 'python', 'Ran Python'],
    ["node -e 'console.log(", 'node', 'Ran Node.js'],
    ["git show 'HEAD:", 'git', 'Ran Git'],
    ["npm run 'long", 'npm', 'Ran npm'],
    ["cargo test 'some", 'rust', 'Ran Rust'],
    ["clang++ 'main", 'cpp', 'Ran C++'],
    ["javac 'Main", 'java', 'Ran Java'],
    ["sqlite3 stats.db 'SELECT", 'sqlite', 'Ran SQLite'],
    ["rg -n 'partial", 'search', 'Searched'],
  ]) {
    for (const command of [prefix, '/bin/zsh -lc "' + prefix, 'pwsh -Command "' + prefix]) {
      const p = toolPresentation('bash', { command }, 'complete');
      assert.equal(p.icon, icon, command);
      assert.equal([p.label,p.hint].filter(Boolean).join(' '), headline, command);
      assert.equal(p.target, command);
    }
  }
  for (const command of ["echo 'python3 -c", `/bin/zsh -lc "echo 'sqlite3`, "rg foo | wc -l"]) {
    assert.equal(toolPresentation('bash',{command},'complete').icon, 'terminal');
  }
});
test('native SQLite client receives its mark and a safe database headline across shell wrappers', () => {
  for (const [command, hint] of [
    ['sqlite3 data.sqlite "SELECT * FROM records;"', 'SQLite on data.sqlite'],
    ['sqlite3 -readonly -header "my db.sqlite3" "SELECT 1;"', 'SQLite on my db.sqlite3'],
    ['sqlite3 :memory: "SELECT 1;"', 'SQLite on :memory:'],
    [`/bin/zsh -lc 'sqlite3 stats.db "SELECT 1;"'`, 'SQLite on stats.db'],
    ["sqlite3 -readonly data.db <<'SQL'\nSELECT 1;\nSQL", 'SQLite'],
    ['sqlite3 --version', 'SQLite'],
    ['sqlite3.exe -json data.db "SELECT 1;"', 'SQLite on data.db'],
    ['sqlite3 data.db "SELECT 1;" | head', 'SQLite on data.db'],
  ]) {
    const p = toolPresentation('bash',{command},'complete');
    assert.equal(p.icon,'sqlite',command);
    assert.equal(p.label,'Ran');
    assert.equal(p.hint,hint);
    assert.equal(p.target,command);
  }
  for (const command of ['python -c "import sqlite3"', 'echo sqlite3', 'cat sqlite3.txt']) {
    assert.notEqual(toolPresentation('bash',{command},'complete').icon,'sqlite',command);
  }
});
