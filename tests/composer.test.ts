import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promptImages, promptInput, splitAnnotatedPrompt } from '../server/input.ts';
import { locateQuote } from '../src/annotations.ts';
import { checklistActivityRows, checklistRowDuration, conversationTurns, messageKey, workState } from '../src/turns.ts';
import { annotatedPrompt, annotationHeader, type Assistant, type Message, type Transcript } from '../shared.ts';
import { testPng as png } from './image.ts';
const assistant: Assistant = { role: 'assistant', content: [], timestamp: 2, api: 'openai-completions', provider: 'test', model: 'test', stopReason: 'stop', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };

test('annotations-only and image-only prompts are accepted; empty prompts stay invalid', () => {
  const note = { quote: 'A quoted <script> & a sentence.', comment: 'Please explain this.', source: 'Codex message · 5' };
  const command = promptInput({ message: '', annotations: [note] });
  assert.equal(command.type, 'prompt');
  assert.equal(command.message, '');
  assert.deepEqual(command.annotations, [note]);
  assert.equal(promptInput({ message: 'hello' }).message, 'hello');
  assert.equal(promptInput({ message: 'More context', annotations: [note] }).message, 'More context');
  const image = { type: 'image', data: png, mimeType: 'image/png' };
  assert.deepEqual(promptInput({ message: '', images: [image] }), { type: 'prompt', message: '', images: [image] });
  assert.equal(promptInput({ message: '  ', images: [image] }).message, '');
  assert.throws(() => promptInput({ message: '', images: [] }), /Missing message/);
  assert.throws(() => promptInput({ message: '', annotations: [] }), /Missing message/);
  assert.throws(() => promptInput({ message: '', annotations: [{ ...note, comment: ' ' }] }), /annotation/);
  assert.throws(() => promptInput({ message: 'hi', annotations: Array(33).fill(note) }), /32/);
  assert.throws(() => promptInput({ message: 'hi', annotations: [{ ...note, quote: 'x'.repeat(16001) }] }), /annotation/);
});

test('sent annotations round-trip separately and older notes still decode', () => {
  const note = { quote: 'A quote with "marks" and\na break', comment: 'First line\n\n2. Not a separator', source: 'Codex message · 5' };
  const next = { quote: 'Another quote', comment: 'Another comment', source: 'You message · 2' };
  const message = `Keep this exact.\n\n${annotationHeader}\n\nNot a section. `;
  assert.deepEqual(splitAnnotatedPrompt(annotatedPrompt(message, [note, next])), { message, annotations: [note, next] });
  assert.deepEqual(splitAnnotatedPrompt(annotatedPrompt('', [note])), { message: '', annotations: [note] });
  const legacy = `Old text\n\n${annotationHeader}\n\n1. ${note.source}\nQuoted text: ${JSON.stringify(note.quote)}\nMy comment: ${note.comment}\n\n2. ${next.source}\nQuoted text: ${JSON.stringify(next.quote)}\nMy comment: ${next.comment}`;
  assert.deepEqual(splitAnnotatedPrompt(legacy), { message: 'Old text', annotations: [note, next] });
  assert.deepEqual(splitAnnotatedPrompt(message), { message });
});
test('annotation locations survive prompt round-trips and reject invalid spans', () => {
  const note = { quote: 'repeat', comment: 'This occurrence.', source: 'Codex message · 5', anchor: {
    sourceKey: 'assistant:123:5|0', start: 8, end: 14, prefix: 'repeat; ', suffix: '.',
  } };
  assert.deepEqual(promptInput({ message: 'Explain', annotations: [note] }).annotations, [note]);
  assert.deepEqual(splitAnnotatedPrompt(annotatedPrompt('Explain', [note])), { message: 'Explain', annotations: [note] });
  assert.throws(() => promptInput({ message: 'Explain', annotations: [{ ...note, anchor: { ...note.anchor, end: 15 } }] }), /location/);
});

