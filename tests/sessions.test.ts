import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { MetadataStore, SESSION_PAGE_SIZE, Sessions, expandPath, validatePreferences, validateSessionBookmarks, validateSessionContexts } from '../server/sessions.ts';
import { FakeCodex } from './fake-codex.ts';

test('path expansion and Canvas metadata validation remain local and strict', () => {
  assert.equal(expandPath('relative', 'C:/workspace').toLowerCase().endsWith(`workspace${sep}relative`), true);
  assert.throws(() => validatePreferences({}), /Invalid/);
  assert.deepEqual(validateSessionContexts(undefined), {});
  assert.throws(() => validateSessionContexts({ x: [{ id: '', kind: 'focus', text: 'x' }] }), /Invalid/);
  assert.deepEqual(validateSessionBookmarks(undefined), {});
  assert.throws(() => validateSessionBookmarks({ x: [{ id: 'x', source: 's', kind: 'bad', label: 'l', updated: 1 }] }), /Invalid/);
});

test('Codex thread discovery uses opaque thread ids as stable Canvas session keys', async t => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-sessions-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const codex = new FakeCodex(); await codex.start();
  const metadata = new MetadataStore(join(root, 'ui.json')); await metadata.load();
  const sessions = new Sessions(root, metadata, codex);
  for (let index = 0; index < SESSION_PAGE_SIZE + 3; index++) codex.seedHistory(root, 1);
  const listed = await sessions.list();
  assert.equal(listed.length, SESSION_PAGE_SIZE + 3);
  assert(listed.every(item => item.path === item.id && item.cwd === root));
  const item = await sessions.requireKnown(listed[0].path);
  assert.equal(item.path, listed[0].path);
  await sessions.rememberDirectory(root);
  assert(metadata.get().sessionDirs.includes(root));
});

test('metadata writes serialize and survive reload', async t => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-metadata-'));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const store = new MetadataStore(join(root, 'ui.json')); await store.load();
  await Promise.all([store.update(value => ({ ...value, sidebarCollapsed: true })), store.update(value => ({ ...value, sidebarWidth: 300 }))]);
  await store.flush();
  const reloaded = new MetadataStore(store.path); await reloaded.load();
  assert.equal(reloaded.get().sidebarCollapsed, true);
  assert.equal(reloaded.get().sidebarWidth, 300);
});
