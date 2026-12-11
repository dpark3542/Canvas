import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { directoryPrefix, suggestDirectories } from '../server/directory-suggestions.ts';

test('split partial paths without changing the text inserted, on POSIX and Windows', () => {
  assert.deepEqual(directoryPrefix('~/project/foo', '/home/dev', false), { parent: '/home/dev/project', prefix: '~/project/', match: 'foo' });
  assert.deepEqual(directoryPrefix('C:\\Work\\Tr', 'C:\\Users\\Dev', true), { parent: 'C:\\Work\\', prefix: 'C:\\Work\\', match: 'Tr' });
  assert.deepEqual(directoryPrefix('C:/Work/Tr', 'C:\\Users\\Dev', true), { parent: 'C:\\Work\\', prefix: 'C:/Work/', match: 'Tr' });
  assert.deepEqual(directoryPrefix('D:', 'C:\\Users\\Dev', true), { parent: 'D:\\', prefix: 'D:\\', match: '' });
  assert.deepEqual(directoryPrefix('~\\Do', 'C:\\Users\\Dev', true), { parent: 'C:\\Users\\Dev', prefix: '~\\', match: 'Do' });
  assert.equal(directoryPrefix('relative/folder', '/home/dev', false), undefined);
  assert.equal(directoryPrefix('\\\\server\\share\\Fo', 'C:\\Users\\Dev', true), undefined);
});

test('suggest immediate directories only; hide dot folders until requested', async t => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-directory-suggestions-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'Foo area'));
  await mkdir(join(root, '.hidden'));
  await writeFile(join(root, 'Food.txt'), '');
  assert.deepEqual(await suggestDirectories('~/foO', root), [{ path: '~/Foo area', name: 'Foo area' }]);
  assert.deepEqual(await suggestDirectories('~/.hi', root), [{ path: '~/.hidden', name: '.hidden' }]);
  assert.deepEqual(await suggestDirectories('~/missing/', root), []);
});
