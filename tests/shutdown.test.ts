import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('shutdown interrupts a live Codex turn and closes the persistent app-server client', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  const state = (await app.agent.open({ cwd: fixture.cwd })).state!;
  await app.agent.command(state.sessionId, { type: 'prompt', message: 'slow' });
  for (let i = 0; i < 100 && !app.agent.view.transcript.busy; i++) await new Promise(done => setTimeout(done, 10));
  assert(app.agent.view.transcript.busy);
  await app.close();
  assert(fixture.requests.some(request => request.method === 'turn/interrupt'));
  await fixture.close();
  t.after(async () => {});
});
