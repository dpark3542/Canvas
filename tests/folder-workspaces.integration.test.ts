import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { UNSORTED } from '../folders.ts';
import { createFixture } from './fixture.ts';

test('a folder directory only applies at chat creation, not to active, moved, or cold chats', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.otherCwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { fixture.releaseThoughts(); await app.close(); await fixture.close(); });
  const changed = join(fixture.cwd, 'changed');
  await mkdir(changed);
  const preferences = app.metadata.get();
  await app.agent.savePreferences({ ...preferences, groups: [
    ...preferences.groups.map(folder => folder.id === UNSORTED ? { ...folder, name: 'Renamed', parentId: 'project' } : folder),
    { id: 'project', name: 'Project', collapsed: false, cwd: fixture.otherCwd },
  ] });
  assert.deepEqual(app.metadata.get().groups.find(folder => folder.id === UNSORTED), {
    id: UNSORTED, name: 'Unsorted', collapsed: false,
  });
  const { state } = await app.agent.open({ folderId: 'project' });
  const id = state!.sessionId;
  await app.agent.command(id, { type: 'prompt', message: 'slow' });
  await app.agent.savePreferences({ ...app.metadata.get(), groups: app.metadata.get().groups.map(folder =>
    folder.id === 'project' ? { ...folder, cwd: '~/changed' } : folder),
  });
  assert.equal(app.agent.view.cwd, fixture.otherCwd);
  assert.equal(app.agent.view.transcript.busy, true);
  const next = (await app.agent.open({ folderId: 'project' })).state!.sessionId;
  assert.notEqual(next, id);
  assert.equal(app.agent.view.cwd, changed);
  await app.agent.open({ path: id });
  assert.equal(app.agent.view.cwd, fixture.otherCwd);
  await app.agent.command(id, { type: 'abort' });

  const cold = fixture.codex.seedHistory(fixture.otherCwd, 1);
  await app.agent.savePreferences({ ...app.metadata.get(), sessionGroups: {
    ...app.metadata.get().sessionGroups, [id]: UNSORTED, [cold.path]: 'project',
  } });
  assert.equal(app.agent.view.cwd, fixture.otherCwd);
  assert.equal((await app.sessions.requireKnown(cold.path)).cwd, fixture.otherCwd);
  await app.agent.open({ path: cold.path });
  assert.equal(app.agent.view.cwd, fixture.otherCwd);
  assert(fixture.requests.some(request => request.method === 'thread/resume' &&
    (request.params as { threadId: string; cwd?: string }).threadId === cold.id &&
    !Object.hasOwn(request.params as object, 'cwd')));
  await app.agent.open({ folderId: UNSORTED, cwd: fixture.otherCwd });
  assert.equal(app.agent.view.cwd, fixture.cwd);
  assert(!fixture.requests.some(request => request.method === 'thread/settings/update' &&
    Object.hasOwn(request.params as object, 'cwd')));
});

test('reparenting and changing a directory affect new descendant chats only', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { fixture.releaseThoughts(); await app.close(); await fixture.close(); });
  const changed = join(fixture.cwd, 'changed');
  await mkdir(changed);
  await app.agent.savePreferences({ ...app.metadata.get(), groups: [
    ...app.metadata.get().groups,
    { id: 'grandchild', name: 'Grandchild', collapsed: false, parentId: 'child' },
    { id: 'child', name: 'Child', collapsed: false, cwd: fixture.otherCwd },
    { id: 'parent', name: 'Parent', collapsed: false, cwd: fixture.cwd },
  ] });
  const old = (await app.agent.open({ folderId: 'grandchild' })).state!.sessionId;
  assert.equal(app.agent.view.cwd, fixture.otherCwd);
  await app.agent.savePreferences({ ...app.metadata.get(), groups: app.metadata.get().groups.map(folder =>
    folder.id === 'child' ? { ...folder, parentId: 'parent' } : folder) });
  for (const id of ['child', 'grandchild']) assert.equal(app.metadata.get().groups.find(folder => folder.id === id)?.cwd, fixture.cwd);
  assert.equal(app.agent.view.cwd, fixture.otherCwd);
  await app.agent.savePreferences({ ...app.metadata.get(), groups: app.metadata.get().groups.map(folder =>
    folder.id === 'parent' ? { ...folder, cwd: '~/changed' } : folder) });
  for (const id of ['parent', 'child', 'grandchild']) assert.equal(app.metadata.get().groups.find(folder => folder.id === id)?.cwd, changed);
  assert.equal(app.agent.view.cwd, fixture.otherCwd);
  const fresh = (await app.agent.open({ folderId: 'grandchild' })).state!.sessionId;
  assert.notEqual(fresh, old);
  assert.equal(app.agent.view.cwd, changed);
  await app.agent.open({ path: old });
  assert.equal(app.agent.view.cwd, fixture.otherCwd);
  assert.equal(app.metadata.get().sessionGroups[old], 'grandchild');
  assert.deepEqual(fixture.requests.filter(r => r.method === 'thread/start').map(r => (r.params as {cwd: string}).cwd), [fixture.otherCwd, changed]);
  assert(!fixture.requests.some(r => ['thread/resume', 'thread/settings/update', 'turn/start'].includes(r.method) && Object.hasOwn(r.params as object, 'cwd')));
});
