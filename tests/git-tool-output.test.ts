import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gitDiffPatches, gitStatusGroups } from '../src/git-tool-output.ts';

test('Git short status separates both columns, conflicts and untracked files', () => {
  assert.deepEqual(gitStatusGroups('## main\nMM a.ts\n?? new file\nUU conflicted.ts\n'), [
    { label: 'Summary', lines: ['## main'] },
    { label: 'Staged', lines: ['M a.ts'] },
    { label: 'Unstaged', lines: ['M a.ts'] },
    { label: 'Untracked', lines: ['new file'] },
    { label: 'Conflicts', lines: ['UU conflicted.ts'] },
  ]);
  assert.equal(gitStatusGroups('error: not a repository'), undefined);
  assert.equal(gitStatusGroups('M  a.ts\0'), undefined);
});

test('Git long status groups files and ignores advice only in formatted view', () => {
  assert.deepEqual(gitStatusGroups('On branch main\nChanges to be committed:\n  (use git restore)\n\tmodified: a.ts\n\nUntracked files:\n\tb.ts\n'), [
    { label: 'Summary', lines: ['On branch main'] },
    { label: 'Staged', lines: ['modified: a.ts'] },
    { label: 'Untracked', lines: ['b.ts'] },
  ]);
});

test('Git diff grouping preserves exact patch text and deleted paths', () => {
  const a = 'diff --git a/a b/a\n--- a/a\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n';
  const b = 'diff --git a/b b/b\n--- /dev/null\n+++ b/b\n@@ -0,0 +1 @@\n+new\n';
  assert.deepEqual(gitDiffPatches(a + b), [{ path: 'a', diff: a }, { path: 'b', diff: b }]);
  assert.equal(gitDiffPatches('2 files changed'), undefined);
});
