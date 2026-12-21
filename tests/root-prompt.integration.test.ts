import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { UNSORTED } from '../folders.ts';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('sends the exact bundled root prompt silently before the first real prompt, once per session across Canvas restarts', async t => {
  const fixture = await createFixture();
  const start = () => createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  let app = await start();
  t.after(async () => { await app.close(); await fixture.close(); });
  const first = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  assert.equal(fixture.codex.rootPromptInjections.length, 0);
  const normalRequest = fixture.codex.request.bind(fixture.codex);
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'turn/start') {
      const turn = params as { threadId: string; input: { text: string }[] };
      assert.equal(fixture.codex.rootPromptInjections.filter(x => x.threadId === turn.threadId).length, 1);
      assert(!JSON.stringify(turn.input).includes('Session guidance.'));
    }
    return normalRequest<T>(method, params);
  };
  async function send(id: string, message: string) {
    await app.agent.command(id, { type: 'prompt', message });
    for (let i = 0; i < 200 && app.agent.view.transcript.busy; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(app.agent.view.transcript.busy, false);
  }
  await send(first, 'Show the result.');
  const [{ items }] = fixture.codex.rootPromptInjections;
  const item = items[0] as { role: string; content: { text: string }[] };
  const guide = await readFile(new URL('../root-prompt.md', import.meta.url), 'utf8');
  assert.equal(item.role, 'developer');
  assert(item.content[0].text.endsWith(guide));
  assert.doesNotMatch(item.content[0].text, /\bCanvas\b/i);
  assert.match(guide, /expect a finite shell command to take a while/);
  assert.match(guide, /notify_agent_on_exit\(\{ session_id \}\)/);
  assert.match(guide, /If the current turn or active goal needs the result to proceed/);
  assert.match(guide, /MP4 and WebM/);
  assert.match(guide, /Inline images render only in your final, user-facing reply, not in the work log/);
  assert.match(guide, /!\[Build time comparison\]\(\.\/build-times\.png\)/);
  assert.match(guide, /Never paste base64 or a `data:` URL/);
  assert.match(guide, /verify the file exists/);
  assert.match(guide, /jsxgraph.*when they should manipulate the math/);
  assert(!JSON.stringify(app.agent.view.transcript.messages).includes('Session guidance.'));
  await send(first, 'Again.');
  await app.close();
  app = await start();
  await app.agent.open({ path: first });
  await send(first, 'After restart.');
  assert.deepEqual(app.metadata.get().outputGuideSessions, [first]);
  const second = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await send(second, 'In a new chat.');
  assert.deepEqual(fixture.codex.rootPromptInjections.map(x => x.threadId), [first, second]);
});

test('a rejected root prompt gates both normal messages and goals without sending a folder prompt', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  await app.metadata.update(meta => ({ ...meta, folderPrompts: { [UNSORTED]: 'Use local fixtures.' } }));
  const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  const request = fixture.codex.request.bind(fixture.codex);
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'thread/inject_items' && JSON.stringify(params).includes('Session guidance.')) throw new Error('Test injection failure');
    return request<T>(method, params);
  };
  await assert.rejects(app.agent.command(id, { type: 'prompt', message: 'Hello.' }), /could not load the Canvas root prompt/);
  await assert.rejects(app.agent.command(id, { type: 'goal', action: 'set', objective: 'Work on fixtures.' }), /could not load the Canvas root prompt/);
  assert.equal(fixture.codex.folderPromptInjections.length, 0);
  assert(!fixture.requests.some(({ method }) => ['turn/start', 'thread/goal/set'].includes(method)));
  assert(!app.metadata.get().outputGuideSessions?.includes(id));

  fixture.codex.request = request;
  await app.agent.command(id, { type: 'prompt', message: 'Hello.' });
  assert.equal(fixture.codex.rootPromptInjections.length, 1);
  assert.equal(fixture.codex.folderPromptInjections.length, 1);
  assert.equal(fixture.requests.filter(({ method }) => method === 'turn/start').length, 1);
});

test('a slow root acknowledgement cannot start a turn or cause duplicate injection on retry', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  await app.metadata.update(meta => ({ ...meta, folderPrompts: { [UNSORTED]: 'Use local fixtures.' } }));
  const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  const request = fixture.codex.request.bind(fixture.codex);
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let rootAttempts = 0;
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'thread/inject_items' && JSON.stringify(params).includes('Session guidance.')) {
      rootAttempts++;
      await hold;
    }
    return request<T>(method, params);
  };
  const command = { type: 'prompt', message: 'Hello.' } as const;
  const first = assert.rejects(app.agent.command(id, command), /has not confirmed the Canvas session prompts/);
  await first;
  assert.equal(rootAttempts, 1);
  assert(!fixture.requests.some(({ method }) => method === 'turn/start'));
  assert.equal(fixture.codex.folderPromptInjections.length, 0);
  const retry = app.agent.command(id, command);
  release();
  await retry;
  assert.equal(rootAttempts, 1);
  assert.equal(fixture.codex.rootPromptInjections.length, 1);
  assert.equal(fixture.codex.folderPromptInjections.length, 1);
  assert.equal(fixture.requests.filter(({ method }) => method === 'turn/start').length, 1);
});
