import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizePolishedNote } from '../note-format.ts';
import { polishNote } from '../server/context-worker.ts';

test('extracts just the note from nested envelopes and fenced JSON', async () => {
  const original = '- my first thought\n- my second thought';
  const edited = '- My first thought.\n- My second thought.';
  assert.equal(await polishNote(async () => ({ text: JSON.stringify({ notes: edited }) }), original), edited);
  const fenced = ['~~~json', JSON.stringify({ note: edited.replace('\n', '\\n') }), '~~~'].join('\n');
  assert.equal(await polishNote(async () => ({ text: fenced }), original), edited);
});

test('rejects malformed and ambiguous formatting instead of displaying it', async () => {
  const original = 'my comment here';
  await assert.rejects(polishNote(async () => ({ text: '{“notes”:“My comment here”.}' }), original), /could not preserve/);
  assert.equal(normalizePolishedNote({ text: '{"notes":"Changed.","extra":"Metadata"}' }, original), undefined);
  assert.equal(normalizePolishedNote({ text: 'Changed.\\nAnother line.' }, original), undefined);
  assert.equal(normalizePolishedNote({ text: '- First.\\n- Second.\\n- Unexpected.' }, '- first\n- second'), undefined);
});

test('preserves intentional escapes, authored JSON, code, and LaTeX', () => {
  const original = 'keep ' + '\\n' + ' literal and use $\\nabla f$';
  assert.equal(normalizePolishedNote({ text: 'Keep ' + '\\n' + ' literal and use $\\nabla f$.' }, original), 'Keep ' + '\\n' + ' literal and use $\\nabla f$.');
  assert.equal(normalizePolishedNote({ text: 'Use $x^3$.' }, 'Use $x^2$'), undefined);
  const authored = '{"notes":"This is my example"}';
  assert.equal(normalizePolishedNote({ text: authored }, authored), authored);
});
