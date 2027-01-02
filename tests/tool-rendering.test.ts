import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateToolScriptRegistrations } from '../tool-scripts.ts';
import { toolPresentation, scripts } from './tool-script-fixture.ts';
import { inlineNode, numberedLines, searchGroups, shellDisplayProducer, shellDisplaySteps, simpleShellArgs, splitMatchedTokens } from '../src/tool-renderers.ts';

test('rejects legacy declarative rules and duplicate identities', () => {
  assert.throws(()=>validateToolScriptRegistrations([{id:'old',match:'shell',target:'rg',headline:'old'}]));
  assert.throws(()=>validateToolScriptRegistrations([{id:'x',match:'shell',target:'rg',script:'rg.star'}, {id:'y',match:'shell',target:'RG.exe',script:'rg.star'}]));
});

test('file management commands use folder icons and preserve raw commands', () => {
  for (const [command, label, hint] of [
    ['mv old.txt new.txt', 'Moved', 'old.txt → new.txt'],
    ['cp -r src backup', 'Copied', 'src → backup'],
    ['mkdir -p src/components', 'Created directory', 'src/components'],
    ['touch notes.md', 'Touched', 'notes.md'],
    ['rm -r old', 'Removed', 'old'],
    ['rm -rf old', 'Removed', 'old'],
    ['rmdir empty', 'Removed directory', 'empty'],
    ['ln -s target link', 'Created symbolic link', 'target → link'],
    ['mv -- -old new', 'Moved', '-old → new'],
  ]) {
    const view = toolPresentation('commandExecution', {command}, 'complete');
    assert.deepEqual([view.icon, view.label, view.hint, view.target], ['folder', label, hint, command]);
  }
  assert.equal(toolPresentation('bash', {command:'mv a b'}, 'running').label, 'Moving');
  assert.equal(toolPresentation('bash', {command:'rm a'}, 'error').label, 'Removal failed:');
  for (const command of ['mv --help', 'touch -t 202001010000 a', 'cp --target-directory dir a']) {
    assert.equal(toolPresentation('bash', {command}, 'complete').hint, command);
  }
});

test('PowerShell file-management cmdlets and aliases use folder presentations', () => {
  for (const [tool, command, label, hint] of [
    ['commandExecution', 'Move-Item -Path "old name.txt" -Destination new.txt', 'Moved', 'old name.txt → new.txt'],
    ['powershell', 'mv old.txt new.txt', 'Moved', 'old.txt → new.txt'],
    ['commandExecution', 'pwsh -Command "mv -Force old.txt new.txt"', 'Moved', 'old.txt → new.txt'],
    ['powershell', 'Copy-Item -Recurse src backup', 'Copied', 'src → backup'],
    ['powershell', 'cpi -LiteralPath src -Destination backup -Force', 'Copied', 'src → backup'],
    ['powershell', 'Remove-Item -Recurse -Force old', 'Removed', 'old'],
    ['powershell', 'del file.txt', 'Removed', 'file.txt'],
    ['powershell', 'Rename-Item -Path old.txt -NewName new.txt', 'Renamed', 'old.txt → new.txt'],
    ['powershell', 'ni -ItemType File -Path notes.md', 'Created file', 'notes.md'],
    ['powershell', 'New-Item src -ItemType Directory', 'Created directory', 'src'],
    ['powershell', 'mkdir src', 'Created directory', 'src'],
    ['powershell', 'md C:\\code\\src -Force', 'Created directory', 'C:\\code\\src'],
  ]) {
    const v = toolPresentation(tool, {command}, 'complete');
    assert.deepEqual([v.icon, v.label, v.hint, v.target], ['folder', label, hint, command], command);
  }
  assert.equal(toolPresentation('powershell', {command:'Remove-Item old'}, 'running').label, 'Removing');
  assert.equal(toolPresentation('powershell', {command:'Rename-Item a b'}, 'error').label, 'Rename failed:');
  for (const command of ['Remove-Item -WhatIf old', 'New-Item -ItemType SymbolicLink link', 'Move-Item $source dest', 'Copy-Item a,b dest', 'New-Item -Path src -Name app -ItemType File', 'Move-Item -Path a -NewName b']) {
    assert.equal(toolPresentation('powershell', {command}, 'complete').hint, command);
  }
});

