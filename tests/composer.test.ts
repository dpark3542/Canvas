import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promptImages, promptInput, splitAnnotatedPrompt } from '../server/input.ts';
import { locateQuote } from '../src/annotations.ts';
import { conversationTurns, messageKey } from '../src/turns.ts';
import { annotatedPrompt, annotationHeader, type Assistant, type Message } from '../shared.ts';
import { testPng as png } from './image.ts';
const assistant: Assistant = { role: 'assistant', content: [], timestamp: 2, api: 'openai-completions', provider: 'test', model: 'test', stopReason: 'stop', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };

test('annotations-only and image-only prompts are accepted; empty prompts stay invalid', () => {
  const note = { quote: 'A quoted <script> & a sentence.', comment: 'Please explain this.', source: 'Codex message · 5' };
  const command = promptInput({ message: '', annotations: [note] });
  assert.equal(command.type, 'prompt');
  assert.equal(command.message, '');
  assert.deepEqual(command.annotations, [note]);
  assert.equal(promptInput({ message: 'hello' }).message, 'hello');
  assert.equal(promptInput({ message: 'More context', annotations: [note] }).message, 'More context');
  const image = { type: 'image', data: png, mimeType: 'image/png' };
  assert.deepEqual(promptInput({ message: '', images: [image] }), { type: 'prompt', message: '', images: [image] });
  assert.equal(promptInput({ message: '  ', images: [image] }).message, '');
  assert.throws(() => promptInput({ message: '', images: [] }), /Missing message/);
  assert.throws(() => promptInput({ message: '', annotations: [] }), /Missing message/);
  assert.throws(() => promptInput({ message: '', annotations: [{ ...note, comment: ' ' }] }), /annotation/);
  assert.throws(() => promptInput({ message: 'hi', annotations: Array(33).fill(note) }), /32/);
  assert.throws(() => promptInput({ message: 'hi', annotations: [{ ...note, quote: 'x'.repeat(16001) }] }), /annotation/);
});

test('sent annotations round-trip separately and older notes still decode', () => {
  const note = { quote: 'A quote with "marks" and\na break', comment: 'First line\n\n2. Not a separator', source: 'Codex message · 5' };
  const next = { quote: 'Another quote', comment: 'Another comment', source: 'You message · 2' };
  const message = `Keep this exact.\n\n${annotationHeader}\n\nNot a section. `;
  assert.deepEqual(splitAnnotatedPrompt(annotatedPrompt(message, [note, next])), { message, annotations: [note, next] });
  assert.deepEqual(splitAnnotatedPrompt(annotatedPrompt('', [note])), { message: '', annotations: [note] });
  const legacy = `Old text\n\n${annotationHeader}\n\n1. ${note.source}\nQuoted text: ${JSON.stringify(note.quote)}\nMy comment: ${note.comment}\n\n2. ${next.source}\nQuoted text: ${JSON.stringify(next.quote)}\nMy comment: ${next.comment}`;
  assert.deepEqual(splitAnnotatedPrompt(legacy), { message: 'Old text', annotations: [note, next] });
  assert.deepEqual(splitAnnotatedPrompt(message), { message });
});
test('native prompt streaming modes are whitelisted without changing ordinary prompts', () => {
  assert.deepEqual(promptInput({ message: 'Redirect', streamingBehavior: 'steer', id: 'ignored' }), { type: 'prompt', message: 'Redirect', streamingBehavior: 'steer' });
  assert.equal(promptInput({ message: 'Later', streamingBehavior: 'followUp' }).streamingBehavior, 'followUp');
  assert.deepEqual(promptInput({ message: 'Plain', streamingBehavior: 'invalid' }), { type: 'prompt', message: 'Plain' });
});

test('image inputs are bounded, format checked, and projected to native image fields only', () => {
  const image = { type: 'image', data: png, mimeType: 'image/png', privateName: 'not sent', id: 'ui-only' };
  assert.deepEqual(promptImages([image]), [{ type: 'image', data: png, mimeType: 'image/png' }]);
  assert.throws(() => promptImages([{ ...image, mimeType: 'image/svg+xml' }]), /Invalid/);
  assert.throws(() => promptImages([{ ...image, mimeType: 'image/jpeg' }]), /format/);
  assert.throws(() => promptImages([{ ...image, data: '<html>' }]), /Invalid/);
  assert.throws(() => promptImages([{ ...image, data: 'A'.repeat(12 * 1024 * 1024) }]), /limit/);
  assert.throws(() => promptImages(Array(7).fill(image)), /6 images/);
});

