import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { MetadataStore, Sessions, SESSION_PAGE_SIZE, expandPath, historyMessages, validatePreferences, validateSessionBookmarks, validateSessionContexts } from '../server/sessions.ts';

async function temporary() {
  await mkdir(resolve('.cache'), { recursive: true });
  return mkdtemp(resolve('.cache/session-test-'));
}

test('path expansion accepts native home syntax and relative working directories', () => {
  const cwd = resolve('.cache', 'path-fixture');
  assert.equal(expandPath('relative', cwd), resolve(cwd, 'relative'));
  assert.equal(expandPath('~'), homedir());
  assert.equal(expandPath('~/sessions'), resolve(homedir(), 'sessions'));
  if (process.platform === 'win32') assert.equal(expandPath('~\\sessions'), resolve(homedir(), 'sessions'));
});

test('global discovery, native append-only rename, custom session directories and separate folders', async t => {
  const root = await temporary();
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, 'agent');
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const a = join(root, 'a'), b = join(root, 'b'), c = join(root, 'c');
  for (const dir of [a, b, c, join(c, '.pi')]) await mkdir(dir, { recursive: true });
  const first = SessionManager.create(a);
  const emptyFile = first.getSessionFile()!;
  assert(!existsSync(emptyFile), 'Respect native empty-session semantics.');
  const originalPrompt = 'First workspace\n' + 'A large pasted prompt. '.repeat(1000);
  first.appendMessage({ role: 'user', content: originalPrompt, timestamp: 1 });
  const second = SessionManager.create(b);
  second.appendMessage({ role: 'user', content: 'Second workspace', timestamp: 2 });
  const custom = join(root, 'custom');
  await writeFile(join(c, '.pi/settings.json'), JSON.stringify({ sessionDir: custom }));
  const third = SessionManager.create(c, custom);
  third.appendMessage({ role: 'user', content: 'Custom directory', timestamp: 3 });

  const store = new MetadataStore(join(root, 'canvas', 'ui.json'));
  await store.load();
  const sessions = new Sessions(a, store);
  await sessions.rememberDirectory(c);
  const listing = sessions.list();
  assert.equal(sessions.list(), listing, 'Concurrent discovery shares one native scan.');
  const items = await listing;
  assert.equal(items.length, 3);
  assert.equal(items.find(s => s.path === emptyFile)!.firstMessage.length, 200);
  const scan = t.mock.method(SessionManager, 'listAll');
  assert.equal((await sessions.requireKnown(emptyFile)).id, first.getSessionId());
  assert.equal(scan.mock.callCount(), 0, 'Opening a known session must not scan all histories again.');
  scan.mock.restore();
  assert(SessionManager.open(emptyFile).getBranch().some(e => e.type === 'message' && e.message.role === 'user' && e.message.content === originalPrompt));
  const before = await readFile(emptyFile, 'utf8');
  SessionManager.open(emptyFile).appendSessionInfo('Renamed in Canvas');
  assert((await readFile(emptyFile, 'utf8')).startsWith(before));
  assert.equal(SessionManager.open(emptyFile).getSessionName(), 'Renamed in Canvas');
  assert.equal(SessionManager.open(emptyFile).getSessionId(), first.getSessionId());

  await store.update(m => ({ ...m, groups: [{ id: 'personal', name: 'Personal', collapsed: false }],
    sessionGroups: { [emptyFile]: 'personal', [second.getSessionFile()!]: 'personal' } }));
  assert.deepEqual(Object.values(store.get().sessionGroups), ['personal', 'personal']);
  assert.equal((await readFile(emptyFile, 'utf8')).split('\n').filter(Boolean).map(l => JSON.parse(l)).at(-1).type, 'session_info');
  assert(!(await readFile(emptyFile, 'utf8')).includes('Personal'), 'Folder assignments must never enter Pi JSONL.');
  const late = SessionManager.create(a); late.appendMessage({ role: 'user', content: 'Created after discovery', timestamp: Date.now() });
  assert.equal((await sessions.requireKnown(late.getSessionFile()!)).id, late.getSessionId(), 'A newly created native session gets one safe rescan.');
  await assert.rejects(sessions.requireKnown(join(root, 'unrelated.jsonl')), /outside the discovered/);
  await rm(second.getSessionFile()!, { force: true, maxRetries: 5, retryDelay: 100 });
  await assert.rejects(sessions.requireKnown(second.getSessionFile()!), /ENOENT|no longer exists/);
});

