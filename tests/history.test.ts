import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager, type RpcSessionState } from '@earendil-works/pi-coding-agent';
import { emptyTranscript, reduceTranscript, visibleMessages, type Assistant, type Message } from '../shared.ts';
import { historyPage, HISTORY_PAGE_SIZE, HISTORY_PAGE_BYTES } from '../server/history.ts';
import { Agent, Conflict } from '../server/agent.ts';
import { historyMessages, MetadataStore, Sessions } from '../server/sessions.ts';

const assistant: Assistant = {
  role: 'assistant', content: [], timestamp: 1, api: 'openai-completions', provider: 'test', model: 'test', stopReason: 'stop',
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
};
const user = (content: string, timestamp = 1): Extract<Message, { role: 'user' }> => ({ role: 'user', content, timestamp });

test('history starts at the newest chunk; backward pages cover every message exactly once in order', () => {
  // Repeated timestamps are legitimate; positions, not timestamps, anchor pagination.
  const transcript = emptyTranscript(Array.from({ length: 125 }, (_, i) => user(`Message ${i}`)));
  let page = historyPage(transcript, 'revision');
  assert.equal(page.offset, 125 - HISTORY_PAGE_SIZE);
  assert.equal(page.messages.length, HISTORY_PAGE_SIZE);
  assert.deepEqual(page.messages.at(-1), user('Message 124'));
  let messages = page.messages;
  while (page.before) {
    const end = page.offset;
    page = historyPage(transcript, 'revision', end);
    assert.equal(page.offset + page.messages.length, end);
    assert(page.messages.length > 0 && page.messages.length <= HISTORY_PAGE_SIZE);
    messages = [...page.messages, ...messages];
  }
  assert.deepEqual(messages, transcript.messages);
  assert.equal(page.offset, 0);
  assert.equal(transcript.messages.length, 125, 'Paging does not trim Pi/server history.');
});

test('backward pages retain the native active branch before compaction and ignore model-only edits', () => {
  const manager = SessionManager.inMemory('/workspace');
  let kept = '';
  for (let i = 0; i < 95; i++) {
    const id = manager.appendMessage(user(`Original ${i}`, i + 1));
    if (i === 90) kept = id;
  }
  const tip = manager.getLeafId()!;
  manager.appendMessage(user('Abandoned branch', 96));
  manager.branch(tip);
  manager.appendCompaction('Current summary', kept, 50_000);
  manager.appendContextEdit(kept, { content: 'Model-only replacement' });
  const state: RpcSessionState = { sessionId: manager.getSessionId(), thinkingLevel: 'off', isStreaming: false, isCompacting: false,
    steeringMode: 'all', followUpMode: 'all', autoCompactionEnabled: true, messageCount: 6, pendingMessageCount: 0 };
  const transcript = emptyTranscript(historyMessages('/workspace', state, manager.getEntries(), manager.getLeafId()));
  let page = historyPage(transcript, 'revision'), messages = page.messages;
  assert(page.before);
  while (page.before) {
    page = historyPage(transcript, 'revision', page.offset);
    messages = [...page.messages, ...messages];
  }
  assert.deepEqual(messages.filter(m => m.role === 'user').map(m => m.content), Array.from({ length: 95 }, (_, i) => `Original ${i}`));
  assert.equal(messages.at(-1)?.role, 'compactionSummary');
  assert(!JSON.stringify(messages).match(/Abandoned branch|Model-only replacement/));
  assert(manager.buildSessionContext().messages.some(m => m.role === 'user' && m.content === 'Model-only replacement'));
});

test('hidden messages do not consume pages; parallel/nested tool results stay with their call', () => {
  const calls: Assistant['content'] = Array.from({ length: 70 }, (_, i) => ({ type: 'toolCall', id: `read-${i}`, name: 'read', arguments: { path: `${i}.txt` } }));
  const transcript = emptyTranscript([
    { role: 'system', content: 'Unused prompt configuration'.repeat(10_000), timestamp: 1 },
    { role: 'custom', customType: 'private', display: false, content: 'Hidden extension context', timestamp: 1 },
    { ...assistant, content: calls, stopReason: 'toolUse' },
    ...calls.map((_, i): Message => ({ role: 'toolResult', toolCallId: `read-${i}`, toolName: 'read', content: [{ type: 'text', text: `Result ${i}` }], isError: false, timestamp: 2 })),
    { role: 'toolResult', toolCallId: 'orphan', toolName: 'read', content: [{ type: 'text', text: 'Standalone result' }], isError: false, timestamp: 2 },
    ...Array.from({ length: HISTORY_PAGE_SIZE }, (_, i) => user(`Recent ${i}`, i + 3)),
  ]);
  transcript.tools['read-0/1'] = { toolName: 'nested', args: {}, running: false, parentToolCallId: 'read-0' };
  transcript.tools['read-0/1/1'] = { toolName: 'nested', args: {}, running: false, parentToolCallId: 'read-0/1' };
  transcript.tools.unrelated = { toolName: 'other', args: {}, running: false };
  const latest = historyPage(transcript, 'revision');
  assert.equal(latest.messages.length, HISTORY_PAGE_SIZE);
  assert.deepEqual(latest.tools, {});
  const earlier = historyPage(transcript, 'revision', latest.offset);
  assert.equal(earlier.messages.length, 2);
  assert.equal(earlier.messages[0].role, 'assistant');
  assert.equal(earlier.messages[1].role, 'toolResult', 'Unmatched native results remain visible.');
  assert.equal(Object.keys(earlier.tools).length, 72);
  assert.deepEqual(earlier.tools['read-69'].result?.content, [{ type: 'text', text: 'Result 69' }]);
  assert(earlier.tools['read-0/1/1']);
  assert(!earlier.tools.unrelated && !earlier.tools.orphan);
  assert.equal(earlier.before, undefined);
  assert(!JSON.stringify(earlier).includes('Hidden extension context'));
});

