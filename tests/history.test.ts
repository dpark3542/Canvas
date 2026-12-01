import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyTranscript, reduceTranscript, visibleMessages, type Assistant, type Message } from '../shared.ts';
import { historyPage, HISTORY_PAGE_BYTES, HISTORY_PAGE_SIZE } from '../server/history.ts';

const user = (content: string, timestamp = 1): Extract<Message, { role: 'user' }> => ({ role: 'user', content, timestamp });
const assistant = (content: Assistant['content'], timestamp = 1): Assistant => ({ role: 'assistant', content, timestamp, stopReason: 'stop' });

test('history starts at the newest chunk and pages every visible message once', () => {
  const transcript = emptyTranscript(Array.from({ length: 125 }, (_, index) => user(`Message ${index}`, index)));
  let page = historyPage(transcript, 'revision');
  assert.equal(page.offset, 125 - HISTORY_PAGE_SIZE);
  let messages = page.messages;
  while (page.before) { page = historyPage(transcript, 'revision', page.offset); messages = [...page.messages, ...messages]; }
  assert.deepEqual(messages, transcript.messages);
});

test('history keeps tool results with calls and excludes hidden transport messages', () => {
  const calls = Array.from({ length: 3 }, (_, index) => ({ type: 'toolCall' as const, id: `call-${index}`, name: 'read', arguments: { path: `${index}.txt` } }));
  const transcript = emptyTranscript([
    { role: 'system', content: 'hidden', timestamp: 1 },
    { role: 'custom', customType: 'transport', display: false, content: 'hidden', timestamp: 1 },
    assistant(calls, 2),
    ...calls.map((call, index): Message => ({ role: 'toolResult', toolCallId: call.id, toolName: call.name, content: [{ type: 'text', text: `result ${index}` }], timestamp: 3, isError: false })),
    user('newest', 4),
  ]);
  const page = historyPage(transcript, 'revision');
  assert.equal(visibleMessages(transcript.messages).length, 2);
  assert.deepEqual(Object.keys(page.tools).sort(), ['call-0', 'call-1', 'call-2']);
  assert.equal(page.tools['call-1'].result?.content[0].type, 'text');
});

test('history byte bounds pages but never truncates one oversized message', () => {
  const transcript = emptyTranscript(Array.from({ length: 12 }, () => user('🚀'.repeat(20_000))));
  assert(Buffer.byteLength(JSON.stringify(historyPage(transcript, 'revision'))) < HISTORY_PAGE_BYTES);
  const large = user('x'.repeat(HISTORY_PAGE_BYTES * 2));
  const mixed = emptyTranscript([user('old'), large, user('new')]);
  const latest = historyPage(mixed, 'revision');
  assert.deepEqual(latest.messages, [user('new')]);
  assert.deepEqual(historyPage(mixed, 'revision', latest.offset).messages, [large]);
});

test('live assistant remains present while older history is paged', () => {
  const live: Assistant = { role: 'assistant', content: [{ type: 'text', text: 'live' }], timestamp: 10, stopReason: 'pending' };
  const transcript = emptyTranscript([...Array.from({ length: 50 }, (_, index) => user(`old ${index}`, index)), live, ...Array.from({ length: 46 }, (_, index) => user(`new ${index}`, index + 20))]);
  const page = historyPage(transcript, 'revision');
  assert(page.messages.includes(live));
  const updated = reduceTranscript({ ...transcript, messages: page.messages, tools: page.tools }, { type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: ' update' } });
  assert.equal((updated.messages.find(message => message.role === 'assistant') as Assistant).content[0].type, 'text');
});
