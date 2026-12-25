import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { UNSORTED, dropFolder, folderAncestors, orderedFolders, orderedSessions, placeSession, relocateFolder, removeFolder } from '../folders.ts';
import { MetadataStore, validatePreferences } from '../server/sessions.ts';
import type { Folder } from '../shared.ts';
const preferences = { groups: [] as Folder[], sessionGroups: {}, sidebarCollapsed: false, ungroupedCollapsed: false };
const groups: Folder[] = [{ id: 'a', name: 'A', collapsed: false }, { id: 'b', name: 'B', collapsed: false }, { id: 'c', name: 'C', collapsed: false, parentId: 'a' }, { id: UNSORTED, name: 'Unsorted', collapsed: false }];

test('folder reordering, nesting, top-level moves and removal retain descendants', () => {
  assert.deepEqual(orderedFolders(groups).map(f => f.id), ['a', 'c', 'b', UNSORTED]);
  assert.deepEqual(orderedFolders(dropFolder(groups, 'b', 'a', 'before')).map(f => f.id), ['b', 'a', 'c', UNSORTED]);
  const nested = dropFolder(groups, 'b', 'c', 'inside');
  assert.equal(nested.find(f => f.id === 'b')!.parentId, 'c');
  assert.deepEqual(folderAncestors(nested, 'b'), ['c', 'a']);
  assert.equal(dropFolder(nested, 'a', 'b', 'inside'), nested, 'A parent cannot move into its descendant.');
  assert.equal(dropFolder(nested, 'a', 'a', 'before'), nested);
  assert.equal(relocateFolder(nested, 'a', 'unknown'), nested);
  const removed = removeFolder(nested, 'c');
  assert.equal(removed.find(f => f.id === 'b')!.parentId, 'a');
  assert(!removed.some(f => f.id === 'c'));
  assert.deepEqual(orderedFolders(removeFolder(groups, 'a')).map(f => f.id), ['c', 'b', UNSORTED], 'Promoted children keep the removed parent’s sibling position.');
  assert.equal(removeFolder(groups, 'missing'), groups);
  assert.equal(removeFolder(nested, UNSORTED), nested, 'The automatic destination cannot disappear.');
  assert.equal(relocateFolder(nested, 'b').find(f => f.id === 'b')!.parentId, undefined);
  assert.equal(dropFolder(groups, UNSORTED, 'a', 'before')[0].id, UNSORTED, 'Unsorted is a real, reorderable folder.');
});

test('placing a folder beside a nested target adopts its parent without losing children', () => {
  const tree = [...groups, { id: 'd', name: 'D', collapsed: false, parentId: 'b' }];
  for (const position of ['before', 'after'] as const) {
    const moved = dropFolder(tree, 'b', 'c', position);
    assert.deepEqual(orderedFolders(moved, 'a').map(folder => folder.id), position === 'before' ? ['b', 'd', 'c'] : ['c', 'b', 'd']);
    assert.equal(moved.find(folder => folder.id === 'b')?.parentId, 'a');
    assert.equal(moved.find(folder => folder.id === 'd')?.parentId, 'b');
    assert.equal(dropFolder(tree, 'b', 'd', position), tree);
    assert.equal(dropFolder(tree, UNSORTED, 'c', position), tree);
  }
  assert.equal(dropFolder(tree, UNSORTED, 'a', 'inside'), tree);
});

test('session order preserves unarranged chats and other folders', () => {
  const sessions = [
    { path: 'a', created: '2026-12-09', modified: '2026-12-13' },
    { path: 'b', created: '2026-12-10', modified: '2026-12-12' },
    { path: 'c', created: '2026-12-10', modified: '2026-12-11' },
    { path: 'recent', created: '2026-12-11', modified: '2026-12-11' },
  ];
  assert.deepEqual(orderedSessions(sessions, undefined).map(row => row.path), ['recent', 'b', 'c', 'a']);
  assert.deepEqual(orderedSessions([...sessions].reverse(), undefined).map(row => row.path), ['recent', 'b', 'c', 'a']);
  assert.deepEqual(orderedSessions(sessions, ['c', 'a', 'b']).map(row => row.path), ['recent', 'c', 'a', 'b']);
  assert.deepEqual(placeSession(['other', 'c', 'a', 'b'], ['recent', 'c', 'a', 'b'], 'a', 'b', 'after'), ['other', 'recent', 'c', 'b', 'a']);
  assert.equal(placeSession([], ['a', 'b'], 'a', 'b', 'before'), undefined);
  assert.deepEqual(validatePreferences({ ...preferences, sessionOrder: ['a', 'a', 'b'] }).sessionOrder, ['a', 'b']);
  assert.throws(() => validatePreferences({ ...preferences, sessionOrder: [42] }), /chat order/);
});

