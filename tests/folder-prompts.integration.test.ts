import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { UNSORTED } from '../folders.ts';
import { createFixture } from './fixture.ts';

test('folder instructions follow the root in native configuration, snapshot exact original chain, and do not leak across chats', async t => {
  const fixture = await createFixture();
  const start = () => createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  let app = await start();
  t.after(async () => { await app.close(); await fixture.close(); });
  const legacy = fixture.codex.seedHistory(fixture.cwd, 1);
  const delivered = fixture.codex.seedHistory(fixture.cwd, 1);
  await app.metadata.update(meta => ({
    ...meta,
    groups: [...meta.groups,
      { id: 'child', name: 'Child', collapsed: false, parentId: 'parent', cwd: fixture.cwd },
      { id: 'parent', name: 'Parent', collapsed: false, parentId: 'root' },
      { id: 'root', name: 'Root', collapsed: false },
      { id: 'sibling', name: 'Sibling', collapsed: false, parentId: 'root' },
    ],
    folderPrompts: { root: 'Use the root defaults.', parent: 'Use the parent defaults.\nKeep the tests.', child: 'Use the child defaults.', sibling: 'Never include the sibling.', [UNSORTED]: 'Unsorted only.' },
    sessionGroups: { ...meta.sessionGroups, [legacy.path]: 'child', [delivered.path]: 'child' },
    folderPromptSessions: [delivered.id],
  }));
  const one = (await app.agent.open({ folderId: 'child' })).state!.sessionId;
  const original = fixture.codex.configuredInstructions.get(one)!;
  assert.match(original, /user-level instructions/);
  assert(original.indexOf('Session guidance.') < original.indexOf('Folder session prompts'));
  assert.deepEqual(JSON.parse(original.slice(original.lastIndexOf('\n\n') + 2)), [
    { folder: 'Root', prompt: 'Use the root defaults.' },
    { folder: 'Parent', prompt: 'Use the parent defaults.\nKeep the tests.' },
    { folder: 'Child', prompt: 'Use the child defaults.' },
  ]);
  assert(!original.includes('Never include the sibling.'));
  async function send(id: string, message: string) {
    await app.agent.command(id, { type: 'prompt', message });
    for (let i = 0; i < 200 && app.agent.view.transcript.busy; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(app.agent.view.transcript.busy, false);
  }
  await send(one, 'Actual opening question.');
  assert(!JSON.stringify(app.agent.view.transcript.messages).includes('Use the root defaults.'));
  await app.metadata.update(meta => ({ ...meta,
    folderPrompts: { ...meta.folderPrompts, child: 'New folder prompt.' },
    sessionGroups: { ...meta.sessionGroups, [one]: 'sibling' }
  }));
  await send(one, 'Follow-up question.');
  await app.close();
  fixture.codex.configuredInstructions.clear();
  app = await start();
  await app.agent.open({ path: one });
  await send(one, 'After reopening.');
  assert.equal(fixture.codex.configuredInstructions.get(one), original);
  await app.agent.open({ path: legacy.path });
  await send(legacy.path, 'An imported chat must not get retroactive folder instructions.');
  assert(!fixture.codex.configuredInstructions.get(legacy.id)!.includes('Folder session prompts'));
  await app.agent.open({ path: delivered.path });
  assert.match(fixture.codex.configuredInstructions.get(delivered.id)!, /New folder prompt/);

  const two = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  assert.match(fixture.codex.configuredInstructions.get(two)!, /Unsorted only/);
  assert(!fixture.codex.configuredInstructions.get(two)!.includes('Use the child defaults.'));
  assert.deepEqual(fixture.codex.folderPromptInjections, []);
  assert.deepEqual(fixture.codex.rootPromptInjections, []);
});

test('a goal started in an empty chat has root then folder instructions before Codex can work', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  await app.metadata.update(meta => ({ ...meta, folderPrompts: { [UNSORTED]: 'Use the local fixtures.' } }));
  const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  const request = fixture.codex.request.bind(fixture.codex);
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'thread/goal/set') {
      const instructions = fixture.codex.configuredInstructions.get(id)!;
      assert(instructions.indexOf('Session guidance.') < instructions.indexOf('Use the local fixtures.'));
    }
    return request<T>(method, params);
  };
  await app.agent.command(id, { type: 'goal', action: 'set', objective: 'Finish the fixture.' });
  assert.equal(fixture.codex.folderPromptInjections.length, 0);
});