test('count and package utilities use Starlark semantic labels and keep original payloads', () => {
  for (const [command, icon, label, hint] of [
    ['wc -l src/app.ts', 'file', 'Counted lines in', 'src/app.ts'],
    ['wc -lw a b', 'file', 'Counted lines, words in', 'a, b'],
    ['wc --bytes', 'file', 'Counted', 'bytes'],
    ['rpm -qa', 'search', 'Listed', 'installed packages'],
    ['rpm -ivh example.rpm', 'tool', 'Installed', 'example.rpm'],
    ['rpm -q openssl', 'search', 'Queried', 'openssl'],
    ['apt search curl', 'search', 'Searched for', 'curl'],
    ['apt-get -y install curl', 'tool', 'Installed', 'curl'],
    ['sudo apt-get install -y curl', 'tool', 'Installed', 'curl'],
    ['apt-cache policy curl', 'search', 'Checked', 'curl'],
    ['dnf info gcc', 'search', 'Inspected', 'gcc'],
    ['yum remove foo', 'tool', 'Removed', 'foo'],
    ['yum update', 'tool', 'Updated', 'packages'],
    ['brew install --cask firefox', 'tool', 'Installed', 'firefox'],
    ['brew update', 'tool', 'Updated', 'package metadata'],
  ]) {
    const v = toolPresentation('commandExecution', { command }, 'complete');
    assert.deepEqual([v.icon,v.label,v.hint,v.target],[icon,label,hint,command],command);
  }
  assert.equal(toolPresentation('bash',{command:'apt install curl'},'running').label,'Installing');
  assert.equal(toolPresentation('bash',{command:'apt install curl'},'error').label,'Install failed:');
  for (const command of ['apt --help','apt install --simulate curl','dnf --installroot /other install curl','wc --files0-from=paths','rpm -q --unknown']) {
    const v = toolPresentation('bash',{command},'complete');
    assert.equal(v.hint,command);
  }
  const override = scripts([{id:'custom-wc',match:'shell',target:'wc',source:'def render(ctx):\n  return {"headline":"Custom count"}'}]);
  assert.equal(toolPresentation('bash',{command:'wc -l a'},'complete',override).hint,'Custom count');
});

test('Git subcommands and path resolution have distinct semantic headlines with raw payloads', () => {
  for (const [command, icon,label,hint] of [
    ['git show HEAD','git','Viewed Git object','HEAD'],
    ['git -C repo log --oneline','git','Viewed Git history','--oneline'],
    ['git --no-pager blame file.ts','git','Viewed Git blame','file.ts'],
    ['git rev-parse --show-toplevel','git','Resolved Git reference','--show-toplevel'],
    ['git ls-files src','git','Listed Git files','src'],
    ['git branch -a','git','Listed Git branches','-a'],
    ['git add file.ts','git','Staged','file.ts'],
    ['git commit -m "my change"','git','Committed','-m my change'],
    ['git fetch origin','git','Fetched Git changes','origin'],
    ['git push origin main','git','Pushed Git changes','origin main'],
    ['git reset --hard HEAD','git','Reset Git state','--hard HEAD'],
    ['git worktree add ../other','git','Ran Git worktree','add ../other'],
    ['readlink -f /tmp/link','search','Resolved','/tmp/link'],
    ['realpath --canonicalize-existing a b','search','Resolved','a, b'],
  ]) {
    const v=toolPresentation('bash',{command},'complete');
    assert.deepEqual([v.icon,v.label,v.hint,v.target],[icon,label,hint,command],command);
  }
  assert.equal(toolPresentation('bash',{command:'git push origin main'},'error').label,'Git push failed:');
  assert.equal(toolPresentation('bash',{command:'git push --dry-run origin main'},'complete').label,'Ran Git push');
  assert.equal(toolPresentation('bash',{command:'git future-subcommand --flag'},'complete').hint,'git future-subcommand --flag');
  assert.equal(toolPresentation('bash',{command:'readlink --help'},'complete').hint,'readlink --help');
  assert.equal(toolPresentation('bash',{command:'time readlink -f link'},'complete').hint,'link');
});

