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
  fixture.codex.rejectFullThreadRead = true;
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


test('recovers paginated native interruption even when thread-level status remains active', { timeout: 25_000 }, async t => {
  const fixture = await createFixture();
  fixture.codex.rejectFullThreadRead = true;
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
  await new Promise(resolve => setTimeout(resolve, 150));
  assert(app.agent.snapshot().transcript.busy);
  fixture.codex.interruptWithoutCompletionEvent(true, true);
  await wait(() => !app.agent.snapshot().transcript.busy, 18_000);
  assert(app.agent.snapshot().transcript.messages.some(message => message.role === 'assistant' && message.stopReason === 'aborted'));
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 0);
  assert.equal(fixture.requests.filter(r => r.method === 'thread/read' && (r.params as {includeTurns?: boolean}).includeTurns).length, 0);
  await app.agent.open({ cwd: fixture.otherCwd });
  await app.agent.open({ path: state.sessionId });
  assert(!app.agent.snapshot().transcript.busy, 'Reopening a terminal turn must not revive stale thread-level active status.');
  await app.agent.command(state.sessionId, { type: 'prompt', message: 'after native interruption' });
  await wait(() => !app.agent.snapshot().transcript.busy);
  assert(app.agent.snapshot().transcript.messages.some(message => message.role === 'assistant' && message.content.some(block => block.type === 'text' && block.text.includes('Fixture reply: after native interruption'))));
});


test('native retry is visible without stopping, and a confirmed systemError ends phantom Working', { timeout: 20_000 }, async t => {
  const fixture = await createFixture();
  fixture.codex.rejectFullThreadRead = true;
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const state = (await app.agent.open({ cwd: fixture.cwd })).state!;
  await app.agent.command(state.sessionId, { type: 'prompt', message: 'no-tool-held' });
  await new Promise(resolve => setTimeout(resolve, 100));
  const start = app.agent.snapshot().transcript.runStartedAt;
  fixture.codex.retryNativeTurn();
  assert.equal(app.agent.snapshot().transcript.activity, 'Retrying (2/5)');
  assert.equal(app.agent.snapshot().transcript.runStartedAt, start);
  assert(app.agent.snapshot().transcript.busy);
  fixture.codex.addProgressCommand('echo resumed');
  assert.equal(app.agent.snapshot().transcript.activity, 'Working');
  fixture.codex.failNativeWithoutCompletion();
  const deadline = Date.now() + 12_000;
  while (app.agent.snapshot().transcript.busy) {
    assert(Date.now() < deadline, 'system error was never reconciled');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert(app.agent.snapshot().transcript.messages.some(message => message.role === 'assistant' && message.errorMessage === 'Fixture native generation failed.'));
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 0);
});

test('sending again immediately after a missed native interruption starts a fresh turn instead of steering the dead one', { timeout: 15_000 }, async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const session = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await app.agent.command(session, { type: 'prompt', message: 'no-tool-held' });
  await new Promise(resolve => setTimeout(resolve, 150));
  fixture.codex.interruptWithoutCompletionEvent(true, true, true);
  assert(app.agent.snapshot().transcript.busy, 'Canvas has not seen the terminal boundary yet.');
  await app.agent.command(session, { type: 'prompt', message: 'retry via Canvas', streamingBehavior: 'steer' });
  const deadline = Date.now() + 4000;
  while (app.agent.snapshot().transcript.busy) {
    assert(Date.now() < deadline, 'The second prompt did not finish.');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(fixture.requests.filter(r => r.method === 'turn/steer').length, 0);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/start').length, 2);
  const lastResume = fixture.requests.findLastIndex(r => r.method === 'thread/resume');
  const lastStart = fixture.requests.findLastIndex(r => r.method === 'turn/start');
  assert(lastResume >= 0 && lastResume < lastStart);
  assert(app.agent.snapshot().transcript.messages.some(message => message.role === 'assistant' && message.content.some(block => block.type === 'text' && block.text.includes('Fixture reply: retry via Canvas'))));
});

test('native interruption prints only correlated hook and review diagnostics and does not interrupt or replay', { timeout: 12_000 }, async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const state = (await app.agent.open({ cwd: fixture.cwd })).state!;
  await app.agent.command(state.sessionId, { type: 'prompt', message: 'no-tool-held' });
  await new Promise(resolve => setTimeout(resolve, 150));
  const lines: string[] = [];
  const mock = t.mock.method(console, 'info', (...args: unknown[]) => { lines.push(args.join(' ')); });
  fixture.codex.reportInterruptionEvidence();
  const deadline = Date.now() + 4000;
  while (app.agent.view.transcript.busy) {
    assert(Date.now() < deadline, 'Native interruption did not settle');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  mock.mock.restore();
  const diagnostics = lines.join('\n');
  assert.match(diagnostics, /no recorded Canvas interrupt request/);
  assert.match(diagnostics, /preToolUse hook blocked ×1/);
  assert.match(diagnostics, /Auto Review aborted ×1/);
  assert.doesNotMatch(diagnostics, /secret hook output|secret rationale|stop hook blocked/);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 0);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/start').length, 1);
});

test('untimed history interruption cannot terminate or duplicate a live native turn', { timeout: 25_000 }, async t => {
  const fixture = await createFixture();
  fixture.codex.normalizeActiveHistoryAsInterrupted = true;
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const session = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await app.agent.command(session, { type: 'prompt', message: 'no-tool-held' });
  // Exercise the periodic reconciliation before explicit admission.
  const queries = () => fixture.requests.filter(r => r.method === 'thread/turns/list').length;
  const initial = queries();
  const deadline = Date.now() + 12_000;
  while (queries() < initial + 2) {
    assert(Date.now() < deadline, 'Periodic reconciliation did not run.');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  await new Promise(resolve => setTimeout(resolve, 100));
  assert(app.agent.snapshot().transcript.busy);
  await app.agent.command(session, { type: 'prompt', message: 'steer live turn', streamingBehavior: 'steer' });
  assert.equal(fixture.requests.filter(r => r.method === 'turn/start').length, 1);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/steer').length, 1);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 0);
  fixture.releaseThoughts();
});

test('untimed interruption is accepted when the native thread remains idle', { timeout: 25_000 }, async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const session = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await app.agent.command(session, { type: 'prompt', message: 'no-tool-held' });
  await new Promise(resolve => setTimeout(resolve, 150));
  fixture.codex.interruptWithoutRecordedBoundary();
  const deadline = Date.now() + 18_000;
  while (app.agent.snapshot().transcript.busy) {
    assert(Date.now() < deadline, 'Native idle never corroborated the interruption.');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert(app.agent.snapshot().transcript.messages.some(message => message.role === 'assistant' && message.stopReason === 'aborted'));
  await app.agent.command(session, { type: 'prompt', message: 'after interruption' });
  assert.equal(fixture.requests.filter(r => r.method === 'turn/start').length, 2);
  assert.equal(fixture.requests.filter(r => r.method === 'turn/interrupt').length, 0);
});