test('native prompt streaming modes are whitelisted without changing ordinary prompts', () => {
  assert.deepEqual(promptInput({ message: 'Redirect', streamingBehavior: 'steer', id: 'ignored' }), { type: 'prompt', message: 'Redirect', streamingBehavior: 'steer' });
  assert.equal(promptInput({ message: 'Later', streamingBehavior: 'followUp' }).streamingBehavior, 'followUp');
  assert.deepEqual(promptInput({ message: 'Plain', streamingBehavior: 'invalid' }), { type: 'prompt', message: 'Plain' });
});

test('image inputs are bounded, format checked, and projected to native image fields only', () => {
  const image = { type: 'image', data: png, mimeType: 'image/png', privateName: 'not sent', id: 'ui-only' };
  assert.deepEqual(promptImages([image]), [{ type: 'image', data: png, mimeType: 'image/png' }]);
  assert.throws(() => promptImages([{ ...image, mimeType: 'image/svg+xml' }]), /Invalid/);
  assert.throws(() => promptImages([{ ...image, mimeType: 'image/jpeg' }]), /format/);
  assert.throws(() => promptImages([{ ...image, data: '<html>' }]), /Invalid/);
  assert.throws(() => promptImages([{ ...image, data: 'A'.repeat(12 * 1024 * 1024) }]), /limit/);
  assert.throws(() => promptImages(Array(7).fill(image)), /6 images/);
});

test('quote anchors survive preceding text changes and disambiguate repeated text', () => {
  const anchor = { start: 7, end: 11, quote: 'text', prefix: 'second ', suffix: ' here' };
  assert.deepEqual(locateQuote('second text here', anchor), { start: 7, end: 11 });
  assert.deepEqual(locateQuote('first text there; second text here', anchor), { start: 25, end: 29 });
  assert.equal(locateQuote('The excerpt has changed.', anchor), undefined);
  assert.equal(locateQuote('anything', { ...anchor, quote: '' }), undefined);
});

