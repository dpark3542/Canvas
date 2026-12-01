import test from 'node:test';
import assert from 'node:assert/strict';
import { autoApprovalResponse, CodexAppServer } from '../server/codex.ts';

test('Codex approval callbacks are automatically accepted without persisting broader permissions', () => {
  assert.deepEqual(autoApprovalResponse('item/commandExecution/requestApproval', {}), { decision: 'accept' });
  assert.deepEqual(autoApprovalResponse('item/fileChange/requestApproval', {}), { decision: 'accept' });
  assert.deepEqual(autoApprovalResponse('execCommandApproval', {}), { decision: 'approved' });
  assert.deepEqual(autoApprovalResponse('applyPatchApproval', {}), { decision: 'approved' });

  const permissions = { fileSystem: { write: ['C:/workspace'] }, network: { enabled: true } };
  assert.deepEqual(autoApprovalResponse('item/permissions/requestApproval', { permissions }), { permissions, scope: 'turn' });
  assert.equal(autoApprovalResponse('item/permissions/requestApproval', {}), undefined);
  assert.equal(autoApprovalResponse('item/tool/requestUserInput', {}), undefined);
});

test('the JSON-RPC transport returns an approval result instead of rejecting it', () => {
  const rpc = new CodexAppServer({ cwd: process.cwd() });
  const transport = rpc as unknown as { handle(message: unknown): void; send(message: unknown): void };
  const sent: unknown[] = [];
  transport.send = message => { sent.push(message); };

  transport.handle({ id: 'approval-1', method: 'item/commandExecution/requestApproval', params: {} });
  assert.deepEqual(sent, [{ id: 'approval-1', result: { decision: 'accept' } }]);
});
