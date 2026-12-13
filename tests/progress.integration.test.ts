import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('long-run progress works without hooks, and never requests a checklist for a short or already planned run', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const wait = async (condition: () => boolean) => {
    for (let i = 0; i < 100 && !condition(); ++i) await new Promise(resolve => setTimeout(resolve, 10));
    assert(condition());
  };
  const turn = async (message: string, finishes = false) => {
    const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
    await app.agent.command(id, { type: 'prompt', message });
    await wait(() => app.agent.view.transcript.messages.some(message => message.role === 'assistant'));
    if (finishes) await wait(() => !app.agent.view.transcript.busy);
    return id;
  };
  const finish = async () => {
    fixture.releaseThoughts();
    await wait(() => !app.agent.view.transcript.busy);
  };
  await turn('short-progress-checklist');
  await finish();
  assert.deepEqual(fixture.codex.progressInjections, []);
  await turn('long-progress-already-planned');
  assert.match(JSON.stringify(app.agent.view.transcript.messages), /Existing plan step/);
  await finish();
  assert.deepEqual(fixture.codex.progressInjections, []);
  await turn('long-progress-ending', true);
  assert.deepEqual(fixture.codex.progressInjections, []);
  const id = await turn('long-progress-checklist');
  await wait(() => fixture.codex.progressInjections.length > 0);
  assert.deepEqual(fixture.codex.progressInjections, [id]);
  assert.match(JSON.stringify(app.agent.view.transcript.messages), /Review the diff/);
  assert(!JSON.stringify(app.agent.view.transcript.messages).includes('Canvas progress checkpoint'));
  assert.equal(fixture.requests.filter(({ method }) => method === 'turn/start').length, 4);
  assert(!fixture.requests.some(({ method }) => method === 'turn/steer' || method.startsWith('hooks/')));
  await finish();

  // The common upgrade case: reopen a chat created without the plan tool.
  const cold = fixture.codex.seedHistory(fixture.cwd, 1);
  await app.agent.open({ path: cold.path });
  await app.agent.command(cold.path, { type: 'prompt', message: 'long-progress-checklist' });
  await wait(() => fixture.codex.progressInjections.length === 2);
  assert.deepEqual(fixture.codex.progressInjections, [id, cold.id]);
  assert.match(JSON.stringify(app.agent.view.transcript.messages), /Review the diff/);
  await finish();
});