test('Worked batches preserve prose boundaries, merge adjacent native activity, and choose the latest active step', () => {
  const work = { busy: true, activity: 'Working' };
  const idle = { busy: false, activity: '' };
  const user: Message = { role: 'user', content: 'hello', timestamp: 1 };
  const first: Message = { ...assistant, content: [{ type: 'thinking', thinking: 'Earlier' }, { type: 'toolCall', id: 'read', name: 'read', arguments: {} }], stopReason: 'toolUse' };
  const last: Message = { ...assistant, timestamp: 3, stopReason: 'pending', content: [{ type: 'thinking', thinking: 'Latest' }] };
  const initial = conversationTurns([user, first, last], 0, work, new Map());
  assert.equal(initial.turns.length, 1); assert.equal(initial.turns[0].steps.length, 3);
  assert.equal(initial.turns[0].groups.length, 1, 'Adjacent assistant activity belongs to one Worked batch.');
  assert.equal(initial.assistantEntries.get(2), undefined, 'The batch remains anchored before its first action.');
  assert.deepEqual(workState(initial.turns[0].groups[0], initial.work), { kind: 'working', latest: { key: `${messageKey(last, 2)}|0`, message: 2, block: 0 } });
  const streamingAnswer: Message = { ...last, content: [...last.content, { type: 'text', text: 'Answer' }] };
  const answering = conversationTurns([user, first, streamingAnswer], 0, work, initial.membership);
  assert.equal(workState(answering.turns[0].groups[0], answering.work).kind, 'worked', 'Earlier reasoning closes when the answer begins.');
  assert.equal(answering.work.kind, 'footer', 'A running chat needs a Working row even during visible prose.');
  const ending = conversationTurns([user, first, { ...last, stopReason: 'stop' }], 0, idle, initial.membership);
  assert.equal(workState(ending.turns[0].groups[0], ending.work).kind, 'worked');
  const recent = conversationTurns([first, last], 1, idle, new Map());
  const prepended = conversationTurns([user, first, last], 0, idle, recent.membership);
  assert.equal(prepended.turns[0].id, recent.turns[0].id, 'Loading the preceding prompt cannot reset disclosure state.');
  const hiddenStart: Message = { ...assistant, timestamp: 8, content: [{ type: 'toolCall', id: 'hidden-start', name: 'read', arguments: {} }] };
  const visibleContinuation: Message = { ...assistant, timestamp: 9, content: [{ type: 'thinking', thinking: 'Continued work.' }] };
  const partialBatch = conversationTurns([visibleContinuation], 2, idle, new Map());
  const revealedBatch = conversationTurns([user, hiddenStart, visibleContinuation], 0, idle, partialBatch.membership);
  assert.equal(revealedBatch.turns[0].groups[0].id, partialBatch.turns[0].groups[0].id, 'Prepending a batch start preserves an open continuation disclosure.');
  const two = conversationTurns([user, first, { ...user, timestamp: 4 }, { ...last, timestamp: 5 }], 0, work, new Map());
  assert.equal(two.turns.length, 2); assert.equal(workState(two.turns[0].groups[0], two.work).kind, 'worked');
  const mixed: Message = { ...assistant, timestamp: 6, stopReason: 'toolUse', content: [{ type: 'text', text: 'Keep this agent message visible.' }, { type: 'thinking', thinking: 'Private work.' }, { type: 'toolCall', id: 'mixed', name: 'read', arguments: {} }] };
  assert.deepEqual(conversationTurns([user, mixed], 0, idle, new Map()).turns[0].steps.map(step => step.block), [1, 2], 'Assistant prose is not hidden inside Worked.');
  const interleaved: Message = { ...assistant, timestamp: 7, content: [
    { type: 'toolCall', id: 'before-a', name: 'read', arguments: {} }, { type: 'text', text: 'Text A' },
    { type: 'thinking', thinking: 'Between A and B' }, { type: 'toolCall', id: 'before-b', name: 'read', arguments: {} }, { type: 'text', text: 'Text B' },
  ] };
  const ordered = conversationTurns([user, interleaved], 0, idle, new Map());
  assert.deepEqual(ordered.assistantEntries.get(1)?.map(entry => entry.kind === 'work' ? entry.group.steps.map(step => step.block) : entry.text), [[0], 'Text A', [2, 3], 'Text B'], 'Each prose boundary creates a distinct Worked batch in native order.');
});

test('blank streaming blocks cannot split work or add a second working header', () => {
  const user: Message = { role: 'user', content: 'hello', timestamp: 1 };
  const first: Message = { ...assistant, stopReason: 'pending', content: [
    { type: 'thinking', thinking: 'First' }, { type: 'text', text: '  ' },
    { type: 'thinking', thinking: 'Second' }, { type: 'text', text: '' },
  ] };
  const split: Message = { ...assistant, timestamp: 3, stopReason: 'pending', content: [
    { type: 'text', text: '' }, { type: 'thinking', thinking: 'Third' },
    { type: 'text', text: '\n' },
  ] };
  const plan = conversationTurns([user, first, split], 0, { busy: true, activity: 'Working' }, new Map());
  assert.equal(plan.work.kind, 'inline');
  const group = plan.turns[0].groups[0];
  assert.deepEqual(plan.assistantEntries.get(1), [{ kind: 'work', group }]);
  assert.equal(plan.assistantEntries.has(2), false);
  assert.equal(group.steps.length, 3);
  assert.deepEqual(workState(group, plan.work), { kind: 'working', latest: group.steps[2] });

  const retry = conversationTurns([user, first, split], 0, { busy: true, activity: 'Retrying (1/3)' }, plan.membership);
  assert.equal(retry.work.kind, 'inline', 'Runtime status is part of the same work group.');
  const updated = retry.turns[0].groups[0];
  assert.equal(updated.id, group.id);
  assert.deepEqual(workState(updated, retry.work), { kind: 'working', latest: updated.steps[2], note: 'Retrying (1/3)' });

  const waiting = conversationTurns([user], 0, { busy: true, activity: 'Working' }, plan.membership);
  assert.equal(waiting.work.kind, 'footer');
  assert.deepEqual(waiting.work.state, { kind: 'working' }, 'The waiting fallback does not repeat the header as its body.');
  assert.equal(conversationTurns([], 0, { busy: true, activity: 'Working' }, new Map()).work.kind, 'footer', 'Working is visible even before the first transcript item.');
  assert.equal(waiting.turns[0].groups.length, 0);
});


