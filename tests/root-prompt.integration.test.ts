import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { UNSORTED } from '../folders.ts';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('native developerInstructions contain the exact root prompt and survive reopen, compaction and forks', async t => {
  const fixture = await createFixture();
  fixture.codex.config.developer_instructions = 'Existing developer guidance.';
  const start = () => createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  let app = await start();
  t.after(async () => { await app.close(); await fixture.close(); });
  const first = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  const instructions = fixture.codex.configuredInstructions.get(first)!;
  const guide = await readFile(new URL('../prompts/root-prompt.md', import.meta.url), 'utf8');
  assert(instructions.startsWith('Existing developer guidance.\n\n'));
  assert(instructions.endsWith(guide));
  assert.doesNotMatch(instructions, /\bCanvas\b/i);
  assert.match(guide, /Eagerly provide concrete examples and counterexamples without waiting to be asked/);
  assert.match(guide, /show representative inputs and their expected outputs or observable behavior/);
  assert.match(guide, /boundary cases, failure cases, or counterexamples/);
  assert.match(guide, /expect a finite shell command to take a while/);
  assert.match(guide, /notify_agent_on_exit\(\{ session_id \}\)/);
  assert.match(guide, /If the current turn or active goal needs the result to proceed/);
  assert.match(guide, /MP4 and WebM/);
  assert.match(guide, /Inline images render only in your final, user-facing reply, not in the work log/);
  assert.match(guide, /!\[Build time comparison\]\(\.\/build-times\.png\)/);
  assert.match(guide, /Never paste base64 or a `data:` URL/);
  assert.match(guide, /verify the file exists/);
  assert.match(guide, /Prefer `jsxgraph` when the reader benefits from interacting/);
  assert.match(guide, /Don.t wait for the user to ask for a diagram/);
  assert.match(guide, /Prefer `tikz` for precise static illustrations/);
  assert.match(guide, /Use `mermaid` selectively/);
  assert.match(guide, /not the default diagram format/);
  assert.match(guide, /Keep a consistent level of abstraction in architecture and code diagrams/);
  assert.match(guide, /processes within a machine with processes, threads within a program with threads/);
  assert.match(guide, /Label arrows and interactions at that same level/);
  assert.match(guide, /annotate each arrow with a concrete representative interaction or payload/);
  async function send(id: string, message: string) {
    await app.agent.command(id, { type: 'prompt', message });
    for (let i = 0; i < 200 && app.agent.view.transcript.busy; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(app.agent.view.transcript.busy, false);
  }
  await send(first, 'Show the result.');
  fixture.codex.compact(first);
  await send(first, 'Again after compaction.');
  assert.equal(fixture.codex.configuredInstructions.get(first), instructions);
  assert(!JSON.stringify(app.agent.view.transcript.messages).includes('Session guidance.'));
  assert(!JSON.stringify(app.metadata.get()).includes('Existing developer guidance.'));
  assert(!JSON.stringify(fixture.requests.filter(r => r.method === 'turn/start')).includes('Session guidance.'));
  await app.close();
  fixture.codex.configuredInstructions.clear(); // simulate lost in-memory configuration on a cold app-server restart
  app = await start();
  await app.agent.open({ path: first });
  await send(first, 'After restart.');
  assert.equal(fixture.codex.configuredInstructions.get(first), instructions);
  const snapshot = app.agent.snapshot();
  const position = snapshot.transcript.messages.findIndex(item => item.role === 'user');
  await app.agent.rewrite(first, snapshot.history.revision, position, 'Edited question.');
  const forkId = app.metadata.get().sessionVersions?.[first]?.at(-1)!;
  assert.notEqual(forkId, first);
  assert.equal(fixture.codex.configuredInstructions.get(forkId), instructions);
  const fork = fixture.requests.filter(r => r.method === 'thread/fork').at(-1)!.params as { developerInstructions: string };
  assert.equal(fork.developerInstructions, instructions);
  assert.equal(fixture.codex.rootPromptInjections.length, 0);
  assert.equal(fixture.codex.folderPromptInjections.length, 0);
});

test('a rejected native instruction configuration cannot start a chat, turn or goal without instructions', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  await app.metadata.update(meta => ({ ...meta, folderPrompts: { [UNSORTED]: 'Use local fixtures.' } }));
  const request = fixture.codex.request.bind(fixture.codex);
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'thread/start') {
      assert.match((params as { developerInstructions: string }).developerInstructions, /Use local fixtures/);
      throw new Error('Test configuration failure');
    }
    return request<T>(method, params);
  };
  await assert.rejects(app.agent.open({ cwd: fixture.cwd }), /configuration failure/);
  assert(!fixture.requests.some(({ method }) => ['turn/start', 'thread/goal/set'].includes(method)));
  assert.equal(app.agent.view.state, null);
  fixture.codex.request = request;
  const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await app.agent.command(id, { type: 'goal', action: 'set', objective: 'Use fixtures.' });
  assert.match(fixture.codex.configuredInstructions.get(id)!, /Use local fixtures/);
});

test('a failed native config read must not overwrite an existing developer prompt', async t => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  t.after(async () => { await app.close(); await fixture.close(); });
  const request = fixture.codex.request.bind(fixture.codex);
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'config/read') throw new Error('Native configuration unavailable');
    return request<T>(method, params);
  };
  await assert.rejects(app.agent.open({ cwd: fixture.cwd }), /Native configuration unavailable/);
  assert(!fixture.requests.some(({ method }) => method === 'thread/start'));
});