test('page payloads are byte-bounded where possible; an oversized message is never truncated', () => {
  const transcript = emptyTranscript(Array.from({ length: 12 }, () => user('🚀'.repeat(20_000))));
  const page = historyPage(transcript, 'revision');
  assert(page.messages.length < HISTORY_PAGE_SIZE);
  assert(Buffer.byteLength(JSON.stringify(page)) < HISTORY_PAGE_BYTES);
  const large = user('x'.repeat(HISTORY_PAGE_BYTES * 2));
  const mixed = emptyTranscript([user('Old'), large, user('Newest')]);
  const latest = historyPage(mixed, 'revision');
  assert.deepEqual(latest.messages, [user('Newest')]);
  const earlier = historyPage(mixed, 'revision', latest.offset);
  assert.deepEqual(earlier.messages, [large]);
  assert.equal(earlier.offset, 1);
  assert.deepEqual(historyPage(mixed, 'revision', earlier.offset).messages, [user('Old')]);
});

test('snapshots retain live assistants/tools even if extensions append more than one page after them', () => {
  for (const stopReason of ['pending', 'toolUse'] as const) {
    const live: Assistant = { ...assistant, stopReason, content: [{ type: 'text', text: 'Live' }, { type: 'toolCall', id: 'live', name: 'read', arguments: {} }] };
    const transcript = emptyTranscript([
      ...Array.from({ length: 50 }, () => user('Old')),
      live,
      ...Array.from({ length: 46 }, (): Message => ({ role: 'custom', display: true, customType: 'status', content: 'Extension message', timestamp: 2 })),
    ]);
    transcript.tools.live = { toolName: 'read', args: {}, running: true };
    const page = historyPage(transcript, 'revision');
    assert.equal(page.offset, 50);
    assert.equal(page.messages[0], live);
    assert(page.tools.live.running);
    if (stopReason === 'pending') {
      const next = reduceTranscript({ ...transcript, messages: page.messages, tools: page.tools }, {
        type: 'message_update', usage: assistant.usage, assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: ' update' },
      });
      assert.deepEqual((next.messages[0] as Assistant).content[0], { type: 'text', text: 'Live update' });
    }
  }
});

test('active-session history cursors reject stale/invalid requests and survive live appends', () => {
  const sessions = new Sessions('/workspace', new MetadataStore('.cache/unused-history-ui.json'));
  const agent = new Agent(sessions, () => {});
  agent.view.state = { sessionId: 'session', thinkingLevel: 'off', isStreaming: false, isCompacting: false,
    steeringMode: 'all', followUpMode: 'all', autoCompactionEnabled: true, messageCount: 90, pendingMessageCount: 0 };
  agent.view.transcript = emptyTranscript(Array.from({ length: 90 }, (_, i) => user(`Message ${i}`)));
  const snapshot = agent.snapshot();
  const before = snapshot.history.before!;
  assert.equal(snapshot.transcript.messages.length, HISTORY_PAGE_SIZE);
  assert.equal(agent.snapshot().history.revision, snapshot.history.revision);
  assert.throws(() => agent.history('other', before), Conflict);
  assert.throws(() => agent.history('session', `stale:${snapshot.history.offset}`), Conflict);
  for (const offset of ['-1', '0', '1.5', '999', 'NaN', '9007199254740992', '../session.jsonl']) {
    assert.throws(() => agent.history('session', `${snapshot.history.revision}:${offset}`), /Invalid history cursor/);
  }
  const earlier = agent.history('session', before);
  agent.view.transcript = reduceTranscript(agent.view.transcript, { type: 'message_start', message: user('New live message', 2) });
  assert.deepEqual(agent.history('session', before), earlier);
  assert.deepEqual(visibleMessages(agent.view.transcript.messages).at(-1), user('New live message', 2));
  assert.deepEqual(historyPage(emptyTranscript(), 'empty').messages, []);
});