test('time prefixes defer to the measured invocation without fabricating separate results', () => {
  for (const [command, producer] of [
    ['time node --test tests/app.mjs','node --test tests/app.mjs'],
    ['time -p cargo test','cargo test'],
    ['/usr/bin/time -v wc -l a','wc -l a'],
    ['time rg needle src | head -n 2','rg needle src'],
    ['time sudo apt-get install curl','apt-get install curl'],
  ]) {
    const wrapped = toolPresentation('bash',{command},'complete');
    const plain = toolPresentation('bash',{command:producer},'complete');
    assert.deepEqual([wrapped.icon,wrapped.label,wrapped.hint],[plain.icon,plain.label,plain.hint],command);
    assert.equal('sourceCommand' in wrapped ? wrapped.sourceCommand : wrapped.target,command);
    if (plain.rule?.output) assert.equal(wrapped.rule?.output,'text');
    assert.equal(shellDisplayProducer(command),producer);
    const group = toolPresentation('bash',{command:command+'; echo done'},'complete');
    assert.equal(group.steps?.[0].command,command);
    assert.equal(group.steps?.[0].presentation.icon,plain.icon);
  }
  for (const command of ['time','time -o timing.txt node app.js','time (node app.js; ls)','time node app.js | unknown','time node <<JS\nx\nJS ']) {
    assert.equal(shellDisplayProducer(command),command);
  }
});

test('Node stdin and inline eval select JavaScript input without losing shell boundaries', () => {
  const source = 'const x={a:1};console.log(x)';
  for (const command of [
    `node -e '${source}'`, `node --eval="${source}"`, `node - <<'JS'\n${source}\nJS`,
    `node --input-type=module <<'END OF JS'\n${source}\nEND OF JS`,
    `node <<-JS\n\t${source}\n\tJS`, `node 0<<'JS'\n${source}\nJS`,
  ]) {
    const wrapped = `/bin/zsh -lc '${command.replace(/'/g,"'\\''")}'`;
    for (const input of [command,wrapped]) {
      assert.equal(inlineNode(input),source,input);
      const v = toolPresentation('commandExecution',{command:input},'complete');
      assert.equal(v.icon,'node');
      assert.equal(v.hint,'JavaScript');
      assert.equal(v.rule?.input,'javascript');
      assert.equal(v.target,input);
    }
    const group = toolPresentation('commandExecution',{command:command+'\nls'},'complete');
    assert.equal(group.steps?.[0].command,command);
    assert.equal(group.steps?.[0].presentation.rule?.input,'javascript');
  }
  for (const command of ['node file.js','node <<JS\nconsole.log($HOME)\nJS','node <<JS\nconsole.log(1)','node 3<<JS\nconsole.log(1)\nJS','node <<A <<B\nx\nA\ny\nB','node -e "$SCRIPT"','node -e \'x=1\'; ls','node <<JS\nx\nJS ']) {
    assert.equal(inlineNode(command),undefined,command);
  }
  const timed = toolPresentation('bash',{command:`time node <<'JS'\n${source}\nJS`},'complete');
  assert.equal(timed.rule?.input,'javascript');
});
test('applies custom rule to tool presentation and leaves unmatched tools unchanged', () => {
  const rules = scripts([
    { id: 'jq', match: 'shell', target: 'jq', source: "def render(ctx):\n  return {\"headline\":ctx[\"phase\"]+\": \"+ctx[\"command\"],\"icon\":\"code\",\"output\":\"text\"}" },
    { id: 'mcp', match: 'mcp', target: 'repos/lookup', source: "def render(ctx):\n  return {\"headline\":\"Look up\",\"icon\":\"🔎\"}" },
    { id: 'native', match: 'native', target: 'sleep', source: "def render(ctx):\n  return {\"headline\":ctx[\"phase\"]+\" for \"+ctx[\"target\"]}" },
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
  assert.deepEqual(simpleShellArgs('git show --format="%h %s" HEAD'), ['git','show','--format=%h %s','HEAD']);
  assert.deepEqual(simpleShellArgs("git show --format='%h | %s' HEAD"), ['git','show','--format=%h | %s','HEAD']);
  assert.equal(simpleShellArgs('git show --format="x" | wc -l'), undefined);
  assert.equal(simpleShellArgs('git show --format="unclosed'), undefined);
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
    'cat a &&', 'cat a; cat <<EOF\ncat b; cat c', 'cat a # no; cat b',
    'echo "$(cat a; cat b)"; cat c', 'if cat a; then cat b; fi', 'cat a \\\ncat b; cat c',
  ]) assert.equal(shellDisplaySteps(input), undefined, input);
});

