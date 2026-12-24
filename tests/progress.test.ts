import assert from 'node:assert/strict';
import test from 'node:test';
import { completionWindowDuration, observeProgressCompletions, observeProgressStep, parseProgress, progressChecklistRows, progressPlan } from '../progress.ts';

test('only structured native statuses and bounded labels are accepted', () => {
  assert.deepEqual(parseProgress([{ step: ' Test ', status: 'inProgress' }]), [{ step: 'Test', status: 'inProgress' }]);
  assert.equal(parseProgress([{ step: 'Test', status: 'in_progress' }]), undefined);
  assert.equal(parseProgress([{ step: ' ', status: 'pending' }]), undefined);
  assert.equal(parseProgress([{ step: 'x'.repeat(301), status: 'pending' }]), undefined);
  assert.deepEqual(parseProgress([]), []);
});

test('one canonical active group has one timed interval', () => {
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
    { steps: ['Implement', 'Verify'], startedAtMs: 30, completedAtMs: 40 },
    { step: 'Verify', startedAtMs: 40, completedAtMs: 60 },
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
  assert.deepEqual(reopened.batches[0], { steps: ['A'], startedAtMs:100, completedAtMs:125, shared:true });
  assert.deepEqual(progressChecklistRows(reopened.steps, reopened.batches).map(row => row.names), [['A'], ['C'], ['B']]);
});

test('canonical plan preserves all native labels with no more than one active group', () => {
  const states = ['completed', 'inProgress', 'pending'] as const;
  for (const a of states) for (const b of states) for (const c of states) {
    const steps = [{ step: 'A', status: a }, { step: 'B', status: b }, { step: 'C', status: c }];
    const plan = progressPlan(steps);
    assert.deepEqual(plan.active?.names ?? [], steps.filter(step => step.status === 'inProgress').map(step => step.step));
    const rows = progressChecklistRows(steps, []);
    assert(rows.filter(row => row.status === 'inProgress').length <= 1);
    assert.deepEqual(rows.flatMap(row => row.names).sort(), ['A', 'B', 'C']);
  }
  const ambiguous = [{step:'A',status:'completed' as const},{step:'A',status:'completed' as const},{step:'B',status:'completed' as const}];
  assert.deepEqual(progressChecklistRows(ambiguous,[{steps:['A','B'],completedAtMs:10}]).flatMap(row => row.names), ['A','A','B']);
});

test('first completion uses observed turn start; later completions retain their measured windows', () => {
  const first = observeProgressCompletions(undefined,[{step:'A',status:'completed'},{step:'B',status:'completed'},{step:'C',status:'pending'}],5000,1000);
  assert.deepEqual(first.batches,[{steps:['A','B'],startedAtMs:1000,completedAtMs:5000}]);
  const second = observeProgressCompletions(first,[{step:'A',status:'completed'},{step:'B',status:'completed'},{step:'C',status:'completed'}],9000,1000);
  assert.deepEqual(second.batches[1],{steps:['C'],startedAtMs:5000,completedAtMs:9000});
  assert.equal(completionWindowDuration(second.batches),8000);
  assert.equal(completionWindowDuration([{steps:['A'],startedAtMs:100,completedAtMs:200},{steps:['B'],startedAtMs:150,completedAtMs:250}]),150);
  assert.equal(completionWindowDuration([{steps:['Legacy'],completedAtMs:100}]),undefined);
});
test('duplicate completed names each retain a timed occurrence without dropping labels', () => {
  const steps = [{step:'A',status:'completed' as const},{step:'A',status:'completed' as const},{step:'B',status:'inProgress' as const}];
  const observation = observeProgressCompletions(undefined,steps,4000,1000);
  assert.deepEqual(observation.batches,[{steps:['A','A'],startedAtMs:1000,completedAtMs:4000}]);
  const rows = progressChecklistRows(steps,observation.batches);
  assert.deepEqual(rows.map(row=>row.names),[['A','A'],['B']]);
  assert.equal(completionWindowDuration([rows[0].batch!]),3000);
});

test('all canonical completed rows remain timed through arbitrary replacement snapshots', () => {
  const statuses = ['pending','inProgress','completed'] as const;
  const snapshots = statuses.flatMap(a=>statuses.flatMap(b=>statuses.map(c=>[{step:'A',status:a},{step:'A',status:b},{step:'B',status:c}])));
  for (const first of snapshots) for (const second of snapshots) {
    const prior = observeProgressCompletions(undefined,first,1000,0);
    const next = observeProgressCompletions(prior,second,2000,0);
    const rows = progressPlan(second,next.batches).completed;
    assert.equal(rows.flatMap(row=>row.names).length,second.filter(step=>step.status==='completed').length);
    assert(rows.every(row=>row.batch && completionWindowDuration([row.batch]) !== undefined));
  }
});
