import assert from 'node:assert/strict';
import test from 'node:test';
import { observeProgressCompletions, observeProgressStep, parseProgress, progressChecklistRows } from '../progress.ts';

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

test('records completion batches without relabeling earlier windows or inventing pre-plan time', () => {
  const plan = (steps: Record<string, 'pending' | 'inProgress' | 'completed'>) =>
    Object.entries(steps).map(([step, status]) => ({ step, status }));
  const first = observeProgressCompletions(undefined, plan({ Earlier: 'completed', A: 'pending', B: 'pending', C: 'pending' }), 100);
  assert.deepEqual(first.batches, [{ steps: ['Earlier'], completedAtMs: 100, startedAtMs: undefined }]);
  assert.equal(observeProgressCompletions(first, first.steps, 110), first);
  const grouped = observeProgressCompletions(first, plan({ Earlier: 'completed', A: 'completed', B: 'completed', C: 'inProgress' }), 125);
  assert.deepEqual(grouped.batches[1], { steps: ['A', 'B'], startedAtMs: 100, completedAtMs: 125 });
  const done = observeProgressCompletions(grouped, plan({ Earlier: 'completed', A: 'completed', B: 'completed', C: 'completed' }), 160);
  assert.deepEqual(progressChecklistRows(done.steps, done.batches).map(row => row.names), [['Earlier'], ['A', 'B'], ['C']]);
  const reopened = observeProgressCompletions(done, plan({ A: 'completed', B: 'pending', C: 'completed' }), 180);
  assert.deepEqual(reopened.batches[0], { steps: ['A'], completedAtMs: 125 });
  assert.deepEqual(progressChecklistRows(reopened.steps, reopened.batches).map(row => row.names), [['A'], ['C'], ['B']]);
});
