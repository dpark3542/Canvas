import assert from 'node:assert/strict';
import test from 'node:test';
import { workspaceFileLink } from '../src/workspaceFileLink.ts';

test('resolves Codex references on POSIX and Windows with line/column and encoded paths', () => {
  assert.equal(workspaceFileLink('./src/main.ts:42:7', '/home/davin/project'), 'vscode://file/home/davin/project/src/main.ts:42:7');
  assert.equal(workspaceFileLink('/Users/davin/My%20Project/docs/user%20guide.md#L12', '/Users/davin/My Project/'), 'vscode://file/Users/davin/My%20Project/docs/user%20guide.md:12');
  assert.equal(workspaceFileLink('src/a.ts', 'C:\\Users\\Davin\\Project'), 'vscode://file/C:/Users/Davin/Project/src/a.ts');
  assert.equal(workspaceFileLink('C:/Users/davin/PROJECT/src/main.ts:42', 'c:\\Users\\Davin\\Project'), 'vscode://file/C:/Users/davin/PROJECT/src/main.ts:42');
  assert.equal(workspaceFileLink('Makefile', '/workspace'), 'vscode://file/workspace/Makefile');
});

test('only permits local references inside the current workspace', () => {
  for (const path of ['../secret.txt', './%2e%2E/secret.txt', '/workspace-else/file.ts', '/etc/passwd', '//host/file.ts', 'https://host/file.ts', 'vscode://file/etc/passwd', 'vscode://command/someCommand', 'javascript:alert%281%29', 'file:///workspace/src/a.ts', 'src/%00a.ts', '#ordinary-anchor', 'src/a.ts:0', 'src/a.ts:2147483648']) {
    assert.equal(workspaceFileLink(path, '/workspace'), undefined, path);
  }
  for (const path of ['C:\\other\\foo.ts', 'D:/project/foo.ts', 'C:relative.txt', '//nas/file.txt', 'foo.txt:stream', './NUL.txt', 'dot. /a.ts', 'C:\\project/../foo.txt']) {
    assert.equal(workspaceFileLink(path, 'C:\\project'), undefined, path);
  }
});

test('opens remote paths as files using only the configured SSH alias', () => {
  const root = '/srv/My Project';
  assert.equal(workspaceFileLink('./src/main.ts:42:7', root, 'devbox'), 'vscode://vscode-remote/ssh-remote+devbox/srv/My%20Project/src/main.ts:42:7');
  assert.equal(workspaceFileLink('./Makefile', root, 'devbox'), 'vscode://vscode-remote/ssh-remote+devbox/srv/My%20Project/Makefile:1');
  assert.equal(workspaceFileLink('src/main.ts#L9', 'C:\\workspace', 'DevBox_Build.example'), 'vscode://vscode-remote/ssh-remote+DevBox_Build.example/C:/workspace/src/main.ts:9');
  for (const alias of ['ssh://devbox', 'user@devbox', 'devbox/a', 'devbox%2Fa', 'devbox?x', 'devbox\\a', 'devbox+a', 'dev box']) {
    assert.equal(workspaceFileLink('./src/main.ts', root, alias), undefined, alias);
  }
  assert.equal(workspaceFileLink('../outside.ts', root, 'devbox'), undefined);
  assert.equal(workspaceFileLink('vscode://vscode-remote/ssh-remote+elsewhere/src/main.ts', root, 'devbox'), undefined);
});
