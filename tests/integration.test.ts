import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory } from './fixture.ts';
import { visibleMessages, type HistoryPage, type Snapshot } from '../shared.ts';
import { HISTORY_PAGE_SIZE } from '../server/history.ts';

const exec = promisify(execFile);
const piExecutable = () => resolve('node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js');

test('native Pi: HTTP/SSE create, stream, tools, abort, cross-cwd switch and CLI interchange', { timeout: 60_000 }, async t => {
  const fixture = await createFixture();
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = fixture.agentDir;
  const abortStream = new AbortController();
  let reading = Promise.resolve();
  let closeApp = async () => {};
  t.after(async () => {
    abortStream.abort(); await reading;
    await closeApp();
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    await fixture.close();
  });
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), customTools: fixture.customTools });
  closeApp = () => app.close();
  const origin = app.url;
  const connected = await fetch(origin + '/api/connect', { method: 'POST', headers: {
    Origin: origin, 'X-Canvas-Request': '1', Authorization: `Bearer ${app.token}`,
  } });
  assert.equal(connected.status, 200);
  const cookie = connected.headers.get('set-cookie')!.split(';')[0];
  async function request<T = unknown>(path: string, input?: unknown, status = 200): Promise<T> {
    const response = await fetch(origin + path, { method: input === undefined ? 'GET' : 'POST', headers: {
      Cookie: cookie, Origin: origin, 'X-Canvas-Request': '1', 'Content-Type': 'application/json',
    }, body: input === undefined ? undefined : JSON.stringify(input) });
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  }
  const stream = await fetch(origin + '/api/events', { headers: { Cookie: cookie }, signal: abortStream.signal });
  const events: { name: string; data: any }[] = [];
  reading = (async () => {
    let text = '';
    const decoder = new TextDecoder();
    for await (const chunk of stream.body!) {
      text += decoder.decode(chunk, { stream: true });
      let end: number;
      while ((end = text.indexOf('\n\n')) !== -1) {
        const record = text.slice(0, end); text = text.slice(end + 2);
        const name = record.match(/^event: (.+)/m)?.[1];
        const data = record.match(/^data: (.+)/m)?.[1];
        if (name && data && data !== 'null') events.push({ name, data: JSON.parse(data) });
      }
    }
  })().catch(error => { if (!abortStream.signal.aborted) throw error; });
  async function waitFor(predicate: (event: typeof events[number]) => boolean, from = 0) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const event = events.slice(from).find(predicate);
      if (event) return event;
      await new Promise(done => setTimeout(done, 20));
    }
    assert.fail('Missing event. Tail: ' + JSON.stringify(events.slice(-4)));
  }
  const first = await request<Pick<Snapshot, 'state' | 'cwd'>>('/api/new', { cwd: fixture.cwd });
  assert.equal(first.cwd, fixture.cwd);
  assert.equal(first.state?.model?.provider, 'canvas-test');
  const command = <T = unknown>(type: string, rest = {}) => request<T>('/api/command', { sessionId: app.agent.view.state!.sessionId, command: { type, ...rest } });
  assert(!JSON.stringify(first).includes('should-not-cross-HTTP'));
  const available = await command<{ models: Record<string, unknown>[] }>('get_available_models');
  assert(available.models.length);
  assert.deepEqual(Object.keys(available.models[0]).sort(), ['id', 'input', 'name', 'provider']);
  const model = await command('set_model', { provider: 'canvas-test', modelId: 'fixture' });
  assert(!JSON.stringify(model).includes('should-not-cross-HTTP'));
  await command('prompt', { message: 'use-tool' });
  await waitFor(e => e.data.type === 'agent_settled');
  assert(events.some(e => e.data.type === 'message_update'));
  assert(events.some(e => e.data.type === 'tool_execution_end' && e.data.toolName === 'read'));
  const path = first.state!.sessionFile!;
  const stored = SessionManager.open(path);
  assert.equal(stored.getCwd(), fixture.cwd);
  assert(stored.getBranch().some(e => e.type === 'message' && e.message.role === 'toolResult'));
  await request('/api/rename', { path, name: 'Native Canvas session' });
  assert.equal(SessionManager.open(path).getSessionName(), 'Native Canvas session');
  await request('/api/new', { cwd: fixture.otherCwd });
  assert.equal(app.agent.view.cwd, fixture.otherCwd);
  await request('/api/open', { path });
  assert.equal(app.agent.view.state?.sessionId, first.state?.sessionId);

  const start = events.length;
  await command('prompt', { message: 'slow' });
  await waitFor(e => e.data.type === 'message_update' && e.data.assistantMessageEvent.type === 'text_delta', start);
  await command('abort');
  await waitFor(e => e.data.type === 'agent_settled' && e.data.aborted, start);
  assert.equal(app.agent.view.transcript.busy, false);
  assert.equal(SessionManager.open(path).buildSessionContext().messages.findLast(m => m.role === 'assistant')?.stopReason, 'aborted');

  // Pi's native switch command aborts its outgoing runtime. Canvas instead
  // keeps a streaming SDK session in process while the view changes.
  const backgroundStart = events.length;
  await command('prompt', { message: 'thinking-live' });
  await waitFor(e => e.data.type === 'agent_start', backgroundStart);
  assert(app.agent.view.transcript.busy);
  await request('/api/new', { cwd: fixture.otherCwd });
  assert.notEqual(app.agent.view.state?.sessionFile, path);
  assert(app.agent.snapshot().runningSessions.includes(path));
  fixture.releaseThoughts();
  await waitFor(e => e.name === 'runs' && !e.data.includes(path), backgroundStart);
  assert.equal(SessionManager.open(path).buildSessionContext().messages.findLast(m => m.role === 'assistant')?.stopReason, 'stop');
  await request('/api/open', { path });
  assert.equal(app.agent.view.state?.sessionFile, path);
  assert.equal(app.agent.view.transcript.busy, false);

  await request('/api/new', { cwd: fixture.otherCwd });
  assert.equal(app.agent.view.cwd, fixture.otherCwd);
  const stale = await fetch(origin + '/api/command', { method: 'POST', headers: {
    Cookie: cookie, Origin: origin, 'X-Canvas-Request': '1', 'Content-Type': 'application/json',
  }, body: JSON.stringify({ sessionId: first.state!.sessionId, command: { type: 'prompt', message: 'Must not be sent' } }) });
  assert.equal(stale.status, 409);
  const otherRun = events.length;
  await command('prompt', { message: 'use-tool' });
  await waitFor(e => e.data.type === 'agent_settled', otherRun);
  assert(JSON.stringify(app.agent.view.transcript.tools['read-fixture'].result).includes('other-workspace-result'));
  await request('/api/open', { path });
  assert.equal(app.agent.view.cwd, fixture.cwd);
  assert.equal(app.agent.view.state?.sessionId, first.state?.sessionId);
  assert(app.agent.view.transcript.messages.some(m => m.role === 'toolResult'));
  assert(JSON.stringify(app.agent.view.transcript.tools['read-fixture'].result).includes('native-tool-result'));
  assert(!JSON.stringify(app.agent.view.transcript.tools['read-fixture'].result).includes('other-workspace-result'));

  // Release the writer before the real CLI resumes Canvas's file.
  await app.agent.stop();
  const cliPromise = exec(process.execPath, [piExecutable(), '--mode', 'json', '--offline', '--session', path, 'hello from CLI'], {
    cwd: fixture.otherCwd, env: { ...process.env, ...fixture.env }, maxBuffer: 4 * 1024 * 1024, signal: t.signal, windowsHide: true,
  });
  cliPromise.child.stdin?.end();
  const cli = await cliPromise;
  const records = cli.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(records[0].id, first.state!.sessionId);
  assert.equal(records[0].cwd, fixture.cwd);
  assert(records.some(e => e.type === 'agent_settled'));
  assert.equal(SessionManager.open(path).getSessionName(), 'Native Canvas session');
  await request('/api/open', { path });
  assert(app.agent.view.transcript.messages.some(m => m.role === 'user' &&
    (typeof m.content === 'string' ? m.content === 'hello from CLI' : m.content.some(b => b.type === 'text' && b.text === 'hello from CLI'))));
  const list = await request<{ path: string; cwd: string }[]>('/api/sessions');
  assert(list.some(s => s.path === path));
  assert(list.some(s => s.cwd === fixture.otherCwd));

  const long = seedHistory(fixture.cwd);
  const opening = events.length;
  const opened = await request<Pick<Snapshot, 'state' | 'cwd'>>('/api/open', { path: long.path });
  assert.deepEqual(Object.keys(opened).sort(), ['cwd', 'state'], 'History is sent once through ordered SSE, not duplicated in HTTP.');
  const snapshot = (await waitFor(e => e.name === 'snapshot' && e.data.state?.sessionId === long.id, opening)).data as Snapshot;
  assert.equal(snapshot.transcript.messages.length, HISTORY_PAGE_SIZE);
  assert(snapshot.history.before);
  assert(!JSON.stringify(snapshot).includes('History prompt 0'));
  assert(Object.keys(snapshot.transcript.tools).length < long.count);
  let messages = snapshot.transcript.messages;
  let before: string | undefined = snapshot.history.before;
  let offset = snapshot.history.offset;
  while (before) {
    const page: HistoryPage = await request<HistoryPage>('/api/history', { sessionId: long.id, before });
    assert.equal(page.offset + page.messages.length, offset);
    assert(page.messages.length > 0 && page.messages.length <= HISTORY_PAGE_SIZE);
    for (const message of page.messages) if (message.role === 'assistant') for (const block of message.content) {
      if (block.type === 'toolCall') assert(page.tools[block.id]?.result, 'The result must accompany a call even when its native entry is across a page boundary.');
    }
    messages = [...page.messages, ...messages];
    before = page.before; offset = page.offset;
  }
  assert.equal(messages.length, long.count);
  assert.deepEqual(messages, visibleMessages(app.agent.view.transcript.messages));

  const cursor = snapshot.history.before!;
  await request('/api/history', { sessionId: first.state!.sessionId, before: cursor }, 409);
  await request('/api/history', { sessionId: long.id, before: `${snapshot.history.revision}:-1` }, 400);
  const earlier = await request<HistoryPage>('/api/history', { sessionId: long.id, before: cursor });
  const streaming = events.length;
  await command('prompt', { message: 'slow' });
  await waitFor(e => e.data.type === 'message_update' && e.data.assistantMessageEvent.type === 'text_delta', streaming);
  assert.deepEqual(await request('/api/history', { sessionId: long.id, before: cursor }), earlier);
  assert(app.agent.snapshot().transcript.messages.some(m => m.role === 'assistant' && m.stopReason === 'pending'));
  assert(app.agent.view.transcript.busy, 'Reading older history does not interrupt generation.');
  await command('abort');
  await waitFor(e => e.data.type === 'agent_settled', streaming);

});
