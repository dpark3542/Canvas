import assert from 'node:assert/strict';
import test from 'node:test';
import { observeProgressStep, parseProgress } from '../progress.ts';

test('only structured native statuses and bounded labels are accepted', () => {
  assert.deepEqual(parseProgress([{ step: ' Test ', status: 'inProgress' }]), [{ step: 'Test', status: 'inProgress' }]);
  assert.equal(parseProgress([{ step: 'Test', status: 'in_progress' }]), undefined);
  assert.equal(parseProgress([{ step: ' ', status: 'pending' }]), undefined);
  assert.equal(parseProgress([{ step: 'x'.repeat(301), status: 'pending' }]), undefined);
  assert.deepEqual(parseProgress([]), []);
});

test('only observed single active steps have timed intervals', () => {
  const active = (step: string) => ({ step, status: 'inProgress' as const });
  let intervals = observeProgressStep([], [{ step: 'Already done', status: 'completed' }, active('Inspect')], 10);
  assert.equal(observeProgressStep(intervals, [active('Inspect')], 15), intervals);
  intervals = observeProgressStep(intervals, [active('Implement')], 20);
  intervals = observeProgressStep(intervals, [active('Implement'), active('Verify')], 30);
  intervals = observeProgressStep(intervals, [active('Verify'), { step: 'Verify', status: 'pending' }], 40);
  intervals = observeProgressStep(intervals, [active('Verify')], 50);
  intervals = observeProgressStep(intervals, [], 60);
  assert.deepEqual(intervals, [
    { step: 'Inspect', startedAtMs: 10, completedAtMs: 20 },
    { step: 'Implement', startedAtMs: 20, completedAtMs: 30 },
    { step: 'Verify', startedAtMs: 50, completedAtMs: 60 },
  ]);
});
