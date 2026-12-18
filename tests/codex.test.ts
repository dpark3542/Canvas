import { test, type TestContext } from 'node:test';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import assert from 'node:assert/strict';
import { CodexAppServer } from '../server/codex.ts';

// Exercise the real stdio bridge without invoking a provider or any tools.
function startFixture(t: TestContext) {
  const mock = `
    const lines = require('node:readline').createInterface({ input: process.stdin });
    const send = message => process.stdout.write(JSON.stringify(message) + '\\n');
    let pending;
    lines.on('line', line => {
      const message = JSON.parse(line);
      if (message.id === undefined) return;
      if (message.method === 'test/pid') {
        send({ id: message.id, result: process.pid });
      } else if (message.method === 'test/diagnostic') {
        process.stderr.write('unexpected status 401 Unauthorized: fixture-secret-should-not-be-printed\\n');
        send({ id: message.id, result: 'logged' });
      } else if (message.method === 'test/notification') {
        send(null);
        send({ method: 'test/event', params: {} });
        send({ id: message.id, result: 'still connected' });
      } else if (message.method === 'test/callback') {
        pending = message.id;
        send({ id: 'server-callback', method: message.params.method, params: message.params.data });
      } else if (message.id === 'server-callback') {
        send({ id: pending, result: message });
      } else {
        send({ id: message.id, result: message.params });
      }
    });
  `;
  const rpc = new CodexAppServer({ cwd: process.cwd(), command: process.execPath, args: ['-e', mock] });
  t.after(() => rpc.close());
  return rpc;
}

test('native Auto Review is forced for every thread and turn entry point without changing the sandbox', async t => {
  const rpc = startFixture(t);
  for (const method of ['thread/start', 'thread/resume', 'thread/fork', 'turn/start']) {
    const supplied = { approvalsReviewer: 'user', cwd: '/fixture', approvalPolicy: 'never', sandbox: 'read-only' };
    assert.deepEqual(await rpc.request(method, supplied), { ...supplied, approvalsReviewer: 'auto_review' });
    assert.equal(supplied.approvalsReviewer, 'user', 'the input object is not mutated');
  }
  assert.deepEqual(await rpc.request('thread/read', { threadId: 'id' }), { threadId: 'id' });
});

test('unexpected permission requests fail closed and are not forwarded as notices or events', async t => {
  const rpc = startFixture(t);
  const events: unknown[] = [];
  rpc.onNotice(value => events.push(value));
  rpc.onNotification(value => events.push(value));
  const diagnostics: unknown[] = [];
  rpc.onDiagnostic(value => diagnostics.push(value));
  for (const method of ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval', 'execCommandApproval', 'item/tool/requestUserInput']) {
    const reply = await rpc.request('test/callback', { method, data: { availableDecisions: ['accept'], request: 'not forwarded' } });
    assert.deepEqual(reply, { id: 'server-callback', error: { code: -32601, message: 'Canvas does not handle Codex client requests.' } });
  }
  await rpc.request('test/callback', { method: 'item/permissions/requestApproval', data: { threadId: 'thread', turnId: 'turn', request: 'secret' } });
  assert.deepEqual(events, []);
  assert.deepEqual(diagnostics, [{ method: 'canvas/unsupportedClientRequest', params: {
    threadId: 'thread', turnId: 'turn', requestMethod: 'item/permissions/requestApproval',
  } }]);
});

test('only the exact Canvas notification registration receives a tool result', async t => {
  const rpc = startFixture(t);
  const stop = rpc.onExitTool(async params => ({ success: params.arguments !== undefined, contentItems: [] }));
  const params = { tool: 'notify_agent_on_exit', namespace: null, arguments: { session_id: 98564 } };
  const request = (method: string, data: unknown) => rpc.request('test/callback', { method, data });
  assert.deepEqual(await request('item/tool/call', params), { id: 'server-callback', result: { success: true, contentItems: [] } });
  for (const [method, data] of [
    ['item/tool/call', { ...params, namespace: 'unrelated' }],
    ['item/tool/call', { ...params, tool: 'other' }],
    ['item/commandExecution/requestApproval', params],
  ] as const) {
    assert.deepEqual(await request(method, data), { id: 'server-callback', error: { code: -32601, message: 'Canvas does not handle Codex client requests.' } });
  }
  stop();
  assert.deepEqual(await request('item/tool/call', params), { id: 'server-callback', error: { code: -32601, message: 'Canvas does not handle Codex client requests.' } });
});


test('a late close from a failed app-server cannot disconnect a replacement server', async t => {
  const rpc = startFixture(t);
  const firstPid = await rpc.request<number>('test/pid');
  const old = (rpc as unknown as { child: ChildProcessWithoutNullStreams }).child;
  t.after(() => { old.kill(); });
  let disconnected = 0;
  rpc.onDisconnect(() => disconnected++);
  // Simulate an I/O failure followed by a delayed process close notification.
  old.stdin.emit('error', new Error('fixture connection lost'));
  const nextPid = await rpc.request<number>('test/pid');
  const replacement = (rpc as unknown as { child: ChildProcessWithoutNullStreams }).child;
  t.after(() => { replacement.kill(); });
  assert.notEqual(nextPid, firstPid);
  old.emit('close', 1, null);
  assert.equal(await rpc.request<number>('test/pid'), nextPid, 'Old generation must not discard the replacement connection.');
  assert.equal(disconnected, 1);
});

test('malformed notifications and a projection exception cannot kill the live app-server transport', async t => {
  const rpc = startFixture(t);
  const pid = await rpc.request<number>('test/pid');
  const seen: string[] = [];
  rpc.onNotification(() => { throw new Error('fixture projection failed'); });
  rpc.onNotification(event => seen.push(event.method));
  assert.equal(await rpc.request('test/notification'), 'still connected');
  assert.deepEqual(seen, ['test/event']);
  assert.equal(await rpc.request<number>('test/pid'), pid);
});


test('native stderr reports useful failure categories without leaking its contents', async t => {
  const rpc = startFixture(t);
  const logs: string[] = [];
  const log = t.mock.method(console, 'info', (...args: unknown[]) => { logs.push(args.join(' ')); });
  assert.equal(await rpc.request('test/diagnostic'), 'logged');
  const deadline = Date.now() + 1000;
  while (!logs.some(line => line.includes('authentication rejected')) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
  assert(logs.some(line => line.includes('authentication rejected')));
  assert(!logs.some(line => line.includes('fixture-secret')));
  log.mock.restore();
});
