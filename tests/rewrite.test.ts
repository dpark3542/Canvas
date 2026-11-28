import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { rewriteClonedSession } from '../server/rewrite.ts';
import { historyMessages } from '../server/sessions.ts';
import type { Assistant } from '../shared.ts';
const assistant: Assistant = { role: 'assistant', content: [], timestamp: 2, api: 'openai-completions', provider: 'test', model: 'test', stopReason: 'stop', usage: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 30, cost: { input: .1, output: .2, cacheRead: 0, cacheWrite: 0, total: .3 } } };
async function setup(t: TestContext) {
  await mkdir(resolve('.cache'), { recursive: true });
  const directory = await mkdtemp(resolve('.cache/rewrite-')); t.after(() => rm(directory, { recursive: true, force: true }));
  return SessionManager.create(directory, directory);
}
function clone(manager: SessionManager) { return SessionManager.open(manager.getSessionFile()!).createBranchedSession(manager.getLeafId()!)!; }

test('assistant rewrites append a separate native branch, retain the original and clear generated/signed metadata', async t => {
  const source = await setup(t);
  source.appendMessage({ role: 'user', content: 'Original prompt', timestamp: 1 });
  const id = source.appendMessage({ ...assistant, responseId: 'provider-original', content: [{ type: 'thinking', thinking: 'Original reasoning', thinkingSignature: 'opaque' }, { type: 'text', text: 'Original answer', textSignature: 'opaque' }] });
  source.appendMessage({ role: 'user', content: 'Later prompt', timestamp: 3 }); source.appendSessionInfo('Original');
  const originalPath = source.getSessionFile()!, original = await readFile(originalPath, 'utf8');
  const copy = clone(source);
  rewriteClonedSession(copy, originalPath, id, 'Edited answer');
  assert.equal(await readFile(originalPath, 'utf8'), original);
  const result = SessionManager.open(copy);
  assert.equal(result.getHeader()!.parentSession, originalPath);
  assert(result.getEntries().some(e => e.type === 'message' && e.message.role === 'user' && e.message.content === 'Later prompt'), 'Native append-only clone keeps the abandoned branch.');
  assert(!result.getBranch().some(e => e.type === 'message' && e.message.role === 'user' && e.message.content === 'Later prompt'));
  const edited = result.buildSessionContext().messages.findLast(m => m.role === 'assistant')!;
  assert.equal(edited.role, 'assistant');
  if (edited.role === 'assistant') { assert.deepEqual(edited.content, [{ type: 'text', text: 'Edited answer' }]); assert.equal(edited.responseId, undefined); assert.equal(edited.usage.totalTokens, 0); }
  const visible = historyMessages(source.getCwd(), { sessionId: result.getSessionId() }, result.getEntries(), result.getLeafId());
  assert(visible.some(m => m.edited && m.role === 'assistant'));
  assert.throws(() => rewriteClonedSession(originalPath, originalPath, id, 'bad'), /separate native session/);
});

test('tool output rewrites retain sibling results and do not replay tool calls', async t => {
  const source = await setup(t);
  source.appendMessage({ role: 'user', content: 'Read two files', timestamp: 1 });
  source.appendMessage({ ...assistant, stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'a', name: 'read', arguments: { path: 'a' } }, { type: 'toolCall', id: 'b', name: 'read', arguments: { path: 'b' } }] });
  const id = source.appendMessage({ role: 'toolResult', toolCallId: 'a', toolName: 'read', content: [{ type: 'text', text: 'A' }], isError: false, timestamp: 3 });
  source.appendMessage({ role: 'toolResult', toolCallId: 'b', toolName: 'read', content: [{ type: 'text', text: 'B' }], isError: false, timestamp: 4 });
  source.appendMessage({ ...assistant, timestamp: 5, content: [{ type: 'text', text: 'Later answer' }] });
  const original = await readFile(source.getSessionFile()!, 'utf8'), copy = clone(source);
  rewriteClonedSession(copy, source.getSessionFile()!, id, 'Edited A');
  const messages = SessionManager.open(copy).buildSessionContext().messages;
  assert.deepEqual(messages.filter(m => m.role === 'toolResult').map(m => m.content), [[{ type: 'text', text: 'Edited A' }], [{ type: 'text', text: 'B' }]]);
  assert(!JSON.stringify(messages).includes('Later answer'));
  assert.equal(await readFile(source.getSessionFile()!, 'utf8'), original);
});

test('rewriting a root custom message and saved summaries uses canonical Pi entries', async t => {
  const source = await setup(t);
  const custom = source.appendCustomMessageEntry('fixture', 'Original note', true);
  source.appendMessage({ role: 'user', content: 'A prompt', timestamp: 2 });
  const compact = source.appendCompaction('Original summary', custom, 1000);
  source.appendMessage({ ...assistant, content: [{ type: 'text', text: 'Later answer' }] });
  const copy = clone(source); rewriteClonedSession(copy, source.getSessionFile()!, compact, 'Edited summary');
  assert(SessionManager.open(copy).getBranch().some(e => e.type === 'compaction' && e.summary === 'Edited summary'));
  const retainNone = source.appendCompaction('Retain none', null, 2000);
  const noneCopy = clone(source); rewriteClonedSession(noneCopy, source.getSessionFile()!, retainNone, 'Edited retain-none summary');
  const noneEntry = SessionManager.open(noneCopy).getBranch().findLast(e => e.type === 'compaction')!;
  assert(noneEntry.type === 'compaction' && noneEntry.firstKeptEntryId === noneEntry.id);
  const rootCopy = clone(source); rewriteClonedSession(rootCopy, source.getSessionFile()!, custom, 'Edited root note');
  const branch = SessionManager.open(rootCopy).getBranch();
  assert.equal(branch[0].type, 'custom_message');
  assert(branch.some(e => e.type === 'custom_message' && e.content === 'Edited root note'));
});
