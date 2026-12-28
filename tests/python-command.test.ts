import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inlinePython, isPythonCommand } from '../src/python-command.ts';
import { toolPresentation } from './tool-script-fixture.ts';

test('extracts literal Python from launcher wrappers, inline flags, and script input', () => {
  const script = 'def f(x):\n    return x + 1\n\nprint(f(4))';
  assert.equal(inlinePython("python3 - <<'PY'\n" + script + "\nPY"), script);
  assert.equal(inlinePython("python <<\"PY\"\n" + script + "\nPY"), script);
  assert.equal(inlinePython("/bin/bash -lc 'python3 - <<PYTHON_EOF\n" + script + "\nPYTHON_EOF'"), script);
  assert.equal(inlinePython("python3 - <<-'PY'\n\t" + script.replaceAll('\n', '\n\t') + "\n\tPY"), script);
  assert.equal(inlinePython("@'\r\n" + script.replaceAll('\n', '\r\n') + "\r\n'@ | py -3 -"), script);
  assert.equal(inlinePython("python.exe -c @'\n" + script + "\n'@"), script);
  assert.equal(inlinePython(`/bin/zsh -lc 'python -c "print(2 + 3)"'`), 'print(2 + 3)');
  assert.equal(inlinePython(String.raw`"C:\Program Files\Python\python.exe" -u -c 'print("hi")'`), 'print("hi")');
  assert.equal(inlinePython(String.raw`python -c "print(\"hi\")"`), 'print("hi")');
});

test('recognizes shell-escaped inline Python as the actual interpreter, not a quoted shell', () => {
  const cases = [
    [String.raw`/bin/zsh -lc 'python -c '"'"'print("hi")'"'"''`, 'print("hi")'],
    [String.raw`/bin/bash -lc 'python -c '\''print("hi")'\'''`, 'print("hi")'],
    [String.raw`/bin/zsh -lc "python -c 'print(\"hi\")'"`, 'print("hi")'],
    [String.raw`/bin/zsh -lc "python -c \"print('hi')\""`, "print('hi')"],
    [String.raw`powershell.exe -Command "python -c 'print(''hi'')'"`, "print('hi')"],
    [String.raw`python -c "print('a\nb')"`, String.raw`print('a\nb')`],
  ] as const;
  for (const [command, source] of cases) {
    assert.equal(inlinePython(command), source);
    assert.equal(isPythonCommand(command), true);
    const view = toolPresentation('bash', { command }, 'complete');
    assert.equal(view.icon, 'python');
    assert.equal(view.target, command);
  }
});
test('leaves file invocations, shell expansion, and mixed commands unchanged', () => {
  for (const command of [
    'python demo.py', 'python -m pytest', 'python -c "$SCRIPT"', 'python -c "print(`date`)"',
    "python -c 'print(2)' && echo done", "python -c 'print(2)' extra",
    "python - <<PY\nprint('$HOME')\nPY", "python3 - <<PY\nprint('`date`')\nPY", "python - <<'PY'\nprint(2)\nPY\necho done",
    "python - <<'PY'\nprint(2)\nPY\necho done\nPY", "cat <<'PY'\nprint(2)\nPY",
  ]) assert.equal(inlinePython(command), undefined, command);
});

test('recognizes Python invocations independently of extractable inline source', () => {
  for (const command of [
    'python demo.py', 'python3 -m pytest', 'python3.13 -V', 'py -3.12 demo.py',
    '/home/user/.venv/bin/python -c "print(2)"',
    String.raw`& 'C:\Program Files\Python\python.exe' demo.py`,
    String.raw`"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe" -Command py -3 demo.py`,
    String.raw`cmd.exe /c "python.exe -m pytest"`,
    "/bin/zsh -lc 'python3 -m pytest'", "python - <<'PY'\nprint(2)\nPY",
    "@'\r\nprint(2)\r\n'@ | py -3 -",
  ]) assert.equal(isPythonCommand(command), true, command);
  for (const command of [
    'echo python', 'grep python requirements.txt', 'python-config --version', 'python3.12-config',
    'pip install python', 'pythonista demo.py', './python_script.py', 'npm run python',
    'cat python.py | head', 'notpython -m pytest',
  ]) assert.equal(isPythonCommand(command), false, command);
});

test('Python identity is preserved even without extractable source, including quoted multiline heredocs', () => {
  // The native launcher can shell-quote an entire payload, retaining
  // newlines after the delimiter when the enclosing shell quote is peeled.
  const source = "import json,urllib.request,sqlite3,datetime\nbase='https://codeforces.com/api/'\ndef get(q):\n    with urllib.request.urlopen(base+q) as response: return json.load(response)";
  const body = "python3 - <<'PY'\n" + source + "\nPY\n\n";
  const wrapped = "/bin/zsh -lc '" + body.replaceAll("'", "'\"'\"'") + "'";
  const wrappedTrailingSpaces = "/bin/bash -lc '" + (body + ' \t\n').replaceAll("'", "'\"'\"'") + "'";
  const incomplete = "python3 - <<'PY'\n" + source.slice(0, 94);
  const abbreviated = "python3 - <<'PY' import json,urllib.request,sqlite3,datetime base='https://codeforces.com/api/' def get(q): with urllib.re";
  for (const [command, extracted] of [[body, source], [wrapped, source], [wrappedTrailingSpaces, source], [incomplete, undefined], [abbreviated, undefined], ['python -c "$SCRIPT"', undefined]] as const) {
    assert.equal(isPythonCommand(command), true);
    assert.equal(inlinePython(command), extracted);
    for (const state of ['pending', 'running', 'complete', 'error', 'incomplete'] as const) {
      const view = toolPresentation('bash', { command }, state);
      assert.equal(view.icon, 'python', command);
      assert.equal(view.hint, 'Python', command);
      assert.equal(view.customHeadline, true, command);
      assert.equal(view.target, command, command);
    }
  }
  assert.equal(inlinePython("/bin/zsh -lc 'python3 - <<PY\nprint(2)\nPY\necho done\n'"), undefined);
});