test('activity rendering rules hold across message boundaries and runtime states', () => {
  const parts: Extract<Message, { role: 'assistant' }>['content'] = [
    { type: 'thinking', thinking: 'work' }, { type: 'text', text: '  ' },
    { type: 'thinking', thinking: '' }, { type: 'text', text: 'visible prose' },
  ];
  const user: Message = { role: 'user', content: 'prompt', timestamp: 1 };
  for (const first of parts) for (const second of parts) for (const third of parts) {
    for (const busy of [false, true]) for (const pending of [false, true]) {
      const msgs: Message[] = [user, { ...assistant, timestamp: 2, content: [first, second] },
        { ...assistant, timestamp: 3, content: [third], stopReason: pending ? 'pending' : 'stop' }];
      const plan = conversationTurns(msgs, 0, { busy, activity: 'Working' }, new Map());
      const ids = new Set<string>();
      const rows = [...plan.assistantEntries.values()].flat();
      if (plan.work.kind === 'footer') rows.push({ kind: 'work', group: plan.work.group });
      let previous = '';
      let working = 0;
      for (const row of rows) {
        if (row.kind === 'work') {
          assert.notEqual(previous, 'work');
          assert(!ids.has(row.group.id));
          ids.add(row.group.id);
          if (workState(row.group, plan.work).kind === 'working') working++;
        } else assert(row.text.trim());
        previous = row.kind;
      }
      assert.equal(working, busy ? 1 : 0, 'The rendered model has exactly one Working row iff busy.');
    }
  }
});

test('the checklist and ordinary work form a total partition with no duplicates', () => {
  const activity = [10, 110, 160, undefined, 300].map((time, i) => ({
    key: String(i), message: 0, block: i, time,
  }));
  const messages: Message[] = [{ ...assistant, content: activity.map(step => ({
    type: 'toolCall' as const, id: step.key, name: 'bash', arguments: {},
  })) }];
  const tools: Transcript['tools'] = Object.fromEntries(activity.map(step => [step.key, {
    toolName: 'bash', args: {}, running: false, startedAtMs: step.time,
  }]));
  const done = [{ step: 'A', status: 'completed' as const }, { step: 'B', status: 'completed' as const }];
  const group = { id: 'test', steps: activity, checklist: done,
    completionBatches: [{ steps: ['A'], startedAtMs: 100, completedAtMs: 125 }, { steps: ['B'], startedAtMs: 125, completedAtMs: 200 }] };
  const {rows:known} = checklistActivityRows(group, activity.slice(0, 3), messages, tools);
  assert.deepEqual(known.map(row => row.activity.map(step => step.key)), [['0', '1'], ['2']]);
  const {rows:ambiguous, ordinary} = checklistActivityRows(group, activity, messages, tools);
  assert.deepEqual(ambiguous.map(row => row.names), [['A', 'B']]);
  assert.deepEqual(ambiguous[0].activity.map(step => step.key), ['0', '1', '2', '3']);
  assert.deepEqual(ordinary.map(step => step.key), ['4'], 'Work after all observed completions is not a completed task.');
  assert.equal(ambiguous[0].shared, true);
  assert.equal(ambiguous[0].batch, undefined, 'Never fabricate a duration for a merged batch.');
  for (const status of ['pending', 'inProgress', 'completed'] as const) {
    const {rows} = checklistActivityRows({ ...group, completionBatches: [], checklist: [
      { step: 'Duplicate', status }, { step: 'Duplicate', status }, { step: 'Future', status: 'pending' },
    ] }, activity, messages, tools);
    assert.equal(rows.flatMap(row => row.activity).length, activity.length);
    assert.equal(new Set(rows.flatMap(row => row.activity.map(step => step.key))).size, activity.length);
    assert.equal(rows.flatMap(row => row.names).length, 3, 'Every plan label remains visible.');
    assert.equal(rows.find(row => row.activity.length)?.status, status);
  }
});

