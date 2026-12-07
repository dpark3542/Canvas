import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveCapabilities, type CapabilitySelection } from '../capabilities.ts';
import { resolveCapabilities, restoreCapabilities } from '../server/capabilities.ts';
import { FakeCodex } from './fake-codex.ts';

const skill: CapabilitySelection = { kind: 'skill', id: '/fixture/.agents/skills/imagegen/SKILL.md', name: 'imagegen', start: 0 };

test('keeps the selected capability attached to the same token as the draft is edited', () => {
  assert.deepEqual(moveCapabilities([skill], '$imagegen hello', '✨ $imagegen hello'), [{ ...skill, start: 2 }]);
  assert.deepEqual(moveCapabilities([skill], '$imagegen hello', '$imagegen-new hello'), []);
  assert.deepEqual(moveCapabilities([skill], '$imagegen hello', 'hello'), []);
});

test('uses Codex byte ranges and rejects unlisted skill paths', async () => {
  const codex = new FakeCodex();
  const message = '✨ $imagegen hello';
  const resolved = await resolveCapabilities(codex, '/fixture', message, [{ ...skill, start: 2 }]);
  assert.deepEqual(resolved.inputs, [{ type: 'skill', name: 'imagegen', path: skill.id }]);
  assert.deepEqual(resolved.elements[0].byteRange, { start: 4, end: 13 });
  assert.deepEqual(restoreCapabilities({ text_elements: resolved.elements }, message), resolved.tags);
  await assert.rejects(resolveCapabilities(codex, '/fixture', message, [{ ...skill, id: '/outside/SKILL.md', start: 2 }]), /no longer available/);
});

test('automatically resolves complete installed skill names without touching literals or prefixes', async () => {
  const codex = new FakeCodex();
  const message = ['Use $imagegen.', '$imagege $imagegen-off `$imagegen` $$imagegen', '\\$imagegen', '```sh', 'echo `date` $imagegen', '```', '~~~sh', 'echo ``date`` $imagegen', '~~~'].join('\n');
  const resolved = await resolveCapabilities(codex, '/fixture', message);
  assert.deepEqual(resolved.tags, [{ ...skill, start: 4, label: 'Image Gen' }]);
  assert.deepEqual(resolved.inputs, [{ type: 'skill', name: 'imagegen', path: skill.id }]);
});
