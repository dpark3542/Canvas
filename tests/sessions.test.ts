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

test('discovery keeps known chats during errors and times out a stalled RPC before polling the index', async t => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-discovery-'));
  const codex = new FakeCodex();
  const metadata = new MetadataStore(join(root, 'ui.json'));
  const sessions = new Sessions(root, metadata, codex, root, 30);
  t.after(async () => { sessions.close(); await rm(root, { recursive: true, force: true }); });
  const first = codex.seedHistory(root, 1);
  await sessions.list();
  const second = codex.seedHistory(root, 1);
  const native = codex.request.bind(codex);
  let hang = true;
  let late: (data: unknown) => void = () => {};
  let stalledSignal: AbortSignal | undefined;
  const attempts: boolean[] = [];
  codex.request = async <T,>(method: string, params?: unknown, signal?: AbortSignal): Promise<T> => {
    if (method !== 'thread/list') return native<T>(method, params);
    const indexed = (params as { useStateDbOnly?: boolean }).useStateDbOnly === true;
    attempts.push(indexed);
    if (hang) {
      stalledSignal = signal;
      return new Promise<T>(resolve => { late = value => resolve(value as T); });
    }
    // A partial index can add discoveries but cannot erase a known chat.
    if (indexed) {
      const found = await native<{ data: { id: string }[] }>(method, params);
      return { data: found.data.filter(item => item.id === second.id) } as T;
    }
    return native<T>(method, params);
  };
  await assert.rejects(sessions.list(), /did not answer in time/);
  assert.equal(stalledSignal?.aborted, true);
  assert.equal(sessions.status(), 'unavailable');
  assert.deepEqual(sessions.cached().map(item => item.id), [first.id]);
  hang = false;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { stop(); reject(new Error('Discovery retry did not run.')); }, 3_000);
    const stop = sessions.watchStatus(status => {
      if (status !== 'ready') return;
      clearTimeout(timer);
      stop();
      resolve();
    });
  });
  assert.deepEqual(attempts, [false, true]);
  assert.deepEqual(new Set(sessions.cached().map(item => item.id)), new Set([first.id, second.id]));
  late({ data: [] });
  assert.equal(sessions.cached().length, 2);
});

test('malformed or failing discovery does not falsely confirm an empty sidebar', async t => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-discovery-'));
  const codex = new FakeCodex();
  const metadata = new MetadataStore(join(root, 'ui.json'));
  const sessions = new Sessions(root, metadata, codex, root);
  t.after(async () => { sessions.close(); await rm(root, { recursive: true, force: true }); });
  const first = codex.seedHistory(root, 1);
  const native = codex.request.bind(codex);
  codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'thread/list') return {} as T;
    return native<T>(method, params);
  };
  await assert.rejects(sessions.list(), /invalid session list/);
  assert.equal(sessions.status(), 'unavailable');
  assert.equal((await sessions.requireKnown(first.id)).id, first.id);
});

test('an empty cold scan checks Codex’s index when Canvas remembers a previous chat', async t => {
  const root = await mkdtemp(join(tmpdir(), 'canvas-discovery-'));
  const codex = new FakeCodex();
  const metadata = new MetadataStore(join(root, 'ui.json'));
  const sessions = new Sessions(root, metadata, codex, root);
  t.after(async () => { sessions.close(); await rm(root, { recursive: true, force: true }); });
  const first = codex.seedHistory(root, 1);
  await metadata.update(value => ({ ...value, lastSession: first.id }));
  const native = codex.request.bind(codex);
  codex.request = async <T,>(method: string, params?: unknown): Promise<T> =>
    method === 'thread/list' && !(params as { useStateDbOnly?: boolean }).useStateDbOnly
      ? { data: [] } as T
      : native<T>(method, params);
  assert.deepEqual((await sessions.list()).map(item => item.id), [first.id]);
  assert.equal(sessions.status(), 'ready');
});
