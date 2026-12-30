import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

const supervisorToken = 'a'.repeat(64), launchToken = 'b'.repeat(64);

async function setup(t: TestContext, supervised = true) {
  const fixture = await createFixture();
  let shutdowns = 0;
  const app = await createCanvasServer({
    port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex,
    ...(supervised ? { supervisor: { token: supervisorToken, launchToken, shutdown: () => { ++shutdowns; } } } : {}),
  });
  let closed = false;
  const close = async (reason?: string) => { if (!closed) { closed = true; await app.close(reason); } };
  t.after(async () => { await close(); await fixture.close(); });
  const trusted = { Origin: app.url, 'X-Canvas-Request': '1', 'Content-Type': 'application/json' };
  const post = (path: string, data: unknown, headers: Record<string, string> = {}) => fetch(app.url + path, {
    method: 'POST', headers: { ...trusted, ...headers }, body: JSON.stringify(data),
  });
  const connected = await post('/api/connect', {}, { Authorization: `Bearer ${app.token}` });
  assert.equal(connected.status, 200);
  const Cookie = connected.headers.get('set-cookie')!.split(';', 1)[0];
  return {
    fixture, app, close, Cookie, trusted, post, shutdowns: () => shutdowns,
    control: (action: string) => post('/api/update/drain', { action }, { Authorization: `Bearer ${supervisorToken}` }),
    write: (path: string, data: unknown) => post(path, data, { Cookie }),
  };
}

async function waitFor(predicate: () => boolean) {
  for (let tries = 0; tries < 200; ++tries) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error('Timed out waiting for Canvas to settle.');
}

test('drain is private, locks API mutations, and shuts down only after an idle lock', async t => {
  const { app, fixture, trusted, Cookie, post, write, control, shutdowns } = await setup(t);
  assert.equal(app.token, launchToken);
  assert.equal((await post('/api/update/drain', { action: 'lock' }, { Cookie, Authorization: `Bearer ${launchToken}` })).status, 403);
  assert.equal((await post('/api/update/drain', { action: 'lock' }, { Authorization: `Bearer ${supervisorToken}`, Origin: 'https://example.com' })).status, 403);
  assert.equal((await control('shutdown')).status, 409);
  assert.equal(shutdowns(), 0);
  assert.deepEqual(await (await control('check')).json(), { ready: true });
  assert.deepEqual(await (await control('lock')).json(), { locked: true });
  assert.equal((await control('check')).status, 409);
  assert.equal((await write('/api/new', { cwd: fixture.cwd })).status, 409);
  assert.equal((await write('/api/ui', app.metadata.get())).status, 409);
  assert.equal((await fetch(app.url + '/api/bootstrap', { headers: { ...trusted, Cookie } })).status, 200);
  assert.deepEqual(await (await control('unlock')).json(), { locked: false });
  assert.equal((await write('/api/new', { cwd: fixture.cwd })).status, 200);
  assert.equal((await control('lock')).status, 200);
  assert.deepEqual(await (await control('shutdown')).json(), { locked: true });
  assert.equal(shutdowns(), 1);
  assert.equal((await control('unlock')).status, 409);
});

test('legacy shutdown configuration cannot stop Canvas or override the update toggle', async t => {
  const { app, fixture, post, write, control, shutdowns } = await setup(t);
  const saved = await write('/api/ui', { ...app.metadata.get(), autoShutdownEnabled: true, autoUpdateEnabled: false });
  assert.equal(saved.status, 200);
  assert.equal(Object.hasOwn(await saved.json(), 'autoShutdownEnabled'), false);
  assert.equal((await write('/api/shutdown-hook', { path: '/fixture/scheduled.mjs' })).status, 404);
  const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await app.agent.command(id, { type: 'prompt', message: 'thinking-live' });
  const auth = { Authorization: `Bearer ${supervisorToken}` };
  assert.deepEqual(await (await control('status')).json(), { enabled: false });
  assert.equal((await post('/api/update/drain', { action: 'scheduled-shutdown', hookVersion: 0 }, auth)).ok, false);
  assert.equal((await post('/api/update/drain', { action: 'shutdown', workVersion: 1 }, auth)).status, 409);
  assert.equal(shutdowns(), 0);
  assert.equal(app.agent.view.transcript.busy, true);
});

test('normal Canvas has no supervisor-only drain endpoint', async t => {
  const { control } = await setup(t, false);
  assert.equal((await control('lock')).status, 404);
});