test('shell command groups consume generic heredoc bodies without parsing their contents', () => {
  const python = [
    "python3 - <<'PY'",
    'from pathlib import Path',
    `p=Path('electron/debug/capture.py'); s=p.read_text().replace(' + " state=" + str(process.GetState())', ' + " data=" + str(candidate.GetStopReasonDataAtIndex(0)) + " frame=" + str(candidate.GetFrameAtIndex(0)) + " state=" + str(process.GetState())'); p.write_text(s)`,
    'PY',
  ].join('\n');
  const node = 'node --test tests/native-expression.test.mjs';
  const payload = `${python}\n${node}`;
  // Native POSIX launcher serialization: preserve the inner quote bytes.
  const wrapped = `/bin/zsh -lc '${payload.replace(/'/g, "'\\''")}'`;
  const doubleWrapped = `/bin/zsh -lc "${payload.replace(/"/g, '\\"')}"`;
  for (const command of [payload, wrapped, doubleWrapped]) {
    const view = toolPresentation('commandExecution', { command }, 'error');
    assert.equal(view.target, command);
    assert.equal(view.label, 'Command failed');
    assert.deepEqual(view.steps?.map(step => step.command), [python, node]);
    assert.deepEqual(view.steps?.map(step => step.presentation.icon), ['python', 'node']);
    assert.equal(view.steps?.[0].headlineCommand, python);
  }
  // The same body with unescaped inner double quotes is not a single
  // serialized launcher argument; never repair it or infer missing bytes.
  assert.equal(shellDisplaySteps(`/bin/zsh -lc "${payload}"`), undefined);
  for (const first of [
    'cat <<EOF\ncat b; cat c\nEOF',
    'node <<"JS"\nconsole.log("a;b");\nJS',
    "ruby <<'END OF INPUT'\n# unmatched quote ' and $(echo x); ls\nEND OF INPUT",
    "sqlite3 <<SQL\nselect '$var';\nSQL",
    'cat <<-EOF\n\tdata; ls\n\tEOF',
    'cat <<A 3<<-\'B\'\nfirst\nA\n\tsecond\n\tB',
    "cat <<'A'B\nbody\nAB",
    'cat<<EOF\nbody\nEOF',
    'cat <<\\EOF\n$notExpanded\\\nEOF',
    'cat <<EOF\nEOF',
    'cat <<EOF\nEOF \nactual body\nEOF',
    "cat > report.txt <<'EOF'\nbody\nEOF",
    "cat <<'EOF' > report.txt\nbody\nEOF",
    'cat <<EOF | head -n 1\nbody\nEOF',
  ]) {
    assert.deepEqual(shellDisplaySteps(`git status; ${first}\necho done`)?.map(step => step.command), ['git status', first, 'echo done'], first);
    assert.deepEqual(shellDisplaySteps(`git status; ${first}`)?.map(step => step.command), ['git status', first], first);
  }
  assert.deepEqual(shellDisplaySteps('cat <<EOF\nbody\nEOF\nnode <<JS\nsource\nJS\nls')?.map(step => step.command), ['cat <<EOF\nbody\nEOF', 'node <<JS\nsource\nJS', 'ls']);
  assert.deepEqual(shellDisplaySteps('cat <<EOF\r\nbody\r\nEOF\r\nls')?.map(step => step.command), ['cat <<EOF\r\nbody\r\nEOF', 'ls']);
  const write = toolPresentation('bash', { command: "cat > report.txt <<'EOF'\nbody\nEOF\nls" }, 'complete');
  assert.equal(write.steps?.[0].presentation.kind, 'edit');
  assert.equal(write.steps?.[0].presentation.target, 'report.txt');
  for (const command of [
    'cat <<EOF\nbody\nls', 'ls; cat <<EOF\nbody\nEOF ',
    'cat <<EOF\nbody\n EOF\nls', 'cat <<-EOF\nbody\n EOF\nls',
    'cat <<A <<B\nbody\nA\nls', 'cat <<EOF; ls\nbody\nEOF\nls',
    'cat <<EOF && ls\nbody\nEOF\nls', 'cat <<<word; ls',
    'cat <<EOF\njoined\\\nEOF\nls', 'cat <<EOF\nbody\nEOF\nif ls; then pwd; fi',
    'cat <<EOF | unknown\nbody\nEOF\nls', 'ls\n3<<EOF\nbody\nEOF',
    'node <<EOF > output\nbody\nEOF\nls', 'echo hello > output; ls',
    'cat <<EOF\nbody\nEOF',
  ]) assert.equal(shellDisplaySteps(command), undefined, command);
});

