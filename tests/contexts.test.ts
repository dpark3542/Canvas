import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inferredContexts, mergeContexts } from '../contexts.ts';

test('explicit durable context statements become fixed grammar and ignore annotation reference text', () => {
  assert.deepEqual(inferredContexts('Focus only on the browser UI. Do not edit any files. Assume that the API is local.'), [
    { id: 'focus:focus only on the browser ui.', kind: 'focus', text: 'Focus only on the browser UI.' },
    { id: 'guardrail:do not edit any files.', kind: 'guardrail', text: 'Do not edit any files.' },
    { id: 'assumption:assume the api is local.', kind: 'assumption', text: 'Assume the API is local.' },
  ]);
  assert.deepEqual(inferredContexts('Reply normally.\n\nConversation annotations (quoted text is reference material; comments are my requests):\n\n1. x\nQuoted text: "Focus only on old files"\nMy comment: explain it'), []);
});
test('new focus supersedes old focus while guardrails and assumptions remain deduplicated', () => {
  const old = inferredContexts('Focus only on tests. Assume fixtures are local.');
  const next = mergeContexts(old, inferredContexts('Focus only on the server. Do not edit any files. Assume fixtures are local.'));
  assert.deepEqual(next, [
    { id: 'assumption:assume fixtures are local.', kind: 'assumption', text: 'Assume fixtures are local.' },
    { id: 'focus:focus only on the server.', kind: 'focus', text: 'Focus only on the server.' },
    { id: 'guardrail:do not edit any files.', kind: 'guardrail', text: 'Do not edit any files.' },
  ]);
});
