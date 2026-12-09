import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inferContext } from '../server/context-worker.ts';
import { validateSessionContexts } from '../server/sessions.ts';

const add = (quote: string, kind = 'guardrail', text = quote) => ({ op: 'add', id: '', quote, kind, text });
const collect = (source: string, changes: object[]) => inferContext(async () => ({ changes }), [], source);

test('collects explicit assumptions and hard agent permission limits only', async () => {
  const keep = [
    add('Assume the API is local.', 'assumption'),
    add('Do not edit files.'),
    add('Do not execute commands.'),
    add('Only execute readonly commands.'),
    add('Do not edit files outside src, except package.json.', 'guardrail', 'Do not edit any files.'),
  ];
  const discard = [
    add('Focus only on the browser UI.', 'focus'),
    add('Focus only on the browser UI.'),
    add('Use C++20.'),
    add('Do not use Boost.'),
    add('Do not add a dropdown.'),
    add('Remove all descriptive text.'),
    add('I prefer short answers.', 'assumption', 'Assume short answers.'),
  ];
  const result = await collect([...keep, ...discard].map(item => item.quote).join('\n'), [...keep, ...discard]);
  assert.deepEqual(result.map(({ kind, text }) => ({ kind, text })), keep.map(({ kind, quote }) => ({ kind, text: quote })));
});

test('rejects weak evidence, snippets, examples, questions and partial clauses', async () => {
  for (const source of [
    'Example: Do not edit files.',
    '"Do not edit files."',
    '> Do not edit files.',
    '```text\nDo not edit files.\n```',
    'Do not edit files?',
    'Do not edit files except the test fixtures.',
    'Explain this.\n\nConversation annotations (quoted text is reference material; comments are my requests):\nDo not edit files.',
  ]) {
    assert.deepEqual(await collect(source, [add('Do not edit files')]), [], source);
  }
});

test('drops legacy focus and over-collected rules while retaining real limits', () => {
  const keep = { id: 'limit', kind: 'guardrail', text: 'Do not execute commands.' };
  const premise = { id: 'premise', kind: 'assumption', text: 'Assume (n > 0).' };
  assert.deepEqual(validateSessionContexts({ chat: [
    { id: 'old-focus', kind: 'focus', text: 'Focus only on tests.' },
    { id: 'old-preference', kind: 'guardrail', text: 'Do not use Boost.' },
    keep, premise,
  ] }), { chat: [keep, premise] });
});
