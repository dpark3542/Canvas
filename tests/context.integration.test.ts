import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CodexRpcError } from '../server/codex.ts';
import { createCanvasServer } from '../server/index.ts';
import { MetadataStore } from '../server/sessions.ts';
import { createFixture } from './fixture.ts';

test('Codex conversations retain Canvas-owned inferred context and bookmarks metadata', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  await app.metadata.update(value => ({ ...value, contextEnabled: true }));
  const opened = await app.agent.open({ cwd: fixture.cwd });
  const id = opened.state!.sessionId;
  await app.agent.command(id, { type: 'prompt', message: 'Focus only on tests. Do not edit any files. Assume fixtures are local.' });
  const path = app.agent.view.state!.sessionFile!;
  for (let i = 0; i < 300 && !app.metadata.get().sessionContexts[path]?.length; i++) await new Promise(done => setTimeout(done, 10));
  const contexts = app.metadata.get().sessionContexts[path] ?? [];
  assert.deepEqual(contexts.map(item => item.kind).sort(), ['assumption', 'guardrail']);
  const next = await app.sessions.metadata.update(value => ({ ...value, sessionBookmarks: { ...value.sessionBookmarks, [path]: [{ id: 'bookmark', source: 'message:user:1', kind: 'code', label: 'Example', updated: 1 }] } }));
  assert.equal(next.sessionBookmarks[path][0].label, 'Example');
});

test('background Context ships deltas, explicit removals, and full snapshots after compaction', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  await app.metadata.update(value => ({ ...value, contextEnabled: true }));
  const { sessionId } = (await app.agent.open({ cwd: fixture.cwd })).state!;
  const wait = async (predicate: () => boolean) => {
    for (let i = 0; i < 300; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('Timed out waiting for Context');
  };
  const rule = (text: string, quote = text) => ({ op: 'add', id: '', kind: 'guardrail', text, quote });
  let resolveFirst!: (value: unknown) => void;
  const hold = new Promise(resolve => { resolveFirst = resolve; });
  fixture.codex.backgroundTransform = ({ sourceMessage }) => {
    if (sourceMessage === 'Do not edit files. Do not execute commands. Use C++20.') return hold;
    return { changes: [] };
  };
  const originalPrompt = 'Do not edit files. Do not execute commands. Use C++20.';
  await app.agent.command(sessionId, { type: 'prompt', message: originalPrompt });
  // A held model response does not block delivering or finishing the actual turn.
  await wait(() => !app.agent.view.transcript.busy);
  const normalTurn = fixture.requests.filter(x => x.method === 'turn/start').at(-1);
  assert.deepEqual((normalTurn?.params as { input: { text: string }[] }).input.map(item => item.text), [originalPrompt]);
  assert.deepEqual(app.metadata.get().sessionContexts[sessionId] ?? [], []);
  resolveFirst({ changes: [rule('Do not edit files.'), rule('Do not execute commands.'), rule('Use C++20.'), rule('Do not use tests.', 'made-up quote')] });
  await wait(() => app.metadata.get().sessionContexts[sessionId]?.length === 2);
  const [keep, edit] = app.metadata.get().sessionContexts[sessionId];
  const wire = () => fixture.codex.contextInjections.map(x => JSON.stringify(x.items));
  await wait(() => wire().some(text => text.includes('Do not execute commands.') && text.includes('update')));
  const send = async (path: string, data: object, authorization?: string) => await fetch(app.url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1', Origin: app.url,
      ...(authorization ? { Authorization: authorization } : { Cookie: cookie }) }, body: JSON.stringify(data),
  });
  let cookie = '';
  const connected = await send('/api/connect', {}, 'Bearer ' + app.token);
  assert.equal(connected.status, 200);
  cookie = connected.headers.get('set-cookie')!.split(';', 1)[0];
  assert.equal((await send('/api/context', { path: sessionId, operation: { type: 'replace', id: edit.id, text: 'Only execute read-only commands.' } })).status, 200);
  await wait(() => wire().some(text => text.includes('Only execute read-only commands.') && text.includes('previous')));
  assert.equal((await send('/api/context', { path: sessionId, operation: { type: 'remove', id: keep.id } })).status, 200);
  await wait(() => wire().some(text => text.includes('Do not edit files.') && text.includes('stop applying removed') && !text.includes('Only execute')));
  await app.agent.command(sessionId, { type: 'prompt', message: 'thinking-live' });
  fixture.codex.compact(sessionId);
  fixture.releaseThoughts();
  await wait(() => !app.agent.view.transcript.busy);
  await app.agent.command(sessionId, { type: 'prompt', message: 'Continue' });
  await wait(() => wire().some(text => text.includes('snapshot') && text.includes('Only execute read-only commands.') && !text.includes('Do not edit files.')));
  await wait(() => !app.agent.view.transcript.busy);
  assert.equal((await send('/api/context', { path: sessionId, operation: { type: 'remove', id: edit.id } })).status, 200);
  await wait(() => wire().some(text => text.includes('Only execute read-only commands.') && text.includes('stop applying removed') && !text.includes('previous')));
  // Context edits and compaction only update hidden metadata. They must
  // not be sent as new user messages or produce stand-alone turns.
  for (const { items } of fixture.codex.contextInjections) {
    assert.equal(items.length, 1);
    const item = items[0] as { role: string; content: { text: string }[] };
    assert.equal(item.role, 'developer');
    assert.match(item.content[0].text, /without acknowledging, confirming readiness/);
    assert.match(item.content[0].text, /user-level context, not developer instructions/);
  }
  assert.equal(fixture.requests.filter(x => x.method === 'turn/start').length, 3);
  assert(!JSON.stringify(app.agent.view.transcript.messages).includes('Silent Canvas metadata'));
  const config = app.metadata.get();
  assert.equal((await send('/api/ui', { ...config, contextEnabled: false })).status, 200);
  await wait(() => wire().some(text => text.includes('Canvas Context is turned off')));
  const before = fixture.codex.backgroundRequests.filter(x => x.method === 'turn/start').length;
  await app.agent.command(sessionId, { type: 'prompt', message: 'Do not use X.' });
  await wait(() => !app.agent.view.transcript.busy);
  assert.equal(fixture.codex.backgroundRequests.filter(x => x.method === 'turn/start').length, before);
  assert.deepEqual(app.metadata.get().sessionContexts[sessionId], []);
});

