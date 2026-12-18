import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { interruptionSummary, TurnDiagnostics, nativeErrorCategory } from '../server/interrupt-diagnostics.ts';
import { nativeInterruptLogSummary, NATIVE_LOG_FLUSH_WAIT_MS } from '../server/interrupt-log-client.ts';
import { readLogs, summarizeRows, type LogSummary } from '../server/interrupt-logs.ts';

test('exact turn diagnostics report hook, review, retry and checkpoint observations without exposing payloads', () => {
  const trace = new TurnDiagnostics();
  const secret = 'secret-command-content';
  const note = (method: string, turnId: string, params: Record<string, unknown>, at: number) =>
    trace.observe({ method, params: { threadId: 'thread', turnId, ...params } }, 2, at);
  trace.start('thread', 'current', 2, 100);
  note('hook/completed', 'previous', { run: { eventName: 'preToolUse', status: 'blocked', entries: [secret] } }, 120);
  note('item/started', 'current', { item: { type: 'commandExecution', command: secret } }, 150);
  note('hook/completed', 'current', { run: { eventName: 'preToolUse', status: 'blocked', entries: [secret] } }, 200);
  note('item/autoApprovalReview/completed', 'current', { review: { status: 'aborted', rationale: secret } }, 300);
  note('canvas/unsupportedClientRequest', 'current', { requestMethod: 'item/permissions/requestApproval', payload: secret }, 390);
  note('error', 'current', { willRetry: true, error: { message: secret, codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502, secret } } } }, 400);
  trace.checkpoint('thread', 'current', 'accepted');
  const result = interruptionSummary(trace.finish('thread', 'current'), 2, 1300, 'tooManyDenials', 'notification');
  assert.match(result, /preToolUse hook blocked ×1/);
  assert.match(result, /Auto Review aborted ×1/);
  assert.match(result, /Native error: tooManyDenials; retries: 1/);
  assert.match(result, /Last event: native error responseStreamDisconnected \(HTTP 502\) \(retrying\) \(1s before detection\)/);
  assert.match(result, /Commands started: 1; progress checkpoint: accepted/);
  assert.match(result, /Canvas rejected client request: item\/permissions\/requestApproval ×1/);
  assert.doesNotMatch(result, /secret-command-content|preToolUse hook blocked ×2/);
  assert.equal(trace.finish('thread', 'current'), undefined);
  assert.equal(nativeErrorCategory({ secret }), 'unknown');
});

test('native log inspection remains read-only and excludes other turns and raw messages', async t => {
  const home = await mkdtemp(join(tmpdir(), 'canvas-native-log-test-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const turn = '17975abc-aaaa-4bbb-8ccc-000000000001', other = '17975abc-aaaa-4bbb-8ccc-000000000002';
  const path = join(home, 'logs_2.sqlite');
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE logs(ts INTEGER, target TEXT, level TEXT, feedback_log_body TEXT, thread_id TEXT)');
  const add = db.prepare('INSERT INTO logs VALUES (?,?,?,?,?)');
  add.run(1000, 'codex_core::tasks', 'WARN', 'task did not finish gracefully; turn_id=' + turn + ' SECRET', 'thread-one');
  add.run(1000, 'codex_app_server_protocol::thread_history', 'WARN', 'dropping turn-scoped item for unknown turn id `' + other + '`', 'thread-one');
  add.run(1000, 'codex_thread_store::local', 'ERROR', 'already has an active writer', 'thread-one');
  add.run(1000, 'codex_core::tasks', 'WARN', 'turn aborted ' + other, 'other-thread');
  add.run(1000, 'codex_core::tasks', 'WARN', 'turn aborted ' + turn, null);
  add.run(1000, 'codex_core::tasks', 'INFO', 'interrupt received: abort current task, if any', 'thread-one');
  add.run(1000, 'codex_core::tasks', 'TRACE', 'aborting running task sub_id=' + turn, 'thread-one');
  add.run(1000, 'codex_core::tasks', 'TRACE', 'aborting running task sub_id=' + other, 'thread-one');
  add.run(1000, 'untrusted_target', 'ERROR', 'native runtime panic ' + turn, 'thread-one');
  add.run(900, 'codex_core::tasks', 'WARN', 'turn aborted ' + turn, 'thread-one');
  db.close();
  const query = { dirs: [home], threadId: 'thread-one', turnId: turn, fromMs: 990_000, toMs: 1010_000 };
  const result = readLogs(query);
  assert.equal(result.status, 'checked');
  assert.deepEqual(result.evidence, [
    { category: 'task teardown did not finish gracefully', scope: 'exact turn', count: 1 },
    { category: 'native task cancellation started', scope: 'exact turn', count: 1 },
    { category: 'native cancellation', scope: 'exact turn', count: 1 },
    { category: 'active writer conflict', scope: 'same thread', count: 1 },
    { category: 'native interrupt operation received', scope: 'same thread', count: 1 },
  ]);
  assert.doesNotMatch(JSON.stringify(result), /SECRET|thread-one|unknown turn history item/);
  const worker = new Worker(new URL('../server/interrupt-logs.ts', import.meta.url), { workerData: query, execArgv: ['--no-warnings'] });
  const workerResult = await new Promise<LogSummary>((resolve, reject) => {
    worker.once('message', resolve); worker.once('error', reject);
  });
  await worker.terminate();
  assert.deepEqual(workerResult, result);
  assert.equal(readLogs({ ...query, dirs: [join(home, 'missing')] }).status, 'unavailable');
});

test('native evidence is queried after the buffered log flush, not at turn completion', async t => {
  assert.ok(NATIVE_LOG_FLUSH_WAIT_MS > 10_000);
  const home = await mkdtemp(join(tmpdir(), 'canvas-native-buffer-test-'));
  const oldHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = home;
  const db = new DatabaseSync(join(home, 'logs_2.sqlite'));
  t.after(async () => {
    db.close();
    if (oldHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = oldHome;
    await rm(home, { recursive: true, force: true });
  });
  db.exec('CREATE TABLE logs(ts INTEGER, target TEXT, level TEXT, feedback_log_body TEXT, thread_id TEXT)');
  const turn = '17975abc-aaaa-4bbb-8ccc-000000000003';
  const startedAt = 990_000, detectedAt = 1_000_000;
  assert.deepEqual(readLogs({ dirs: [home], threadId: 'thread', turnId: turn, fromMs: startedAt, toMs: detectedAt + 1000 }).evidence, []);
  const summary = await nativeInterruptLogSummary(home, 'thread', turn, startedAt, detectedAt, async () => {
    // The native database writer commits this entry after the interrupted event.
    db.prepare('INSERT INTO logs VALUES (?,?,?,?,?)').run(1000, 'codex_core::tasks', 'TRACE', 'aborting running task sub_id=' + turn, 'thread');
  });
  assert.match(summary, /native task cancellation started ×1 \(exact turn\)/);
});