test('folder hierarchy validation rejects cycles, missing parents and invalid values', () => {
  assert.equal(validatePreferences(preferences).groups[0].id, UNSORTED);
  assert.throws(() => validatePreferences({ ...preferences, groups: [{ ...groups[0], parentId: 'missing' }] }), /hierarchy/);
  assert.throws(() => validatePreferences({ ...preferences, groups: [{ ...groups[0], parentId: 'a' }] }), /hierarchy/);
  assert.throws(() => validatePreferences({ ...preferences, groups: [{ ...groups[0], parentId: 'b' }, { ...groups[1], parentId: 'a' }] }), /hierarchy/);
  assert.throws(() => validatePreferences({ ...preferences, groups: [{ ...groups[0], parentId: null }] }), /Invalid/);
  assert.equal(validatePreferences({ ...preferences, sidebarWidth: 318 }).sidebarWidth, 318);
  assert.throws(() => validatePreferences({ ...preferences, sidebarWidth: 200 }), /sidebar width/);
  assert.throws(() => validatePreferences({ ...preferences, sidebarWidth: Number.NaN }), /sidebar width/);
});

test('legacy v1 Unfiled collapse/assignments migrate without changing storage keys; hierarchy and receipts persist', async t => {
  await mkdir(resolve('.cache'), { recursive: true });
  const directory = await mkdtemp(resolve('.cache/folders-')); t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const path = join(directory, 'ui.json');
  await writeFile(path, JSON.stringify({ ...preferences, version: 1, sessionDirs: ['/native'], groups: [groups[0]], sessionGroups: { '/chat': 'a' }, ungroupedCollapsed: true }));
  const store = new MetadataStore(path); await store.load();
  assert.equal(store.get().groups.find(f => f.id === UNSORTED)!.collapsed, true);
  assert.equal(store.get().sessionGroups['/chat'], 'a');
  await store.update(m => ({ ...m, groups: [...m.groups, { id: 'nested', name: 'Nested', collapsed: false, parentId: 'a' }], sessionActivity: { '/chat': { completed: 200, read: 100 } }, sidebarWidth: 332 }));
  const loaded = new MetadataStore(path); await loaded.load();
  assert.deepEqual(loaded.get(), store.get());
  assert.equal(loaded.get().version, 1);
  assert.equal(loaded.get().groups.find(f => f.id === 'nested')!.parentId, 'a');
  assert.equal(loaded.get().sidebarWidth, 332);
  assert.equal(JSON.parse(await readFile(path, 'utf8')).ungroupedCollapsed, true);
});

test('folder directories are canonical for whole subtrees, even with legacy overrides', async t => {
  const tree: Folder[] = [
    { id: 'grandchild', name: 'Grandchild', collapsed: false, parentId: 'child', cwd: '/old/grandchild' },
    { id: 'destination', name: 'Destination', collapsed: false, cwd: '/destination' },
    { id: 'child', name: 'Child', collapsed: false, parentId: 'source', cwd: '/old/child' },
    { id: 'source', name: 'Source', collapsed: false, cwd: '/source' },
    { id: 'home', name: 'Home', collapsed: false },
  ];
  const dirs = (folders: Folder[]) => Object.fromEntries(folders.filter(f => f.id !== UNSORTED).map(f => [f.id, f.cwd]));
  const canonical = validatePreferences({ ...preferences, groups: tree }).groups;
  assert.deepEqual(dirs(canonical), {
    grandchild: '/source', destination: '/destination', child: '/source', source: '/source', home: undefined,
  });
  const moved = dropFolder(canonical, 'source', 'destination', 'inside');
  for (const id of ['child', 'grandchild', 'source']) assert.equal(dirs(moved)[id], '/destination');
  const promoted = relocateFolder(moved, 'source');
  for (const id of ['child', 'grandchild', 'source']) assert.equal(dirs(promoted)[id], '/destination');
  const home = dropFolder(promoted, 'source', 'home', 'inside');
  for (const id of ['child', 'grandchild', 'source']) assert.equal(dirs(home)[id], undefined);
  const homePromoted = removeFolder(home, 'home');
  for (const id of ['child', 'grandchild', 'source']) assert.equal(dirs(homePromoted)[id], undefined);
  assert.equal(tree.find(f => f.id === 'child')?.cwd, '/old/child', 'Input is not mutated.');

  const directory = await mkdtemp(resolve('.cache/folders-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'ui.json');
  await writeFile(path, JSON.stringify({ ...preferences, version: 1, sessionDirs: [], groups: tree }));
  const store = new MetadataStore(path);
  await store.load();
  assert.deepEqual(dirs(store.get().groups), dirs(canonical));
  await store.update(m => ({ ...m, groups: m.groups.map(f => f.id === 'source' ? { ...f, cwd: '/new' } : f) }));
  const reopened = new MetadataStore(path);
  await reopened.load();
  for (const id of ['child', 'grandchild', 'source']) assert.equal(dirs(reopened.get().groups)[id], '/new');
});