test('quote anchors survive preceding text changes and disambiguate repeated text', () => {
  const anchor = { start: 7, end: 11, quote: 'text', prefix: 'second ', suffix: ' here' };
  assert.deepEqual(locateQuote('second text here', anchor), { start: 7, end: 11 });
  assert.deepEqual(locateQuote('first text there; second text here', anchor), { start: 25, end: 29 });
  assert.equal(locateQuote('The excerpt has changed.', anchor), undefined);
  assert.equal(locateQuote('anything', { ...anchor, quote: '' }), undefined);
});

test('Worked batches preserve prose boundaries, merge adjacent native activity, and choose the latest active step', () => {
  const user: Message = { role: 'user', content: 'hello', timestamp: 1 };
  const first: Message = { ...assistant, content: [{ type: 'thinking', thinking: 'Earlier' }, { type: 'toolCall', id: 'read', name: 'read', arguments: {} }], stopReason: 'toolUse' };
  const last: Message = { ...assistant, timestamp: 3, stopReason: 'pending', content: [{ type: 'thinking', thinking: 'Latest' }] };
  const initial = conversationTurns([user, first, last], 0, {}, true, new Map());
  assert.equal(initial.turns.length, 1); assert.equal(initial.turns[0].steps.length, 3);
  assert.equal(initial.turns[0].groups.length, 1, 'Adjacent assistant activity belongs to one Worked batch.');
  assert.equal(initial.groupsByMessage.get(2), undefined, 'The batch remains anchored before its first action.');
  assert.equal(initial.turns[0].active, `${messageKey(last, 2)}|0`);
  const streamingAnswer: Message = { ...last, content: [...last.content, { type: 'text', text: 'Answer' }] };
  assert.equal(conversationTurns([user, first, streamingAnswer], 0, {}, true, initial.membership).turns[0].active, undefined, 'Earlier reasoning closes when the answer begins.');
  const ending = conversationTurns([user, first, { ...last, stopReason: 'stop' }], 0, {}, false, initial.membership);
  assert.equal(ending.turns[0].active, undefined);
  const recent = conversationTurns([first, last], 1, {}, false, new Map());
  const prepended = conversationTurns([user, first, last], 0, {}, false, recent.membership);
  assert.equal(prepended.turns[0].id, recent.turns[0].id, 'Loading the preceding prompt cannot reset disclosure state.');
  const hiddenStart: Message = { ...assistant, timestamp: 8, content: [{ type: 'toolCall', id: 'hidden-start', name: 'read', arguments: {} }] };
  const visibleContinuation: Message = { ...assistant, timestamp: 9, content: [{ type: 'thinking', thinking: 'Continued work.' }] };
  const partialBatch = conversationTurns([visibleContinuation], 2, {}, false, new Map());
  const revealedBatch = conversationTurns([user, hiddenStart, visibleContinuation], 0, {}, false, partialBatch.membership);
  assert.equal(revealedBatch.turns[0].groups[0].id, partialBatch.turns[0].groups[0].id, 'Prepending a batch start preserves an open continuation disclosure.');
  const two = conversationTurns([user, first, { ...user, timestamp: 4 }, { ...last, timestamp: 5 }], 0, {}, true, new Map());
  assert.equal(two.turns.length, 2); assert.equal(two.turns[0].active, undefined);
  const mixed: Message = { ...assistant, timestamp: 6, stopReason: 'toolUse', content: [{ type: 'text', text: 'Keep this agent message visible.' }, { type: 'thinking', thinking: 'Private work.' }, { type: 'toolCall', id: 'mixed', name: 'read', arguments: {} }] };
  assert.deepEqual(conversationTurns([user, mixed], 0, {}, false, new Map()).turns[0].steps.map(step => step.block), [1, 2], 'Assistant prose is not hidden inside Worked.');
  const interleaved: Message = { ...assistant, timestamp: 7, content: [
    { type: 'toolCall', id: 'before-a', name: 'read', arguments: {} }, { type: 'text', text: 'Text A' },
    { type: 'thinking', thinking: 'Between A and B' }, { type: 'toolCall', id: 'before-b', name: 'read', arguments: {} }, { type: 'text', text: 'Text B' },
  ] };
  const ordered = conversationTurns([user, interleaved], 0, {}, false, new Map());
  assert.deepEqual(ordered.groupsByMessage.get(1)?.map(group => [group.start, group.steps.map(step => step.block)]), [[0, [0]], [2, [2, 3]]], 'Each prose boundary creates a distinct Worked batch in native order.');
});
