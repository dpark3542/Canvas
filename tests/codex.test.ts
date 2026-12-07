import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalTransportFixture } from './codex-approval-fixture.ts';

const command = 'item/commandExecution/requestApproval';
const request = { threadId: 'thread-1', turnId: 'turn-1', itemId: 'item-1', command: 'printf test' };

test('native approvals are denied without a UI, and unsupported requests fail closed', () => {
  const { transport, sent } = approvalTransportFixture();
  transport.handle({ id: 'approval-1', method: command, params: request });
  assert.deepEqual(sent, [{ id: 'approval-1', result: { decision: 'decline' } }]);
  transport.handle({ id: 'unsupported', method: 'execCommandApproval', params: {} });
  transport.handle({ id: 'missing', method: command, params: {} });
  for (const item of sent.slice(1)) assert(Object.hasOwn(item as object, 'error'));
});

test('approval decisions apply once to the exact live thread request', () => {
  const { rpc, transport, sent } = approvalTransportFixture();
  rpc.onApprovals(() => {});
  transport.handle({ id: 'native-1', method: command, params: request });
  transport.handle({ id: 'native-1', method: command, params: request });
  assert.equal(sent.length, 0);
  const [card, duplicate] = rpc.getApprovals('thread-1');
  assert.equal(duplicate, undefined);
  assert.notEqual(card.id, 'native-1');
  assert.equal(card.command, request.command);
  assert.equal(rpc.answerApproval('different-thread', card.id, 'allow'), false);
  assert.equal(rpc.answerApproval('thread-1', card.id, 'allow'), true);
  assert.equal(rpc.answerApproval('thread-1', card.id, 'allow'), false);
  assert.deepEqual(sent, [{ id: 'native-1', result: { decision: 'accept' } }]);
});

test('does not offer session-wide or unsupported choices; permission grants are turn-scoped', () => {
  const { rpc, transport, sent } = approvalTransportFixture();
  rpc.onApprovals(() => {});
  transport.handle({ id: 13, method: command, params: { ...request, availableDecisions: ['acceptForSession', 'cancel'] } });
  const [card] = rpc.getApprovals('thread-1');
  assert.equal(card.canAllow, false);
  assert.equal(rpc.answerApproval('thread-1', card.id, 'allow'), false);
  assert.equal(rpc.answerApproval('thread-1', card.id, 'deny'), true);
  const permissions = { network: { enabled: true } };
  transport.handle({ id: 14, method: 'item/permissions/requestApproval', params: { ...request, permissions: { ...permissions, fileSystem: null } } });
  assert.equal(rpc.answerApproval('thread-1', rpc.getApprovals('thread-1')[0].id, 'allow'), true);
  transport.handle({ id: 15, method: 'item/fileChange/requestApproval', params: { ...request, grantRoot: '/workspace' } });
  assert.equal(rpc.answerApproval('thread-1', rpc.getApprovals('thread-1')[0].id, 'allow'), false);
  assert.equal(rpc.answerApproval('thread-1', rpc.getApprovals('thread-1')[0].id, 'deny'), true);
  transport.handle({ id: 16, method: 'item/fileChange/requestApproval', params: request });
  assert.equal(rpc.answerApproval('thread-1', rpc.getApprovals('thread-1')[0].id, 'allow'), true);
  assert.deepEqual(sent, [
    { id: 13, result: { decision: 'cancel' } },
    { id: 14, result: { permissions, scope: 'turn' } },
    { id: 15, result: { decision: 'decline' } },
    { id: 16, result: { decision: 'accept' } },
  ]);
});

test('native resolution, turn end, and transport failure invalidate stale controls', () => {
  const { rpc, transport, sent } = approvalTransportFixture();
  rpc.onApprovals(() => {});
  for (const [id, update] of [
    [1, { method: 'serverRequest/resolved', params: { threadId: 'thread-1', requestId: 1 } }],
    [2, { method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1' } } }],
  ] as const) {
    transport.handle({ id, method: command, params: request });
    const [card] = rpc.getApprovals('thread-1');
    transport.handle(update);
    assert.equal(rpc.answerApproval('thread-1', card.id, 'allow'), false);
  }
  transport.handle({ id: 3, method: command, params: request });
  transport.fail(new Error('mock connection lost'));
  assert.deepEqual(rpc.getApprovals('thread-1'), []);
  assert.deepEqual(sent, []);
});
