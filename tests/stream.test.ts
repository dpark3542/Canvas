import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyTranscript, reduceTranscript, type Assistant, type CanvasAgentEvent } from '../shared.ts';

const assistant: Assistant = {
  role: 'assistant', content: [], timestamp: 1, api: 'openai-completions', provider: 'test', model: 'test', stopReason: 'pending',
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
};
test('streaming text, thinking and tool arguments are replaced by authoritative endings', () => {
  let transcript = emptyTranscript();
  const apply = (event: CanvasAgentEvent) => { transcript = reduceTranscript(transcript, event); };
  const update = (assistantMessageEvent: Extract<CanvasAgentEvent, { type: 'message_update' }>['assistantMessageEvent']) => apply({ type: 'message_update', assistantMessageEvent, usage: assistant.usage });
  apply({ type: 'agent_start' }); apply({ type: 'message_start', message: assistant });
  update({ type: 'thinking_start', contentIndex: 0 }); update({ type: 'thinking_delta', contentIndex: 0, delta: 'partial' });
  update({ type: 'thinking_end', contentIndex: 0, content: 'Final thinking' });
  update({ type: 'text_start', contentIndex: 1 }); update({ type: 'text_delta', contentIndex: 1, delta: 'Hel' }); update({ type: 'text_delta', contentIndex: 1, delta: 'lo' });
  update({ type: 'text_end', contentIndex: 1, content: 'Hello!' });
  update({ type: 'toolcall_start', contentIndex: 2, id: 'read-1', toolName: 'read' });
  update({ type: 'toolcall_delta', contentIndex: 2, delta: '{"path":' });
  update({ type: 'toolcall_delta', contentIndex: 2, delta: '"file"}' });
  assert.equal(transcript.argumentText['read-1'], '{"path":"file"}');
  const tool = { type: 'toolCall' as const, id: 'read-1', name: 'read', arguments: { path: 'file' } };
  update({ type: 'toolcall_end', contentIndex: 2, toolCall: tool });
  const partial = transcript.messages[0] as Assistant;
  assert.deepEqual(partial.content, [{ type: 'thinking', thinking: 'Final thinking' }, { type: 'text', text: 'Hello!' }, tool]);
  const final: Assistant = { ...assistant, content: [{ type: 'text', text: 'Authoritative final' }], stopReason: 'stop' };
  apply({ type: 'message_end', message: final });
  assert.deepEqual(transcript.messages, [final]);
  apply({ type: 'agent_end', messages: [final], willRetry: true });
  assert(transcript.busy, 'agent_end is not final idle.');
  apply({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 1, errorMessage: 'retry' });
  assert(transcript.busy);
  apply({ type: 'agent_settled', aborted: false }); assert(!transcript.busy);
});
test('late assistant updates target their original message even with identical timestamps', () => {
  const first: Assistant = { ...assistant, entryId: 'first', content: [{ type: 'text', text: 'First' }] };
  const second: Assistant = { ...assistant, entryId: 'second', content: [{ type: 'text', text: 'Second' }] };
  const user = { role: 'user' as const, timestamp: 1, content: 'Steer here' };
  const initial = emptyTranscript([first, user, second]);
  const updated = reduceTranscript(initial, { type: 'message_update', assistantId: 'first', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: ' finished' } });
  const final: Assistant = { ...first, stopReason: 'stop', content: [{ type: 'text', text: 'First finished' }] };
  assert.deepEqual(updated.messages, [{ ...final, stopReason: 'pending', usage: undefined }, user, second]);
  assert.deepEqual(reduceTranscript(updated, { type: 'message_end', message: final }).messages, [final, user, second]);
});
test('native queue updates retain pending follow-up text until Codex clears it', () => {
  let transcript = emptyTranscript();
  transcript = reduceTranscript(transcript, { type: 'queue_update', steering: ['Steer here'], followUp: [{ id: 'queued-1', text: 'Then continue' }] });
  assert.deepEqual(transcript.queued, { steering: ['Steer here'], followUp: [{ id: 'queued-1', text: 'Then continue' }] });
  transcript = reduceTranscript(transcript, { type: 'queue_update', steering: [], followUp: [] });
  assert.deepEqual(transcript.queued, { steering: [], followUp: [] });
});
test('native tool durations survive history projection and authoritative result messages', () => {
  const result = { role: 'toolResult' as const, toolCallId: 'timed', toolName: 'read', content: [{ type: 'text' as const, text: 'saved' }], details: {}, isError: false, timestamp: 2, durationMs: 1234 };
  const saved = emptyTranscript([result]);
  assert.equal(saved.tools.timed.durationMs, 1234);
  const updated = reduceTranscript(emptyTranscript(), { type: 'message_end', message: result });
  assert.equal(updated.tools.timed.durationMs, 1234);
  const { durationMs: _, ...legacy } = result;
  assert.equal(emptyTranscript([legacy]).tools.timed.durationMs, undefined);
  assert.equal(reduceTranscript(updated, { type: 'message_end', message: legacy }).tools.timed.durationMs, 1234);
});
test('native nested-call records restore status/arguments without inventing missing output', () => {
  const message = { role: 'toolResult' as const, toolCallId: 'root', toolName: 'fixture', content: [{ type: 'text' as const, text: 'Done' }], isError: false, timestamp: 3,
    nestedCalls: { complete: false, calls: [
      { id: 'root/1', name: 'read', arguments: { path: 'a' }, status: 'ok' as const, durationMs: 4 },
      { id: 'root/2', name: 'read', status: 'error' as const, error: 'Missing file', argumentsBytes: 20000 },
      { id: 'root/3', name: 'bash', status: 'unfinished' as const },
    ] },
  };
  const history = emptyTranscript([message]);
  assert.equal(history.tools['root/1'].parentToolCallId, 'root');
  assert.deepEqual(history.tools['root/1'].args, { path: 'a' });
  assert.equal(history.tools['root/1'].result, undefined);
  assert.equal(history.tools['root/2'].record?.error, 'Missing file');
  assert.equal(history.tools['root/2'].isError, true);
  assert.equal(history.tools['root/3'].running, false);
  const live = emptyTranscript(); live.tools['root/1'] = { toolName: 'read', args: { path: 'a' }, running: false, result: { content: [{ type: 'text', text: 'Live output' }], details: {} }, parentToolCallId: 'root' };
  const merged = reduceTranscript(live, { type: 'message_end', message });
  assert.deepEqual(merged.tools['root/1'].result?.content, [{ type: 'text', text: 'Live output' }]);
  const reused = reduceTranscript(merged, { type: 'tool_execution_start', toolCallId: 'root/3', toolName: 'bash', args: { command: 'new call' }, parentToolCallId: 'root' });
  assert.equal(reused.tools['root/3'].record, undefined);
  assert(reused.tools['root/3'].running);
});
test('parallel tool events correlate by call id; final results win over partial output', () => {
  let transcript = emptyTranscript();
  const apply = (event: CanvasAgentEvent) => { transcript = reduceTranscript(transcript, event); };
  apply({ type: 'tool_execution_start', toolCallId: 'a', toolName: 'read', args: { path: 'a' }, startedAtMs: 1_000 });
  apply({ type: 'tool_execution_start', toolCallId: 'b', toolName: 'read', args: { path: 'b' }, startedAtMs: 2_000 });
  apply({ type: 'tool_execution_update', toolCallId: 'a', toolName: 'read', args: { path: 'a' }, partialResult: { content: [{ type: 'text', text: 'partial' }], details: {} } });
  apply({ type: 'tool_execution_end', toolCallId: 'b', toolName: 'read', result: { content: [{ type: 'text', text: 'B' }], details: {} }, isError: false, durationMs: 10, completedAtMs: 5_000 });
  assert(transcript.tools.a.running); assert(!transcript.tools.b.running);
  apply({ type: 'tool_execution_end', toolCallId: 'a', toolName: 'read', result: { content: [{ type: 'text', text: 'A' }], details: {} }, isError: true, durationMs: 20, completedAtMs: 6_000 });
  assert.equal(transcript.tools.a.result?.content[0].type, 'text');
  assert.deepEqual(transcript.tools.a.result?.content, [{ type: 'text', text: 'A' }]);
  assert(transcript.tools.a.isError);
  assert.equal(transcript.tools.b.durationMs, 10);
  assert.equal(transcript.tools.a.startedAtMs, 1_000);
  assert.equal(transcript.tools.a.completedAtMs, 6_000);
});


test('turn-clock events are replayable without resetting elapsed time', () => {
  const event: CanvasAgentEvent = { type: 'agent_start', startedAtMs: 12_345 };
  const first = reduceTranscript(emptyTranscript(), event);
  const replay = reduceTranscript(emptyTranscript(), event);
  assert.equal(first.runStartedAt, 12_345);
  assert.deepEqual(first, replay);
  assert.equal(reduceTranscript(emptyTranscript(), { type: 'agent_start' }).runStartedAt, undefined);
  assert.equal(reduceTranscript(first, { type: 'agent_settled', endedAtMs: 23_456 }).runEndedAt, 23_456);
});
