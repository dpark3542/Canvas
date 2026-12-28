import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { CodexRpcError } from '../server/codex.ts';
import { controlCommand, createCanvasServer } from '../server/index.ts';
import { goalSlashCommand, suppressGoalNotification } from '../goals.ts';
import { createFixture } from './fixture.ts';

test('parses goal actions without intercepting unrelated slash commands', () => {
  assert.equal(goalSlashCommand('/goalkeeper'), undefined);
  assert.deepEqual(goalSlashCommand('/goal'), { action:'show' });
  assert.deepEqual(goalSlashCommand('/goal pause'), { action:'pause' });
  assert.deepEqual(goalSlashCommand('/goal retry'), { action:'retry' });
  assert.deepEqual(controlCommand({ type:'goal', action:'retry' }), { type:'goal', action:'retry' });
  assert.deepEqual(goalSlashCommand('/goal Finish the task\nKeep the tests.'), { action:'set', objective:'Finish the task\nKeep the tests.' });
  assert.throws(() => controlCommand({ type:'goal', action:'set', objective:' '.repeat(10) }), /Missing goal objective/);
  assert.throws(() => controlCommand({ type:'goal', action:'set', objective:'x'.repeat(4_001) }), /at most/);
  assert.throws(() => controlCommand({ type:'goal', action:'complete' }), /Unsupported goal action/);
});

test('uses native per-thread goals and updates the current view only', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port:0, cwd:fixture.cwd, dataDir:join(fixture.root, 'ui'), codex:fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const id = (await app.agent.open({ cwd:fixture.cwd })).state!.sessionId;
  assert.equal(app.agent.snapshot().goal, null);
  await app.agent.command(id, { type:'goal', action:'set', objective:'Finish build' });
  assert.equal(app.agent.snapshot().goal?.status, 'active');
  assert.deepEqual(fixture.requests.find(r => r.method === 'thread/goal/set')?.params, { threadId:id, origin:'user', objective:'Finish build' });

  const other = (await app.agent.open({ cwd:fixture.otherCwd })).state!.sessionId;
  assert.notEqual(other, id);
  assert.equal(app.agent.snapshot().goal, null);
  await assert.rejects(() => app.agent.command(id, { type:'goal', action:'pause' }), /active conversation changed/);

  await app.agent.open({ path:id });
  assert.equal(app.agent.snapshot().goal?.objective, 'Finish build');
  await app.agent.command(id, { type:'goal', action:'pause' });
  await app.agent.command(id, { type:'goal', action:'set', objective:'Finish and verify build' });
  assert.equal(app.agent.snapshot().goal?.status, 'paused', 'Edit should preserve the current goal status');
  await app.agent.command(id, { type:'goal', action:'resume' });
  assert.equal(app.agent.snapshot().goal?.status, 'active');
  await app.agent.command(id, { type:'goal', action:'clear' });
  assert.equal(app.agent.snapshot().goal, null);
  assert.equal(fixture.requests.some(r=>r.method === 'turn/start'), false, 'Canvas should not start a second turn for a goal');
});

test('goal notifications are eligible only with no goal, paused, or complete', () => {
  for (const status of [undefined, 'paused', 'complete'] as const) assert.equal(suppressGoalNotification(status), false);
  for (const status of ['active', 'blocked', 'usageLimited', 'budgetLimited'] as const) assert.equal(suppressGoalNotification(status), true);
});

test('retry reactivates only a completed native goal, without changing its objective or accounting', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port:0, cwd:fixture.cwd, dataDir:join(fixture.root, 'ui'), codex:fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const id = (await app.agent.open({ cwd:fixture.cwd })).state!.sessionId;
  await assert.rejects(() => app.agent.command(id, { type:'goal', action:'retry' }), /completed goal/);
  await app.agent.command(id, { type:'goal', action:'set', objective:'Verify all tests' });
  await assert.rejects(() => app.agent.command(id, { type:'goal', action:'retry' }), /completed goal/);
  await fixture.codex.request('thread/goal/set', { threadId:id, origin:'user', status:'complete' });
  const done = app.agent.snapshot().goal!;
  assert.equal(done.status, 'complete');
  const start = fixture.requests.length;
  await app.agent.command(id, { type:'goal', action:'retry' });
  const retried = app.agent.snapshot().goal!;
  assert.deepEqual(fixture.requests.slice(start).filter(r => r.method === 'thread/goal/set').map(r => r.params), [
    { threadId:id, origin:'user', status:'active' },
  ]);
  assert.deepEqual({ ...retried, updatedAt:done.updatedAt }, { ...done, status:'active' });
  await assert.rejects(() => app.agent.command(id, { type:'goal', action:'retry' }), /completed goal/);
  assert(!fixture.requests.slice(start).some(r => ['thread/goal/clear','turn/start'].includes(r.method)));
});


test('goal hydration distinguishes a failed native read from no goal and retries without changing it', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port:0, cwd:fixture.cwd, dataDir:join(fixture.root, 'ui'), codex:fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const id = (await app.agent.open({ cwd:fixture.cwd })).state!.sessionId;
  await app.agent.command(id, { type:'goal', action:'set', objective:'Keep this goal' });
  await app.agent.command(id, { type:'goal', action:'pause' });
  const original = app.agent.snapshot().goal;
  const other = (await app.agent.open({ cwd:fixture.otherCwd })).state!.sessionId;
  const request = fixture.codex.request.bind(fixture.codex);
  let failure: Error | undefined = new CodexRpcError('Invalid params', -32602);
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (failure && method === 'thread/goal/get' && (params as { threadId: string }).threadId === id) throw failure;
    return request<T>(method, params);
  };
  await app.agent.open({ path:id });
  assert.equal(app.agent.snapshot().state?.sessionId, id);
  assert.equal(app.agent.snapshot().goalUnavailable, true);
  assert.notEqual(app.agent.snapshot().goal, null, 'A failed read must not mean a confirmed absent goal');
  assert.equal(app.agent.idleForUpdate(), false);
  await assert.rejects(app.agent.command(id, { type:'goal', action:'set', objective:'Overwrite?' }), /unavailable/i);
  assert.deepEqual(await request('thread/goal/get', { threadId:id }), { goal:original });
  failure = undefined;
  for (let i = 0; app.agent.snapshot().goalUnavailable && i < 100; i++) await delay(100);
  assert.deepEqual(app.agent.snapshot().goal, original);
  assert.equal(app.agent.snapshot().goalUnavailable, false);
  assert.equal(fixture.requests.filter(r => r.method === 'thread/goal/set').length, 2);
  await app.agent.open({ path:other });
  failure = new CodexRpcError('Method not found', -32601);
  await app.agent.open({ path:id });
  assert.equal(app.agent.snapshot().goal, null, 'Older Codex versions still open normally');
  assert.equal(app.agent.snapshot().goalUnavailable, false);
});
