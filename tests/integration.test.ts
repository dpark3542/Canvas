import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { visibleMessages, type Snapshot } from '../shared.ts';
import { createFixture, seedHistory } from './fixture.ts';

test('Codex app-server backend creates, streams, interrupts, switches background runs, and pages history', { timeout: 30_000 }, async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const origin = app.url;
  const connected = await fetch(origin + '/api/connect', { method: 'POST', headers: { Origin: origin, 'X-Canvas-Request': '1', Authorization: `Bearer ${app.token}` } });
  assert.equal(connected.status, 200);
  const cookie = connected.headers.get('set-cookie')!.split(';')[0];
  async function request<T = unknown>(path: string, input?: unknown, status = 200): Promise<T> {
    const response = await fetch(origin + path, { method: input === undefined ? 'GET' : 'POST', headers: { Cookie: cookie, Origin: origin, 'X-Canvas-Request': '1', 'Content-Type': 'application/json' }, body: input === undefined ? undefined : JSON.stringify(input) });
    const data = await response.json(); assert.equal(response.status, status, JSON.stringify(data)); return data;
  }
  async function wait(predicate: () => boolean) {
    const end = Date.now() + 10_000;
    while (!predicate()) { if (Date.now() > end) assert.fail('Codex test operation did not settle'); await new Promise(done => setTimeout(done, 10)); }
  }

  const opened = await request<Pick<Snapshot, 'state' | 'cwd'>>('/api/new', { cwd: fixture.cwd });
  const id = opened.state!.sessionId;
  assert.equal(opened.cwd, fixture.cwd);
  const command = <T = unknown>(type: string, rest = {}) => request<T>('/api/command', { sessionId: id, command: { type, ...rest } });
  const models = await command<{ models: { id: string; input?: string[] }[] }>('get_available_models');
  assert(models.models.some(model => model.id === 'fixture'));
  await command('set_model', { provider: 'openai', modelId: 'fixture' });
  await command('set_thinking_level', { level: 'low' });
  await command('prompt', { message: 'hello Codex' });
  await wait(() => !app.agent.view.transcript.busy);
  assert.match(JSON.stringify(visibleMessages(app.agent.view.transcript.messages)), /Fixture reply: hello Codex/);
  const path = app.agent.view.state!.sessionFile!;
  await request('/api/rename', { path, name: 'Codex Canvas conversation' });
  assert.equal(app.agent.view.state!.sessionName, 'Codex Canvas conversation');

  await command('prompt', { message: 'slow' });
  await wait(() => app.agent.view.transcript.busy);
  await request('/api/new', { cwd: fixture.otherCwd });
  assert(app.agent.snapshot().runningSessions.includes(path));
  fixture.releaseThoughts();
  await wait(() => !app.agent.snapshot().runningSessions.includes(path));
  await request('/api/open', { path });
  assert.equal(app.agent.view.state!.sessionId, id);
  assert.equal(app.agent.view.transcript.busy, false);

  const seeded = seedHistory(fixture.codex, fixture.cwd, 90);
  await request('/api/sessions');
  await request('/api/open', { path: seeded.path });
  const snapshot = app.agent.snapshot();
  assert(snapshot.history.before);
  let before: string | undefined = snapshot.history.before, count = snapshot.transcript.messages.length;
  while (before) {
    const cursor: string = before;
    const page: { messages: unknown[]; before?: string } = await request<{ messages: unknown[]; before?: string }>('/api/history', { sessionId: seeded.id, before: cursor });
    count += page.messages.length; before = page.before;
  }
  assert.equal(count, 180);
});