test('discovery exposes a recent first page before its complete sorted list', async t => {
  const root = await temporary();
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, 'agent');
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  for (let i = 0; i < SESSION_PAGE_SIZE + 5; i++) {
    const manager = SessionManager.create(root);
    manager.appendMessage({ role: 'user', content: `Recent session ${i}`, timestamp: i + 1 });
  }
  const sessions = new Sessions(root, new MetadataStore(join(root, 'ui.json')));
  const published: number[] = [];
  sessions.watch(items => published.push(items.length));
  const all = await sessions.list();
  assert.equal(all.length, SESSION_PAGE_SIZE + 5);
  assert(published.includes(SESSION_PAGE_SIZE), `Expected an early ${SESSION_PAGE_SIZE}-session page, got ${published.join(', ')}`);
  assert.equal(published.at(-1), all.length);
  assert(all.every((item, index) => index === 0 || item.modified <= all[index - 1].modified));
});

test('coalesced discovery rescans when a native session changes during an in-flight listing', async t => {
  const root = await temporary();
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = join(root, 'agent');
  t.after(async () => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const sessions = new Sessions(root, new MetadataStore(join(root, 'ui.json')));
  const nativeList = SessionManager.listAll.bind(SessionManager);
  let calls = 0, release!: () => void, received!: () => void;
  const gate = new Promise<void>(done => { release = done; });
  const captured = new Promise<void>(done => { received = done; });
  t.mock.method(SessionManager, 'listAll', async () => {
    const items = await nativeList();
    if (++calls === 1) { received(); await gate; }
    return items;
  });
  const listing = sessions.list();
  await captured;
  const created = SessionManager.create(root);
  created.appendMessage({ role: 'user', content: 'Created during discovery', timestamp: Date.now() });
  sessions.invalidate();
  assert.equal(sessions.list(), listing);
  release();
  assert((await listing).some(s => s.id === created.getSessionId()));
  assert.equal(calls, 2);
});

test('UI writes serialize and survive restart without losing unrelated fields', async t => {
  const root = await temporary(); t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const path = join(root, 'ui.json');
  const store = new MetadataStore(path); await store.load();
  await Promise.all([
    store.update(m => ({ ...m, sidebarCollapsed: true })),
    store.update(m => ({ ...m, lastSession: '/native/session.jsonl' })),
    store.update(m => ({ ...m, groups: [{ id: 'g', name: 'Work', collapsed: true }] })),
  ]);
  const restarted = new MetadataStore(path); await restarted.load();
  assert.deepEqual(restarted.get(), store.get());
  assert(restarted.get().sidebarCollapsed);
  assert.equal(restarted.get().lastSession, '/native/session.jsonl');
  const external = store.get(); external.groups[0].name = 'Mutated copy';
  assert.equal(store.get().groups[0].name, 'Work');
});
test('invalid metadata is rejected, not silently overwritten', async t => {
  const root = await temporary(); t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const path = join(root, 'ui.json'); await writeFile(path, '{broken');
  await assert.rejects(new MetadataStore(path).load(), /Cannot read/);
  const preferences = { groups: [{ id: 'g', name: 'A', collapsed: false }], sessionGroups: {}, sidebarCollapsed: false, ungroupedCollapsed: false };
  assert.throws(() => validatePreferences({ ...preferences, groups: [...preferences.groups, ...preferences.groups] }), /duplicate/);
  assert.throws(() => validatePreferences({ ...preferences, sessionGroups: { '/session': 'unknown' } }), /Unknown session folder/);
  assert.throws(() => validatePreferences({ ...preferences, groups: [{ id: 'g', name: ' ', collapsed: false }] }), /Invalid/);
  assert.deepEqual(validateSessionContexts(undefined), {});
  assert.deepEqual(validateSessionBookmarks(undefined), {});
  assert.throws(() => validateSessionContexts({ '/session': [{ id: 'x', kind: 'unknown', text: 'bad' }] }), /Invalid/);
  assert.throws(() => validateSessionBookmarks({ '/session': [{ id: 'x', source: 'x', kind: 'code', label: 'x', updated: -1 }] }), /Invalid/);
});
test('native branch projection displays original history across compaction and context edits', () => {
  const manager = SessionManager.inMemory('/workspace');
  const initial = manager.appendMessage({ role: 'user', content: 'Original first prompt', timestamp: 1 });
  manager.appendMessage({ role: 'user', content: 'Abandoned branch', timestamp: 2 });
  manager.branch(initial);
  const current = manager.appendMessage({ role: 'user', content: 'Current branch', timestamp: 3 });
  manager.appendCompaction('Earlier context summarized', current, 10000);
  manager.appendContextEdit(current, { content: 'Model-only replacement' });
  const state = { sessionId: manager.getSessionId() };
  const messages = historyMessages('/workspace', state, manager.getEntries(), manager.getLeafId());
  const visible = messages.filter(m => m.role === 'user').map(m => m.content);
  assert.deepEqual(visible, ['Original first prompt', 'Current branch']);
  assert(messages.some(m => m.role === 'compactionSummary'));
  assert(manager.buildSessionContext().messages.some(m => m.role === 'user' && m.content === 'Model-only replacement'));
  assert.deepEqual(historyMessages('/workspace', state, manager.getEntries(), null), []);
});
