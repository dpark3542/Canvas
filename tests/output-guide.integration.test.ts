import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('sends the exact bundled guide silently before the first real prompt, once per session across Canvas restarts', async t => {
  const fixture = await createFixture();
  const start = () => createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  let app = await start();
  t.after(async () => { await app.close(); await fixture.close(); });
  const first = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  assert.equal(fixture.codex.outputGuideInjections.length, 0);
  const normalRequest = fixture.codex.request.bind(fixture.codex);
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'turn/start') {
      const turn = params as { threadId: string; input: { text: string }[] };
      assert.equal(fixture.codex.outputGuideInjections.filter(x => x.threadId === turn.threadId).length, 1);
      assert(!JSON.stringify(turn.input).includes('Canvas output capabilities'));
    }
    return normalRequest<T>(method, params);
  };
  async function send(id: string, message: string) {
    await app.agent.command(id, { type: 'prompt', message });
    for (let i = 0; i < 200 && app.agent.view.transcript.busy; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(app.agent.view.transcript.busy, false);
  }
  await send(first, 'Show the result.');
  const [{ items }] = fixture.codex.outputGuideInjections;
  const item = items[0] as { role: string; content: { text: string }[] };
  const guide = await readFile(new URL('../canvas-agent-output.md', import.meta.url), 'utf8');
  assert.equal(item.role, 'developer');
  assert(item.content[0].text.endsWith(guide));
  assert.match(guide, /MP4 and WebM/);
  assert.match(guide, /jsxgraph.*when they should manipulate the math/);
  assert(!JSON.stringify(app.agent.view.transcript.messages).includes('Canvas output capabilities'));
  await send(first, 'Again.');
  await app.close();
  app = await start();
  await app.agent.open({ path: first });
  await send(first, 'After restart.');
  assert.deepEqual(app.metadata.get().outputGuideSessions, [first]);
  const second = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await send(second, 'In a new chat.');
  assert.deepEqual(fixture.codex.outputGuideInjections.map(x => x.threadId), [first, second]);
});
