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

test('absolute and parent-relative file references are independent of the chat directory', () => {
  for (const cwd of ['/Users/davinpark/Canvas', '/Users/davinpark/Trace', '/']) {
    assert.equal(workspaceFileLink('/Users/davinpark/codeforces-to-trace.user.js', cwd), 'vscode://file/Users/davinpark/codeforces-to-trace.user.js');
  }
  assert.equal(workspaceFileLink('/etc/passwd', '/workspace'), 'vscode://file/etc/passwd');
  assert.equal(workspaceFileLink('../other-workspace/file.ts', '/workspace'), 'vscode://file/other-workspace/file.ts');
  assert.equal(workspaceFileLink('./%2e%2E/secret.txt', '/workspace'), 'vscode://file/secret.txt');
  assert.equal(workspaceFileLink('/other/../file.ts:42:3', '/workspace'), 'vscode://file/file.ts:42:3');
  assert.equal(workspaceFileLink('../../../file.ts', '/workspace'), 'vscode://file/file.ts');
  assert.equal(workspaceFileLink('C:/other/foo.ts', 'C:/project'), 'vscode://file/C:/other/foo.ts');
  assert.equal(workspaceFileLink('D:/project/foo.ts', 'C:/project'), 'vscode://file/D:/project/foo.ts');
  assert.equal(workspaceFileLink('C:/project/../foo.txt', 'C:/project'), 'vscode://file/C:/foo.txt');
  assert.equal(workspaceFileLink('../other/foo.ts', 'C:/project'), 'vscode://file/C:/other/foo.ts');
  assert.equal(workspaceFileLink('/other/foo.ts', 'C:/project'), 'vscode://file/C:/other/foo.ts');
});

test('only constructs supported local links, never forwards arbitrary URI schemes', () => {
  for (const path of ['//host/file.ts', '%2f%2fhost/file.ts', 'https://host/file.ts', 'vscode://file/etc/passwd', 'vscode://command/someCommand', 'javascript:alert%281%29', 'file:///workspace/src/a.ts', 'src/%00a.ts', '#ordinary-anchor', 'src/a.ts:0', 'src/a.ts:2147483648']) {
    assert.equal(workspaceFileLink(path, '/workspace'), undefined, path);
  }
  for (const path of ['C:relative.txt', '//nas/file.txt', 'foo.txt:stream', './NUL.txt', 'dot. /a.ts', '../nul.txt', 'D:/other/NUL.txt']) {
    assert.equal(workspaceFileLink(path, 'C:/project'), undefined, path);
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
  assert.equal(workspaceFileLink('../outside.ts', root, 'devbox'), 'vscode://vscode-remote/ssh-remote+devbox/srv/outside.ts:1');
  assert.equal(workspaceFileLink('D:/outside.ts:3', 'C:/project', 'devbox'), 'vscode://vscode-remote/ssh-remote+devbox/D:/outside.ts:3');
  assert.equal(workspaceFileLink('vscode://vscode-remote/ssh-remote+elsewhere/src/main.ts', root, 'devbox'), undefined);
});

test('opens explicit folder links locally or over SSH without a file position', () => {
  assert.equal(workspaceFileLink('./src/', '/workspace'), 'vscode://file/workspace/src/');
  assert.equal(workspaceFileLink('./', '/workspace'), 'vscode://file/workspace/');
  assert.equal(workspaceFileLink('/workspace/', '/workspace'), 'vscode://file/workspace/');
  assert.equal(workspaceFileLink('./My%20Folder/', '/workspace', 'devbox'), 'vscode://vscode-remote/ssh-remote+devbox/workspace/My%20Folder/');
  assert.equal(workspaceFileLink('./', 'C:\\Project', 'devbox'), 'vscode://vscode-remote/ssh-remote+devbox/C:/Project/');
  assert.equal(workspaceFileLink('C:\\Project\\src\\', 'C:\\Project'), 'vscode://file/C:/Project/src/');
  assert.equal(workspaceFileLink('/other/', '/workspace', 'devbox'), 'vscode://vscode-remote/ssh-remote+devbox/other/');
  assert.equal(workspaceFileLink('../', '/workspace', 'devbox'), 'vscode://vscode-remote/ssh-remote+devbox/');
  assert.equal(workspaceFileLink('./%2e%2e/', '/workspace'), 'vscode://file/');
  assert.equal(workspaceFileLink('..', '/workspace/src'), 'vscode://file/workspace/');
  assert.equal(workspaceFileLink('D:/other/', 'C:/project', 'devbox'), 'vscode://vscode-remote/ssh-remote+devbox/D:/other/');
  for (const path of ['//nas/share/', 'https://site/', './src/:42', './src/#L2', './src/?query']) {
    assert.equal(workspaceFileLink(path, '/workspace', 'devbox'), undefined, path);
  }
});
