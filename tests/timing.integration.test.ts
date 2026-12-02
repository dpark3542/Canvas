import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('native tool lifecycle timestamps survive live projection and resume', { timeout: 30_000 }, async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const wait = async (predicate: () => boolean) => {
    const end = Date.now() + 10_000;
    while (!predicate()) {
      if (Date.now() > end) assert.fail('operation did not settle');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  const state = (await app.agent.open({ cwd: fixture.cwd })).state!;
  await app.agent.command(state.sessionId, { type: 'prompt', message: 'use-tool' });
  await wait(() => !app.agent.view.transcript.busy);
  const path = app.agent.view.state!.sessionFile!;
  const live = Object.values(app.agent.view.transcript.tools).find(tool => tool.toolName === 'bash')!;
  assert.equal(typeof live.startedAtMs, 'number');
  assert.equal(typeof live.completedAtMs, 'number');
  assert(live.completedAtMs! >= live.startedAtMs!);

  await app.agent.open({ cwd: fixture.otherCwd });
  await app.agent.open({ path });
  const restored = Object.values(app.agent.view.transcript.tools).find(tool => tool.toolName === 'bash')!;
  assert.equal(restored.startedAtMs, live.startedAtMs);
  assert.equal(restored.completedAtMs, live.completedAtMs);
});