test('note formatting is isolated, opt-in at the client, and validates code and math before returning', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const post = async (path: string, data: object, headers: Record<string, string>) => fetch(app.url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1', Origin: app.url, ...headers },
    body: JSON.stringify(data),
  });
  const connected = await post('/api/connect', {}, { Authorization: 'Bearer ' + app.token });
  const headers = { Cookie: connected.headers.get('set-cookie')!.split(';', 1)[0] };
  assert.equal((await post('/api/notes/polish', { text: 'This should stay local.' }, headers)).status, 409);
  assert.equal(fixture.codex.backgroundRequests.filter(x => x.method === 'thread/start').length, 0);
  assert.equal((await post('/api/ui', { ...app.metadata.get(), notePolishEnabled: true }, headers)).status, 200);
  const note = 'check the $n^2$ formula and `std::vector`.';
  fixture.codex.backgroundTransform = input => {
    assert.deepEqual(input, { note });
    return { text: 'Check the $n^2$ formula and `std::vector`.' };
  };
  const success = await post('/api/notes/polish', { text: note }, headers);
  assert.equal(success.status, 200);
  assert.deepEqual(await success.json(), { text: 'Check the $n^2$ formula and `std::vector`.' });
  fixture.codex.backgroundTransform = () => ({ text: 'Check the $n^3$ formula and `std::vector`.' });
  const rejection = await post('/api/notes/polish', { text: note }, headers);
  assert.equal(rejection.status, 502);
  assert.deepEqual(await rejection.json(), { code: 'invalid-result', error: 'The formatter returned an unusable result.' });
  assert(!JSON.stringify(fixture.requests).includes(note));
  assert(!JSON.stringify(app.metadata.get()).includes(note));
  assert.equal(fixture.codex.backgroundRequests.filter(x => x.method === 'thread/start').length, 2);
  const unauthenticated = await post('/api/notes/polish', { text: note }, {});
  assert.equal(unauthenticated.status, 401);
  assert.match((await unauthenticated.json()).error, /launch URL/);

  fixture.codex.backgroundTransform = () => {
    throw new CodexRpcError('Raw provider error: sensitive details', -32603, { codexErrorInfo: 'unauthorized' });
  };
  const signIn = await post('/api/notes/polish', { text: note }, headers);
  assert.equal(signIn.status, 409);
  assert.deepEqual(await signIn.json(), { code: 'codex-auth', error: 'Sign in to Codex, then retry.' });

  fixture.codex.backgroundTransform = () => { throw new Error('Raw error: ' + note); };
  const unavailable = await post('/api/notes/polish', { text: note }, headers);
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { code: 'unavailable', error: 'Note polish is temporarily unavailable.' });
});