test('file and executable lookup commands use search headlines without pretending to run searches', () => {
  for (const [command, hint] of [
    ['xcrun --find clang', 'clang'], ['xcrun --sdk macosx -f lldb', 'lldb'],
    ['xcrun --sdk macosx --show-sdk-path', 'macosx path'], ['which -a python3 node', 'python3, node'],
    ['whereis gcc', 'gcc'], ['where.exe node', 'node'], ['command -v rg', 'rg'],
    ['type -P git', 'git'], ['Get-Command -Name python', 'python'],
    ["find . -maxdepth 2 -type f -iname '*.ts'", '*.ts'], ['find src -type f', 'src'],
    ['fd --hidden -t f main src', 'main, src'], ['locate -i README.md', 'README.md'],
    ['git grep -n needle src', 'needle'],
  ]) {
    const view = toolPresentation('commandExecution', { command }, 'complete');
    assert.equal(view.kind, 'search', command);
    assert.equal(view.icon, 'search', command);
    assert.equal(view.hint, hint, command);
    assert.equal(view.label, 'Searched for', command);
    assert.equal(view.rule?.output, undefined, command);
    assert.equal('sourceCommand' in view && view.sourceCommand, command);
  }
  for (const command of [
    'xcrun clang -c main.c', 'xcrun --sdk macosx swift build', 'xcrun --find clang extra',
    'which --help', 'which "$TOOL"', 'command npm test', 'where foo',
    'find . -name foo -delete', 'find . -exec echo {} +', 'fd foo -x rm', 'locate --help',
  ]) assert.notEqual(toolPresentation('commandExecution', { command }, 'complete').kind, 'search', command);
  const group = toolPresentation('commandExecution', { command: 'xcrun --find lldb; which node' }, 'complete');
  assert.deepEqual(group.steps?.map(step => step.presentation.icon), ['search', 'search']);
  for (const command of ["which 'partial", "locate 'partial", "fd 'partial", "Get-Command 'partial"]) {
    const view = toolPresentation('commandExecution', { command }, 'running');
    assert.equal(view.icon, 'search', command);
    assert.equal(view.hint, '', command);
  }
});

