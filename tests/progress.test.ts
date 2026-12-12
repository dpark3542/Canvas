import assert from 'node:assert/strict';
import test from 'node:test';
import { parseProgress } from '../progress.ts';

test('only structured native statuses and bounded labels are accepted', () => {
  assert.deepEqual(parseProgress([{ step: ' Test ', status: 'inProgress' }]), [{ step: 'Test', status: 'inProgress' }]);
  assert.equal(parseProgress([{ step: 'Test', status: 'in_progress' }]), undefined);
  assert.equal(parseProgress([{ step: ' ', status: 'pending' }]), undefined);
  assert.equal(parseProgress([{ step: 'x'.repeat(301), status: 'pending' }]), undefined);
  assert.deepEqual(parseProgress([]), []);
});