test('a write awaiting its last body chunk is admitted before a drain can lock', async t => {
  const { app, Cookie, trusted, control } = await setup(t);
  const payload = JSON.stringify({ ...app.metadata.get(), sidebarCollapsed: true });
  const admitted = once(app.server, 'request');
  const write = request(app.url + '/api/ui', {
    method: 'POST',
    headers: { ...trusted, Cookie, 'Content-Length': Buffer.byteLength(payload) },
  });
  const reply = once(write, 'response');
  void reply.catch(() => {});
  try {
    write.write(payload.slice(0, 1));
    await admitted;
    assert.equal((await control('lock')).status, 409);
  } finally { write.end(payload.slice(1)); }
  const [response] = await reply;
  response.resume();
  assert.equal(response.statusCode, 200);
  assert.equal(app.metadata.get().sidebarCollapsed, true);
  assert.equal((await control('lock')).status, 200);
});

test('drain waits across a detached turn, queued work and an active goal', async t => {
  const { app, fixture, write, control } = await setup(t);
  const first = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  const command = (sessionId: string, command: unknown) => write('/api/command', { sessionId, command });
  assert.equal((await command(first, { type: 'prompt', message: 'slow primary' })).status, 200);
  assert.equal((await command(first, { type: 'prompt', message: 'slow follow-up', streamingBehavior: 'followUp' })).status, 200);
  const second = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  assert.notEqual(first, second);
  assert.equal(app.agent.view.transcript.busy, false);
  assert.equal((await control('lock')).status, 409);
  let followupStarted = false;
  const stopListening = fixture.codex.onNotification(({ method, params }) => {
    if (method === 'item/started' && params.threadId === first && JSON.stringify(params.item)?.includes('slow follow-up')) followupStarted = true;
  });
  t.after(stopListening);
  fixture.releaseThoughts();
  await waitFor(() => followupStarted);
  assert.equal((await control('lock')).status, 409);
  fixture.releaseThoughts();
  await waitFor(() => app.agent.idleForUpdate());
  assert.equal((await command(second, { type: 'goal', action: 'set', objective: 'Stay active for this test' })).status, 200);
  assert.equal((await control('check')).status, 409);
  assert.equal((await command(second, { type: 'goal', action: 'pause' })).status, 200);
  assert.equal((await control('lock')).status, 200);
});

test('auto-update is on by default and obeys the current setting without restarting', async t => {
  const { app, control, write, Cookie } = await setup(t);
  const boot = await fetch(app.url + '/api/bootstrap', { headers: { Cookie } });
  assert.equal((await boot.json()).autoUpdateAvailable, true);
  assert.deepEqual(await (await control('status')).json(), { enabled: true });
  assert.equal((await write('/api/ui', { ...app.metadata.get(), autoUpdateEnabled: false })).status, 200);
  assert.deepEqual(await (await control('status')).json(), { enabled: false });
  assert.equal((await control('check')).status, 409);
  assert.equal((await control('lock')).status, 409);
  assert.equal((await write('/api/ui', { ...app.metadata.get(), autoUpdateEnabled: true })).status, 200);
  assert.deepEqual(await (await control('status')).json(), { enabled: true });
  assert.equal((await control('lock')).status, 200);
});


test('auto-update cannot stop a native turn even when Canvas no longer tracks the conversation', async t => {
  const { app, fixture, control, shutdowns } = await setup(t);
  const first = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await app.agent.open({ cwd: fixture.otherCwd });
  // The old conversation's browser run has been disposed. A native turn
  // can still begin independently (e.g. a goal/queue continuation).
  fixture.codex.startOutsideCanvas(first, 'no-tool-held');
  assert(app.agent.idleForUpdate(), 'Canvas local bookkeeping alone does not see this native turn.');
  assert.equal((await control('check')).status, 409);
  assert.equal((await control('lock')).status, 409);
  assert.equal(shutdowns(), 0);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 0);
  await delay(50);
  fixture.releaseThoughts();
  await waitFor(() => app.agent.idleForUpdate());
  assert.equal((await control('lock')).status, 200);
  // A native turn starting after the browser lock is still not permission
  // to interrupt it.
  fixture.codex.startOutsideCanvas(first, 'no-tool-held');
  assert.equal((await control('shutdown')).status, 409);
  assert.equal(shutdowns(), 0);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 0);
  await delay(50);
  fixture.releaseThoughts();
  assert.equal((await control('unlock')).status, 200);
});

