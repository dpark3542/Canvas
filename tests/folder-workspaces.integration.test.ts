import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { UNSORTED } from '../folders.ts';
import { createFixture } from './fixture.ts';

test('a workspace change waits for running work, then a cold chat resumes in its folder', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { fixture.releaseThoughts(); await app.close(); await fixture.close(); });
  const { state } = await app.agent.open({ cwd: fixture.cwd });
  const id = state!.sessionId;
  const groups = [...app.metadata.get().groups, { id: 'project', name: 'Project', collapsed: false, cwd: fixture.otherCwd }];
  const move = { ...app.metadata.get(), groups, sessionGroups: { [id]: 'project' } };
  await app.agent.command(id, { type: 'prompt', message: 'slow' });
  await assert.rejects(() => app.agent.savePreferences(move), /Finish the current turn/);
  assert.equal(app.agent.view.cwd, fixture.cwd);
  assert.deepEqual(app.metadata.get().sessionGroups, {});
  await app.agent.command(id, { type: 'abort' });

  const cold = fixture.codex.seedHistory(fixture.cwd, 1);
  await app.agent.savePreferences({ ...app.metadata.get(), groups, sessionGroups: { [cold.path]: 'project' } });
  const resumes = () => fixture.requests.filter(item => item.method === 'thread/resume')
    .map(item => item.params as { threadId: string; cwd?: string });
  assert(!resumes().some(item => item.threadId === cold.id));
  await app.agent.open({ path: cold.path });
  assert.equal(app.agent.view.cwd, fixture.otherCwd);
  assert.equal(app.agent.view.state?.sessionId, cold.id);
  assert(resumes().some(item => item.threadId === cold.id && item.cwd === fixture.otherCwd));
  await app.agent.savePreferences({ ...app.metadata.get(), groups: groups.filter(g => g.id !== 'project'), sessionGroups: { [cold.path]: UNSORTED } });
  assert.equal(app.agent.view.cwd, fixture.cwd);
  assert.equal(app.agent.view.state?.sessionId, cold.id);
  assert(!fixture.requests.some(item => item.method === 'thread/fork'));
});
