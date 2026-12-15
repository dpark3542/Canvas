import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { UNSORTED } from '../folders.ts';
import { createFixture } from './fixture.ts';

test('folder prompts follow the root prompt, outermost first, on the first turn only', async t => {
  const fixture = await createFixture();
  const start = () => createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  let app = await start();
  t.after(async () => { await app.close(); await fixture.close(); });
  const legacy = fixture.codex.seedHistory(fixture.cwd, 1);
  await app.metadata.update(meta => ({
    ...meta,
    groups: [...meta.groups,
      { id: 'child', name: 'Child', collapsed: false, parentId: 'parent', cwd: fixture.cwd },
      { id: 'parent', name: 'Parent', collapsed: false, parentId: 'root' },
      { id: 'root', name: 'Root', collapsed: false },
      { id: 'sibling', name: 'Sibling', collapsed: false, parentId: 'root' },
    ],
    folderPrompts: { root: 'Use the root defaults.', parent: 'Use the parent defaults.\nKeep the tests.', child: 'Use the child defaults.', sibling: 'Never include the sibling.', [UNSORTED]: 'Unsorted only.' },
    sessionGroups: { ...meta.sessionGroups, [legacy.path]: 'child' },
  }));
  const one = (await app.agent.open({ folderId: 'child' })).state!.sessionId;
  assert.equal(fixture.codex.folderPromptInjections.length, 0);
  const request = fixture.codex.request.bind(fixture.codex);
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'thread/inject_items' && (params as { threadId: string }).threadId === one && JSON.stringify(params).includes('Canvas folder start prompts')) {
      assert.equal(fixture.codex.rootPromptInjections.filter(p => p.threadId === one).length, 1);
    }
    if (method === 'turn/start' && (params as { threadId: string }).threadId === one) {
      assert.equal(fixture.codex.folderPromptInjections.filter(p => p.threadId === one).length, 1);
      assert(!JSON.stringify(params).includes('Use the root defaults.'));
    }
    return request<T>(method, params);
  };
  async function send(id: string, message: string) {
    await app.agent.command(id, { type: 'prompt', message });
    for (let i = 0; i < 200 && app.agent.view.transcript.busy; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(app.agent.view.transcript.busy, false);
  }
  await send(one, 'Actual opening question.');
  const first = fixture.codex.folderPromptInjections[0];
  const item = first.items[0] as { content: { text: string }[] };
  const raw = item.content[0].text;
  assert.match(raw, /user-level instructions/);
  assert.deepEqual(JSON.parse(raw.split('\n\n')[1]), [
    { folder: 'Root', prompt: 'Use the root defaults.' },
    { folder: 'Parent', prompt: 'Use the parent defaults.\nKeep the tests.' },
    { folder: 'Child', prompt: 'Use the child defaults.' },
  ]);
  assert(!JSON.stringify(app.agent.view.transcript.messages).includes('Use the root defaults.'));
  await send(one, 'Follow-up question.');
  await app.close();
  app = await start();
  await app.agent.open({ path: one });
  await send(one, 'After reopening.');
  await app.agent.open({ path: legacy.path });
  await send(legacy.path, 'An existing chat must not get retroactive instructions.');
  assert.equal(fixture.codex.folderPromptInjections.length, 1);

  const two = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await send(two, 'Question from Unsorted.');
  assert.equal(fixture.codex.folderPromptInjections.length, 2);
  const unsorted = fixture.codex.folderPromptInjections.at(-1)!.items[0] as typeof item;
  assert.deepEqual(JSON.parse(unsorted.content[0].text.split('\n\n')[1]), [{ folder: 'Unsorted', prompt: 'Unsorted only.' }]);
});

test('a failed folder injection does not start the first turn without the instructions', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  await app.metadata.update(meta => ({ ...meta, folderPrompts: { [UNSORTED]: 'Wait for me before editing.' } }));
  const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  const request = fixture.codex.request.bind(fixture.codex);
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'thread/inject_items' && JSON.stringify(params).includes('Canvas folder start prompts')) throw new Error('Test injection failure');
    return request<T>(method, params);
  };
  await assert.rejects(() => app.agent.command(id, { type: 'prompt', message: 'Hello.' }), /could not load.*session start prompt/);
  assert(!fixture.requests.some(({ method }) => method === 'turn/start'));
  fixture.codex.request = request;
  await app.agent.command(id, { type: 'prompt', message: 'Hello.' });
  assert.equal(fixture.codex.folderPromptInjections.length, 1);
  assert.equal(fixture.codex.rootPromptInjections.length, 1);
});

test('a goal started in an empty chat receives root then folder before Codex can work', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  await app.metadata.update(meta => ({ ...meta, folderPrompts: { [UNSORTED]: 'Use the local fixtures.' } }));
  const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  const request = fixture.codex.request.bind(fixture.codex);
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'thread/inject_items' && JSON.stringify(params).includes('Canvas folder start prompts')) {
      assert.equal(fixture.codex.rootPromptInjections[0]?.threadId, id);
    }
    if (method === 'thread/goal/set') {
      assert.equal(fixture.codex.rootPromptInjections[0]?.threadId, id);
      assert.equal(fixture.codex.folderPromptInjections[0]?.threadId, id);
    }
    return request<T>(method, params);
  };
  await app.agent.command(id, { type: 'goal', action: 'set', objective: 'Finish the fixture.' });
  assert.equal(fixture.codex.folderPromptInjections.length, 1);
});