test('a native shutdown lease revoked during the response cancels the automatic restart', async t => {
  const { app, control, shutdowns } = await setup(t);
  assert.equal((await control('lock')).status, 200);
  const nativeCheck = app.agent.nativeIdleForUpdate.bind(app.agent);
  const leaseCheck = app.agent.nativeUpdateLeaseValid.bind(app.agent);
  let checks = 0;
  app.agent.nativeIdleForUpdate = async () => 123;
  app.agent.nativeUpdateLeaseValid = () => ++checks === 1;
  // The first lease check admits the response; the second models a native
  // turn starting before the response finishes.
  assert.equal((await control('shutdown')).status, 200);
  await delay(30);
  assert.equal(shutdowns(), 0);
  app.agent.nativeIdleForUpdate = nativeCheck;
  app.agent.nativeUpdateLeaseValid = leaseCheck;
  assert.equal((await control('check')).status, 200);
});

test('native sleep-only goal permits draining, journals its deadline, and resumes the same goal after restart', async t => {
  const { app, fixture, control, shutdowns, close } = await setup(t);
  const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await app.agent.command(id, { type: 'goal', action: 'set', objective: 'Continue monitoring' });
  const original = app.agent.view.goal!;
  await app.agent.command(id, { type: 'prompt', message: 'native-update-sleep-held' });
  await waitFor(() => Object.values(app.agent.view.transcript.tools).some(tool => tool.toolName === 'sleep' && tool.running));
  const sleep = Object.values(app.agent.view.transcript.tools).find(tool => tool.toolName === 'sleep')!;
  const deadline = sleep.startedAtMs! + 8_000;
  assert.equal((await control('check')).status, 200);
  assert.equal((await control('lock')).status, 200);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 0);
  assert.equal((await control('shutdown')).status, 200);
  assert.equal(shutdowns(), 1);
  assert.equal(app.agent.view.goal?.status, 'paused');
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 1);
  // Simulate the supervisor replacing the process; native storage stays owned
  // by the same fake app-server while the Canvas agent and journal are new.
  await close('auto-update');
  const restarted = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
  const goal = () => fixture.codex.request<{ goal: typeof original }>('thread/goal/get', { threadId: original.threadId });
  assert.equal((await goal()).goal.status, 'paused');
  await delay(Math.max(0, deadline - Date.now() - 500));
  assert.equal((await goal()).goal.status, 'paused', 'do not resume before the original native wake deadline');
  const until = deadline + 4_000;
  while ((await goal()).goal.status !== 'active' && Date.now() < until) await delay(50);
  const restored = (await goal()).goal;
  assert.equal(restored.status, 'active');
  assert.equal(restored.createdAt, original.createdAt);
  assert.equal(restored.objective, original.objective);
  assert.equal(restored.threadId, original.threadId);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/start').length, 1, 'no replay of the original prompt');
  } finally { await restarted.close(); }
});

test('sleep alone is insufficient without a goal, and concurrent native work revokes an update', async t => {
  const { app, fixture, control } = await setup(t);
  const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await app.agent.command(id, { type: 'prompt', message: 'native-sleep-held' });
  await waitFor(() => Object.values(app.agent.view.transcript.tools).some(tool => tool.toolName === 'sleep' && tool.running));
  assert.equal((await control('check')).status, 409);
  await app.agent.command(id, { type: 'goal', action: 'set', objective: 'Monitor' });
  assert.equal((await control('check')).status, 200);
  assert.equal((await control('lock')).status, 200);
  fixture.codex.startTerminal(id, 'running-process');
  assert.equal((await control('shutdown')).status, 409);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 0);
  assert.equal((await control('unlock')).status, 200);
});

test('a sleep that finishes before shutdown is not interrupted', async t => {
  const { app, fixture, control } = await setup(t);
  const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await app.agent.command(id, { type: 'goal', action: 'set', objective: 'Monitor' });
  await app.agent.command(id, { type: 'prompt', message: 'native-sleep-held' });
  await waitFor(() => Object.values(app.agent.view.transcript.tools).some(tool => tool.toolName === 'sleep' && tool.running));
  assert.equal((await control('lock')).status, 200);
  fixture.codex.finishNativeSleep();
  assert.equal((await control('shutdown')).status, 409);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 0);
});

test('another loaded native thread prevents interrupting a sleeping goal', async t => {
  const { app, fixture, control } = await setup(t);
  const other = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  const id = (await app.agent.open({ cwd: fixture.otherCwd })).state!.sessionId;
  await app.agent.command(id, { type: 'goal', action: 'set', objective: 'Monitor' });
  await app.agent.command(id, { type: 'prompt', message: 'native-sleep-held' });
  await waitFor(() => Object.values(app.agent.view.transcript.tools).some(tool => tool.toolName === 'sleep' && tool.running));
  assert.equal((await control('lock')).status, 200);
  fixture.codex.startOutsideCanvas(other, 'no-tool-held');
  assert.equal((await control('shutdown')).status, 409);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 0);
  assert.equal(app.agent.view.goal?.status, 'active');
  fixture.releaseThoughts();
});
