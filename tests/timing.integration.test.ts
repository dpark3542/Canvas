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

test('native idle reconciliation survives missing terminal and idle notifications', { timeout: 35_000 }, async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const wait = async (predicate: () => boolean, timeout = 5000) => {
    const deadline = Date.now() + timeout;
    while (!predicate()) {
      if (Date.now() > deadline) assert.fail('operation did not settle');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const state = (await app.agent.open({ cwd: fixture.cwd })).state!;
  await app.agent.command(state.sessionId, { type: 'prompt', message: 'no-tool-held' });
  await wait(() => fixture.requests.some(request => request.method === 'thread/read'));
  assert(app.agent.snapshot().transcript.busy, 'A genuine tool-free active turn must not be stopped.');
  assert(Date.now() - app.agent.snapshot().transcript.runStartedAt! >= 65_000);
  await new Promise(resolve => setTimeout(resolve, 100));
  fixture.codex.interruptWithoutCompletionEvent(true);
  await wait(() => !app.agent.snapshot().transcript.busy, 20_000);
  assert(app.agent.snapshot().transcript.messages.some(message => message.role === 'assistant' && message.stopReason === 'aborted'));
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 0);
});


test('terminal admission and later native turns cannot inherit an old stop request', { timeout: 30_000 }, async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const wait = async (predicate: () => boolean) => {
    const deadline = Date.now() + 5000;
    while (!predicate()) {
      if (Date.now() > deadline) assert.fail('operation did not settle');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
  const state = (await app.agent.open({ cwd: fixture.cwd })).state!;
  await app.agent.command(state.sessionId, { type: 'prompt', message: 'interrupted-on-admission' });
  await wait(() => !app.agent.snapshot().transcript.busy);
  assert(app.agent.snapshot().transcript.messages.some(message => message.role === 'assistant' && message.stopReason === 'aborted'));
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 0);

  await app.agent.command(state.sessionId, { type: 'prompt', message: 'no-tool-held' });
  await wait(() => app.agent.snapshot().transcript.busy);
  await new Promise(resolve => setTimeout(resolve, 25));
  await app.agent.command(state.sessionId, { type: 'abort' });
  await wait(() => !app.agent.snapshot().transcript.busy);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 1);

  fixture.codex.startOutsideCanvas(state.sessionId, 'no-tool-held');
  await wait(() => app.agent.snapshot().transcript.busy);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert(app.agent.snapshot().transcript.busy);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 1, 'An old stop must not cancel a later native turn.');
  fixture.releaseThoughts();
  await wait(() => !app.agent.snapshot().transcript.busy);
});