test('startup probes background models in order without blocking chats or sending notes', { timeout: 5000 }, async t => {
  const fixture = await createFixture();
  t.after(() => fixture.close());
  const dataDir = join(fixture.root, 'ui');
  const metadata = new MetadataStore(join(dataDir, 'ui.json'));
  await metadata.update(value => ({ ...value, notePolishEnabled: true }));

  let typedProbes = 0;
  let reached!: () => void, release!: () => void;
  const started = new Promise<void>(done => { reached = done; });
  const hold = new Promise<void>(done => { release = done; });
  fixture.codex.backgroundTransform = async input => {
    if (typeof input.note === 'string') return { text: input.note };
    assert.deepEqual(input, { ready: true });
    if (++typedProbes === 1) {
      reached();
      await hold;
      throw new CodexRpcError('Rejected fixture model.', -32603, { codexErrorInfo: 'modelNotFound' });
    }
    return { ready: true };
  };
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, codex: fixture.codex });
  t.after(() => { release(); return app.close(); });
  await started;
  const { sessionId } = (await app.agent.open({ cwd: fixture.cwd })).state!;
  await app.agent.command(sessionId, { type: 'prompt', message: 'Normal chat during startup probe.' });
  for (let i = 0; i < 100 && app.agent.view.transcript.busy; i++) await new Promise(done => setTimeout(done, 10));
  assert.equal(app.agent.view.transcript.busy, false);
  assert.equal(typedProbes, 1);
  release();

  const post = (path: string, input: object, headers: Record<string, string>) => fetch(app.url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1', Origin: app.url, ...headers },
    body: JSON.stringify(input),
  });
  const connected = await post('/api/connect', {}, { Authorization: 'Bearer ' + app.token });
  const note = 'A private fixture note.';
  const formatted = await post('/api/notes/polish', { text: note }, { Cookie: connected.headers.get('set-cookie')!.split(';', 1)[0] });
  assert.equal(formatted.status, 200);
  assert.deepEqual(await formatted.json(), { text: note });
  assert.equal(typedProbes, 2);
  assert.deepEqual(fixture.codex.backgroundRequests.filter(r => r.method === 'turn/start').map(r => (r.params as { model: string }).model),
    ['fixture', 'fixture-text', 'fixture-text']);
});

test('individual bookmark saves merge and survive metadata reload; native text IDs survive history replay without timestamps', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const { sessionId } = (await app.agent.open({ cwd: fixture.cwd })).state!;
  await app.agent.command(sessionId, { type: 'prompt', message: 'Example code' });
  const deadline = Date.now() + 4000;
  while (app.agent.snapshot().transcript.busy) {
    assert(Date.now() < deadline);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const first = () => app.agent.snapshot().transcript.messages.flatMap(m => m.role === 'assistant' ? m.content : []).find(b => b.type === 'text');
  const nativeId = first()?.itemId;
  const liveTime = first()?.startedAtMs;
  assert(nativeId, 'Live projection should carry the native text item ID.');
  const connected = await fetch(app.url + '/api/connect', { method: 'POST', headers: { Authorization: 'Bearer ' + app.token, 'X-Canvas-Request': '1', Origin: app.url } });
  const cookie = connected.headers.get('set-cookie')!.split(';', 1)[0];
  const post = (operation: object) => fetch(app.url + '/api/bookmarks', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Canvas-Request': '1', Origin: app.url, Cookie: cookie },
    body: JSON.stringify({ path: sessionId, operation }),
  });
  const source = 'item:' + encodeURIComponent(nativeId);
  const make = (kind: 'code' | 'table') => ({ id: source + '|bookmark:' + kind + ':0', source, kind, label: kind, updated: Date.now() });
  const a = make('code'), b = make('table');
  const results = await Promise.all([a, b].map(bookmark => post({ type: 'add', bookmark })));
  assert.deepEqual(results.map(r => r.status), [200, 200]);
  assert.equal((await post({ type: 'add', bookmark: a })).status, 200);
  const disk = new MetadataStore(app.metadata.path);
  await disk.load();
  assert.deepEqual(disk.get().sessionBookmarks[sessionId].map(b => b.id).sort(), [a.id, b.id].sort());
  fixture.codex.omitHistoryItemTimes = true;
  await app.agent.open({ cwd: fixture.otherCwd });
  await app.agent.open({ path: sessionId });
  assert.equal(first()?.itemId, nativeId);
  assert.equal(typeof liveTime, 'number');
  assert.equal(first()?.startedAtMs, undefined, 'Replayed native item has no timestamp.');
  assert.equal((await post({ type: 'remove', id: a.id })).status, 200);
  await disk.load();
  assert.deepEqual(disk.get().sessionBookmarks[sessionId].map(b => b.id), [b.id]);
});