test('a steer after tool-free work closes the waiting slot at acceptance', () => {
  const user: Message = { role: 'user', content: 'first', timestamp: 1_000, workStartedAtMs: 1_000 };
  const steer: Message = { role: 'user', content: 'steer', timestamp: 49_000, workStartedAtMs: 51_000, workSteered: true };
  const progress = { busy: true, activity: 'Working', runStartedAt: 1_000 };
  const before = conversationTurns([user], 0, progress, new Map());
  const after = conversationTurns([user, steer], 0, progress, before.membership);
  assert.equal(before.work.kind, 'footer');
  assert.equal(after.work.kind, 'footer');
  if (before.work.kind === 'footer' && after.work.kind === 'footer') {
    assert.deepEqual(after.beforeUser.get(1), { ...before.work.group, endedAtMs: 51_000 });
    assert.equal(after.work.group.startedAtMs, 51_000);
  }
  const incompleteHistory = conversationTurns([user, { ...steer, workStartedAtMs: undefined }], 0, progress, new Map());
  assert.equal(incompleteHistory.work.kind === 'footer' ? incompleteHistory.work.group.startedAtMs : 'wrong-kind', undefined);
});

test('live checklist uses only native plan labels with at most one active slot; otherwise previews ordinary work', () => {
  const activity = [10, 120, 140, 160, undefined].map((time, i) => ({ key: String(i), message: 0, block: i, time }));
  const messages: Message[] = [{ ...assistant, content: activity.map(step => ({ type: 'toolCall' as const, id: step.key, name:'bash', arguments:{} })) }];
  const tools: Transcript['tools'] = Object.fromEntries(activity.map(step => [step.key, { toolName:'bash', args:{}, running:false, startedAtMs:step.time }]));
  const states = ['completed', 'inProgress', 'pending'] as const;
  for (const a of states) for (const b of states) for (const c of states) {
    const checklist = [{step:'A',status:a},{step:'B',status:b},{step:'C',status:c}];
    const group = { id:'test', steps:activity, checklist, completionBatches: checklist.filter(step => step.status === 'completed').map(step => ({steps:[step.step],completedAtMs:100})) };
    for (const latest of activity) {
      const {rows, ordinary, preview} = checklistActivityRows(group, activity, messages, tools, {latest});
      const active = rows.filter(row => row.status === 'inProgress');
      const hasNativeActive = checklist.some(step => step.status === 'inProgress');
      assert.equal(active.length, hasNativeActive ? 1 : 0);
      assert.equal(active[0]?.preview?.key, hasNativeActive ? latest.key : undefined);
      assert.equal(preview?.key, hasNativeActive ? undefined : latest.key);
      assert.equal(rows.filter(row => row.preview).length, hasNativeActive ? 1 : 0);
      assert.equal(rows.filter(row => row.status === 'completed' && row.preview).length, 0);
      assert.deepEqual([...rows.flatMap(row => row.activity), ...ordinary].map(step => step.key).sort(), ['0','1','2','3','4']);
      assert.deepEqual(rows.flatMap(row => row.names).sort(), ['A','B','C']);
      assert.deepEqual(rows.flatMap(row => row.names.map(step => ({step,status:row.status}))).sort((a,b)=>a.step.localeCompare(b.step)), checklist);
      assert(rows.every(row=>row.index>=0), 'No synthetic checklist rows can enter the projection.');
    }
  }
  const group = { id:'test', steps:activity, checklist:[{step:'A',status:'completed' as const},{step:'B',status:'inProgress' as const},{step:'C',status:'inProgress' as const}],
    stepIntervals:[{steps:['B','C'],startedAtMs:110}], completionBatches:[{steps:['A'],completedAtMs:100}] };
  const {rows} = checklistActivityRows(group, activity, messages, tools, {latest:activity.at(-1)});
  assert.deepEqual(rows.map(row => row.names), [['A'],['B','C']]);
  assert.deepEqual(rows.map(row => row.activity.map(step => step.key)), [['0'],['1','2','3','4']]);
  assert.equal(checklistRowDuration(rows[1],200),90);
  assert.equal(rows[1].preview?.key,'4');
  tools['0'] = { ...tools['0'], running:true };
  const {rows:transition} = checklistActivityRows(group, activity, messages, tools, {latest:activity[0]});
  assert.equal(transition.find(row => row.status === 'inProgress')?.activity.filter(step => step.key === '0').length, 1);
  assert(!transition.some(row => row.status === 'completed' && row.activity.some(step => step.key === '0')));

});

