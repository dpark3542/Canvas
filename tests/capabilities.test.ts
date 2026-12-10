import { test } from 'node:test';
import assert from 'node:assert/strict';
import { capabilityMentions, matchCapabilityMentions, moveCapabilities, type CapabilitySelection } from '../capabilities.ts';
import { resolveCapabilities, restoreCapabilities } from '../server/capabilities.ts';
import { FakeCodex } from './fake-codex.ts';

const skill: CapabilitySelection = { kind: 'skill', id: '/fixture/.agents/skills/imagegen/SKILL.md', name: 'imagegen', start: 0 };

test('keeps the selected capability attached to the same token as the draft is edited', () => {
  assert.deepEqual(moveCapabilities([skill], '/imagegen hello', '✨ /imagegen hello'), [{ ...skill, start: 2 }]);
  assert.deepEqual(moveCapabilities([skill], '/imagegen hello', '/imagegen-new hello'), []);
  assert.deepEqual(moveCapabilities([skill], '/imagegen hello', 'hello'), []);
});

test('uses Codex byte ranges and rejects unlisted skill paths', async () => {
  const codex = new FakeCodex();
  const message = '✨ /imagegen hello';
  const resolved = await resolveCapabilities(codex, '/fixture', message, [{ ...skill, start: 2 }]);
  assert.deepEqual(resolved.inputs, [{ type: 'skill', name: 'imagegen', path: skill.id }]);
  assert.deepEqual(resolved.elements[0].byteRange, { start: 4, end: 13 });
  assert.deepEqual(restoreCapabilities({ text_elements: resolved.elements }, message), resolved.tags);
  await assert.rejects(resolveCapabilities(codex, '/fixture', message, [{ ...skill, id: '/outside/SKILL.md', start: 2 }]), /no longer available/);
});

test('resolves exact skill and plugin names, but not goal, paths, code or math', async () => {
  const codex = new FakeCodex();
  const message = [
    'Use /imagegen. Then /fixture-docs.',
    '/imagege /imagegen-off /goal /imagegen/config /imagegen.md https://imagegen',
    '`/imagegen` \\/imagegen',
    '```sh', 'echo /imagegen', '```', '~~~sh', 'echo /imagegen', '~~~',
    '$imagegen$ $x /imagegen$ $$ /imagegen $$ \\(x /imagegen\\) \\[ /imagegen \\]',
  ].join('\n');
  const resolved = await resolveCapabilities(codex, '/fixture', message);
  assert.deepEqual(resolved.tags.map(tag => [tag.name, tag.start]), [['imagegen', 4], ['fixture-docs', 20]]);
  assert.deepEqual(resolved.inputs, [{ type: 'skill', name: 'imagegen', path: skill.id },
    { type: 'mention', name: 'fixture-docs', path: 'plugin://fixture-docs@fixture' }]);
  assert.deepEqual(capabilityMentions('Working through $x /', true), []);
});

test('an ambiguous slash token needs a choice, and goal cannot be used as a capability', () => {
  const catalog = [
    { ...skill, label: 'Image Gen', description: '' },
    { kind: 'plugin' as const, id: 'imagegen@fixture', name: 'imagegen', label: 'Image Plugin', description: '' },
    { kind: 'skill' as const, id: 'goal', name: 'goal', label: 'Goal Skill', description: '' },
  ];
  assert.deepEqual(matchCapabilityMentions(capabilityMentions('/imagegen /goal'), catalog, []), []);
});

test('retains legacy dollar metadata only when restoring existing messages', async () => {
  const codex = new FakeCodex();
  const message = '✨ $imagegen';
  const tag = { ...skill, start: 2, label: 'Image Gen' };
  const element = { byteRange: { start: 4, end: 13 }, placeholder: 'canvas-capability:' + JSON.stringify(tag) };
  assert.deepEqual(restoreCapabilities({ text_elements: [element] }, message), [tag]);
  const none = await resolveCapabilities(codex, '/fixture', message, [tag]);
  assert.deepEqual(none.inputs, []);
  assert.equal(codex.requests.length, 0);
});

test('skill argument boundaries survive edits and persist separately from native skill inputs', async () => {
  const message = '✨ /imagegen a 🐈 /fixture-docs then explain';
  const tag = { ...skill, start: message.indexOf('/imagegen'), argumentEnd: message.indexOf(' then') };
  const resolved = await resolveCapabilities(new FakeCodex(), '/fixture', message, [tag]);
  assert.equal(resolved.tags.length, 1, 'a slash inside the argument is literal text');
  assert.equal(resolved.tags[0].argumentEnd, tag.argumentEnd);
  assert.deepEqual(resolved.inputs, [{ type: 'skill', name: 'imagegen', path: skill.id }]);
  assert.deepEqual(restoreCapabilities({ text_elements: resolved.elements }, message), resolved.tags);
  const edited = message.replace('a 🐈', 'two 🐈');
  assert.deepEqual(moveCapabilities([tag], message, edited), [{ ...tag, argumentEnd: tag.argumentEnd + 2 }]);
  const boundary = message.slice(0, tag.argumentEnd);
  assert.deepEqual(moveCapabilities([tag], boundary, boundary + ' outside'), [tag]);
  assert.deepEqual(moveCapabilities([tag], boundary, boundary + ' inside', tag.start), [{ ...tag, argumentEnd: tag.argumentEnd + 7 }]);
});
