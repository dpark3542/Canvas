import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inlinePython } from '../src/python-command.ts';

test('extracts literal Python from launcher wrappers, inline flags, and script input', () => {
  const script = 'def f(x):\n    return x + 1\n\nprint(f(4))';
  assert.equal(inlinePython("python3 - <<'PY'\n" + script + "\nPY"), script);
  assert.equal(inlinePython("python <<\"PY\"\n" + script + "\nPY"), script);
  assert.equal(inlinePython("@'\r\n" + script.replaceAll('\n', '\r\n') + "\r\n'@ | py -3 -"), script);
  assert.equal(inlinePython("python.exe -c @'\n" + script + "\n'@"), script);
  assert.equal(inlinePython(`/bin/zsh -lc 'python -c "print(2 + 3)"'`), 'print(2 + 3)');
  assert.equal(inlinePython(String.raw`"C:\Program Files\Python\python.exe" -u -c 'print("hi")'`), 'print("hi")');
  assert.equal(inlinePython(String.raw`python -c "print(\"hi\")"`), 'print("hi")');
});
test('leaves file invocations, shell expansion, and mixed commands unchanged', () => {
  for (const command of [
    'python demo.py', 'python -m pytest', 'python -c "$SCRIPT"', 'python -c "print(`date`)"',
    "python -c 'print(2)' && echo done", "python -c 'print(2)' extra",
    "python - <<PY\nprint('$HOME')\nPY", "python - <<'PY'\nprint(2)\nPY\necho done",
    "python - <<'PY'\nprint(2)\nPY\necho done\nPY", "cat <<'PY'\nprint(2)\nPY",
  ]) assert.equal(inlinePython(command), undefined, command);
});
