import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('a steer applies selected model and effort to the active and future turns', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { fixture.releaseThoughts(); await app.close(); await fixture.close(); });
  const opened = await app.agent.open({ cwd: fixture.cwd });
  const id = opened.state!.sessionId;
  await app.agent.command(id, { type: 'prompt', message: 'thinking-live' });
  for (let i = 0; !app.agent.view.transcript.busy && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(app.agent.view.transcript.busy, true);
  await app.agent.command(id, { type: 'set_model', provider: 'openai', modelId: 'fixture-text' });
  await app.agent.command(id, { type: 'set_thinking_level', level: 'low' });
  await app.agent.command(id, { type: 'prompt', message: 'Use the new settings', streamingBehavior: 'steer' });
  assert.deepEqual(fixture.codex.steeredSettings.at(-1), { model: 'fixture-text', effort: 'low' });
  const methods = fixture.requests.map(request => request.method);
  assert(methods.lastIndexOf('thread/settings/update') < methods.lastIndexOf('turn/settings/update'));
  assert(methods.lastIndexOf('turn/settings/update') < methods.lastIndexOf('turn/steer'));
  assert.equal(app.agent.view.state?.model?.id, 'fixture-text');
  assert.equal(app.agent.view.state?.thinkingLevel, 'low');
  fixture.releaseThoughts();
  for (let i = 0; app.agent.view.transcript.busy && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(app.agent.view.transcript.busy, false);
  await app.agent.open({ cwd: fixture.cwd });
  await app.agent.open({ path: id });
  assert.equal(app.agent.view.state?.model?.id, 'fixture-text');
  assert.equal(app.agent.view.state?.thinkingLevel, 'low');
});

test('a failed active-turn update does not send the steer', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { fixture.releaseThoughts(); await app.close(); await fixture.close(); });
  const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await app.agent.command(id, { type: 'prompt', message: 'thinking-live' });
  for (let i = 0; !app.agent.view.transcript.busy && i < 100; i++) await new Promise(resolve => setTimeout(resolve, 10));
  await app.agent.command(id, { type: 'set_thinking_level', level: 'low' });
  fixture.codex.rejectTurnSettings = true;
  await assert.rejects(app.agent.command(id, { type: 'prompt', message: 'do not send', streamingBehavior: 'steer' }), /settings could be applied/);
  assert(!fixture.requests.some(request => request.method === 'turn/steer'));
  assert.equal(app.agent.view.state?.thinkingLevel, 'low');
});