test('conversation projection delivers checklist ownership before any renderer runs', () => {
  const user: Message = {role:'user', content:'work', timestamp:1};
  const native = [{step:'Done',status:'completed' as const},{step:'A',status:'inProgress' as const},{step:'B',status:'inProgress' as const}];
  const messages: Message[] = [user, {...assistant, stopReason:'pending', content:[
    {type:'progress', steps:native, completionBatches:[{steps:['Done'],completedAtMs:100}],stepIntervals:[{steps:['A','B'],startedAtMs:100}]},
    {type:'toolCall',id:'live',name:'bash',arguments:{command:'echo current'}},
  ]}];
  const projection = conversationTurns(messages,0,{busy:true,activity:'Working',tools:{live:{toolName:'bash',args:{},running:true,startedAtMs:150}}},new Map());
  assert.equal(projection.work.kind,'inline');
  const rows = projection.work.group.checklistActivity!.rows;
  assert.equal(rows.filter(row => row.status === 'inProgress').length,1);
  assert.deepEqual(rows.find(row => row.preview)?.names,['A','B']);
  assert.equal(rows.find(row => row.preview)?.activity.length,1);
  assert.equal(rows.find(row => row.preview)?.runningSinceMs,100);
});

test('every observed completion has a clock even when no active interval was reported', () => {
  const checklist = [{step:'A',status:'completed' as const},{step:'B',status:'completed' as const},{step:'C',status:'inProgress' as const}];
  const batchA = {steps:['A'],startedAtMs:1000,completedAtMs:4000};
  const batchB = {steps:['B'],startedAtMs:4000,completedAtMs:8000};
  const group = {id:'clock',steps:[],checklist,completionBatches:[batchA,batchB],stepIntervals:[{step:'B',startedAtMs:5000,completedAtMs:8000},{step:'C',startedAtMs:8000}]};
  const {rows} = checklistActivityRows(group,[],[],{}, {});
  assert.equal(checklistRowDuration(rows[0],14000),3000);
  assert.equal(rows[0].durationKind,'window');
  assert.equal(checklistRowDuration(rows[1],14000),3000);
  assert.equal(rows[1].durationKind,'step');
  assert.equal(checklistRowDuration(rows[2],14000),6000);
  const late = [{key:'old',message:0,block:0}];
  const messages:Message[] = [{...assistant,content:[{type:'toolCall',id:'old',name:'bash',arguments:{}}]}];
  const {rows:merged} = checklistActivityRows({...group,checklist:checklist.slice(0,2)},late,messages,{});
  assert.deepEqual(merged.map(row=>row.names),[['A','B']]);
  assert.equal(checklistRowDuration(merged[0],14000),7000);
  assert.equal(merged[0].durationKind,'window');
});