test('split commands receive independent customizations, not the first matching rule for the whole call', () => {
  const rules = scripts([
    { id: 'cat-custom', match: 'shell', target: 'cat', source: "def render(ctx):\n  return {\"headline\":\"Open \"+ctx[\"target\"],\"icon\":\"file\"}" },
    { id: 'rg-custom', match: 'shell', target: 'rg', source: "def render(ctx):\n  return {\"headline\":\"Find \"+ctx[\"target\"],\"icon\":\"search\"}" },
  ]);
  const command = "cat first.txt; python -c 'x = 2;\nprint(x)'; rg needle src | head -n 3; cat second.txt";
  const result = toolPresentation('bash', { command }, 'complete', rules);
  assert.equal(result.rule, undefined);
  assert.equal(result.customIcon, undefined);
  assert.equal(result.target, command);
  assert.deepEqual(result.steps?.map(step => step.presentation.rule?.id), ['cat-custom', 'builtin-python', 'rg-custom', 'cat-custom']);
  assert.deepEqual(result.steps?.map(step => step.presentation.icon), ['file', 'python', 'search', 'file']);
  assert.deepEqual(result.steps?.map(step => step.presentation.hint), ['Open first.txt', 'Python', 'Find needle', 'Open second.txt']);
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
  const rules = scripts([{ id: 'make', match: 'shell', target: 'make', source: "def render(ctx):\n  return {\"output\":\"text\",\"icon\":\"code\"}" }]);
  for (const [producer, filter, icon, format] of [
    ['git status --short', 'head -10', 'git', 'git-status'],
    ['git diff --stat', 'tail -n 5', 'git', 'git-diff'],
    ['ls src', 'head | tail -n 2', 'folder', undefined],
    ['nl -ba src/app.ts', "sed -n '2,4p'", 'file', 'numbered-lines'],
    ['rg -n needle src', "sed -n '/start/,/end/p'", 'search', 'search-results'],
    ['nl -ba src/app.ts', "sed -n '/start/,$p' -", 'file', 'numbered-lines'],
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
  const custom = scripts([{ id: 'make-headline', match: 'shell', target: 'make', source: "def render(ctx):\n  return {\"headline\":ctx[\"phase\"]+\": \"+ctx[\"command\"]}" }]);
  assert.equal(toolPresentation('bash', { command: 'make test | head' }, 'complete', custom).hint, 'Ran: make test');
});

test('tool headlines safely interpolate nested tool arguments and choose literal conditional variants', () => {
  const rules = scripts([{
    id:'lookup',match:'mcp',target:'repos/lookup',source:`def render(ctx):
    a=ctx["args"] or {}
    q=a.get("query")
    if a.get("mode")=="preview" and a.get("options",{}).get("limit")==0 and a.get("files") and a["files"][0].get("path","").endswith(".ts"):
        return {"headline":"Preview "+a["files"][0]["path"]+" (limit 0)"}
    if type(q)=="string" and q.startswith("find ") and a.get("archived")==False:
        return {"headline":"Search "+q+" (false)"}
    if "query" not in a:
        return None
    if a.get("mode")=="requires-path" and a.get("path"):
        return {"headline":"Open "+a["path"]}
    return {"headline":ctx["phase"]+": "+("null" if q==None else str(q))}
`,
  }]);
  const view = (args: unknown, state: 'running' | 'complete' = 'complete') => toolPresentation('repos.lookup', args, state, rules, 'repos');
  assert.equal(view({query:'abc',mode:'preview',options:{limit:0},files:[{path:'main.ts'}]}).hint, 'Preview main.ts (limit 0)');
  assert.equal(view({query:'find hello',archived:false}).hint,'Search find hello (false)');
  assert.equal(view({query:'document',mode:'requires-path'}).hint,'Called: document');
  assert.equal(view({query:'document'},'running').hint,'Running: document');
  assert.equal(view({}).customHeadline, undefined, 'Missing streaming arguments must fall back to the native tool name.');
  assert.equal(view({query:null}).hint,'Called: null');
  assert.equal(view({query: '<b>literal</b>'}).hint, 'Called: <b>literal</b>');
  assert.equal(view(Object.create({query:'inherited'})).customHeadline,undefined);

  const shellRules = scripts([{id:'make',match:'shell',target:'make',source:`def render(ctx):
    a=ctx["args"]
    return {"headline":("Tests in " if "test" in a["command"] else "Run "+a["command"]+" in ")+a["cwd"]}
`}]);
  const grouped = toolPresentation('bash',{command:'make test; make build',cwd:'/repo'},'complete',shellRules);
  assert.deepEqual(grouped.steps?.map(step => step.presentation.hint),['Tests in /repo','Run make build in /repo']);
  assert.equal(grouped.target,'make test; make build');
});

test('legacy template fields are never accepted by script registration',()=>{
  for(const field of [{headline:'x'},{headlines:[]},{output:'json'},{icon:'git'}])
    assert.throws(()=>validateToolScriptRegistrations([{id:'x',match:'mcp',target:'a/b',script:'x.star',...field}]));
});
test('built-in headlines describe recognized inputs and leave exact commands available', () => {
  for (const [command, hint] of [
    ['cargo test --workspace', 'Rust tests'],
    ['cargo build --release | head', 'Rust build'],
    ['cargo check', 'Rust checks'],
    ['cargo clippy', 'Clippy lint checks'],
    ['cargo fmt --check', 'Rust formatter'],
    ['cargo run --bin demo', 'Rust program'],
    ['python3 -c "print(42)"', 'Python'],
    ["python3 - <<'PY'\nprint(42)\nPY", 'Python'],
    ['python -m pytest -q', 'Python module pytest'],
    ['python3 "my script.py"', 'Python script my script.py'],
    ['python3 -u -m pytest', 'Python module pytest'],
    ['python -B demo.py', 'Python script demo.py'],
    ['py -3.12 demo.py', 'Python script demo.py'],
    ['python "$FILE"', 'Python'],
    ['python -c "$SCRIPT"', 'Python'],
    ['python -m -invalid', 'Python'],
    ['node -e "console.log(42)"', 'JavaScript'],
    ['node app.mjs', 'Node.js script app.mjs'],
    ['npm run build -- --watch', 'npm script: build'],
    ['npm ci', 'npm clean install'],
    ['npm install react', 'npm dependency install'],
  ]) {
    for (const state of ['running', 'complete', 'error', 'incomplete'] as const) {
      const view = toolPresentation('bash', { command }, state);
      assert.equal(view.hint, hint, command);
      assert.equal(view.label, {running:'Running', complete:'Ran', error:'Command failed:', incomplete:'Command not completed:'}[state]);
      assert.equal(view.target, command);
    }
  }
  for (const [command, file] of [['rustc main.rs -O', 'main.rs'], ['clang++ main.cpp -std=c++20', 'main.cpp']]) {
    for (const state of ['running', 'complete', 'error', 'incomplete'] as const) {
      const view = toolPresentation('bash', { command }, state);
      assert.equal(view.hint, file);
      assert.equal(view.label, {running:'Compiling', complete:'Compiled', error:'Compilation failed:', incomplete:'Compilation not completed:'}[state]);
      assert.equal(view.target, command);
    }
  }
  for (const command of ['clang++ main.cpp -E', 'clang++ main.cpp -fsyntax-only', 'cargo test --help', 'cargo arbitrary', 'npm run --if-present build', 'node --version', 'node --bad.js', 'rustc --bad.rs', 'echo cargo test', 'cargo test | wc -l']) {
    assert.equal(toolPresentation('bash', { command }, 'complete').customHeadline, undefined, command);
  }
  const compound = 'cargo test | head; npm run build; python -c "print(42)"';
  const view = toolPresentation('bash', { command: compound }, 'complete');
  assert.deepEqual(view.steps?.map(step => step.presentation.hint), ['Rust tests', 'npm script: build', 'Python']);
  assert.equal(view.target, compound);
  const rules = scripts([{id:'custom-npm',match:'shell',target:'npm',source: "def render(ctx):\n  op=ctx[\"args\"][\"argv\"][2]\n  return {\"headline\":\"Run tests\" if op==\"test\" else \"Script \"+op}"}]);
  assert.equal(toolPresentation('bash',{command:'npm run build | head'},'complete',rules).hint,'Script build');
  assert.equal(toolPresentation('bash',{command:'npm run test'},'complete',rules).hint,'Run tests');
});

test('Java compiler and launcher use the actual source, class, module or jar in the headline', () => {
  for (const [command, hint, active, done] of [
    ['javac Main.java', 'Main.java', 'Compiling', 'Compiled'],
    ['javac --release 21 -d out Main.java Utils.java', 'Main.java, Utils.java', 'Compiling', 'Compiled'],
    ['java Main', 'Main', 'Running', 'Ran'],
    ['java -cp out com.example.Main arg', 'com.example.Main', 'Running', 'Ran'],
    ['java -jar app.jar | head', 'app.jar', 'Running', 'Ran'],
    ['java Main.java', 'Main.java', 'Running', 'Ran'],
    ['java --module-path out -m my.module/com.example.Main', 'my.module/com.example.Main', 'Running', 'Ran'],
    ['jshell script.jsh', 'JShell script script.jsh', 'Running', 'Ran'],
    [String.raw`& "C:\Program Files\Java\bin\javac.exe" Main.java`, 'Main.java', 'Compiling', 'Compiled'],
  ]) {
    for (const [state, label] of [['running', active], ['complete', done]] as const) {
      const view = toolPresentation('bash', { command }, state);
      assert.equal(view.icon, 'java', command);
      assert.equal(view.label, label, command);
      assert.equal(view.hint, hint, command);
      assert.equal(view.target, command);
    }
  }
  const group = toolPresentation('bash', { command: 'javac Main.java && java Main | head' }, 'complete');
  assert.deepEqual(group.steps?.map(step => [step.presentation.icon,step.presentation.label,step.presentation.hint]), [['java','Compiled','Main.java'],['java','Ran','Main']]);
  for (const command of ['java -version', 'javac --help', 'java @startup.args', 'javac @sources.txt', 'javac -proc:only Main.java', 'java -unknown Main', 'javac -unknown Main.java']) {
    const view = toolPresentation('bash', { command }, 'complete');
    assert.equal(view.icon, 'java');
    assert.equal(view.customHeadline, undefined, command);
  }
  assert.equal(toolPresentation('bash', { command: 'echo java Main' }, 'complete').icon, 'terminal');
});
