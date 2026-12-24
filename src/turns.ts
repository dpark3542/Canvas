import { completionWindowDuration, intervalNames, progressPlan, sameProgressNames, type ProgressChecklistRow, type ProgressCompletionBatch, type ProgressStep } from '../progress.ts';
import type { Message, ProgressBlock, Transcript } from '../shared.ts';
import { reasoningSummaryRows } from './reasoning.ts';

export const messageKey = (message: Message, position: number) => message.entryId ? `${message.role}:id:${encodeURIComponent(message.entryId)}` : `${message.role}:${message.timestamp}:${position}`;
export type ActivityStep = { key: string; message: number; block: number };
export function visibleActivitySteps(steps: ActivityStep[], messages: Message[]) {
  return steps.filter(step => {
    const message = messages[step.message];
    const block = message?.role === 'assistant' ? message.content[step.block] : undefined;
    if (block?.type === 'progress') return false;
    return block?.type !== 'thinking' || block.source !== 'reasoning' || reasoningSummaryRows(block.thinking, block.summaryParts).length > 0;
  });
}
function activityStart(step: ActivityStep, messages: Message[], tools?: Transcript['tools']) {
  const message = messages[step.message];
  const block = message?.role === 'assistant' ? message.content[step.block] : undefined;
  return block?.type === 'toolCall' ? tools?.[block.id]?.startedAtMs : block?.type === 'thinking' ? block.startedAtMs : undefined;
}
function observedActivityNames(step: ActivityStep, group: ActivityGroup, messages: Message[], tools?: Transcript['tools']) {
  const at = activityStart(step, messages, tools);
  if (typeof at !== 'number') return;
  const owner = group.stepIntervals?.findLast(range => at >= range.startedAtMs &&
    (range.completedAtMs === undefined || at < range.completedAtMs));
  const names = owner ? intervalNames(owner) : undefined;
  if (names?.every(name => group.checklist?.filter(step => step.step === name).length === 1)) return names;
  const message = messages[step.message];
  if (message?.role !== 'assistant' || message.content[step.block]?.type !== 'toolCall') return;
  const batch = group.completionBatches?.findLast(value => value.startedAtMs !== undefined &&
    at >= value.startedAtMs && at < value.completedAtMs);
  return batch?.steps;
}
export function planStepForActivity(step: ActivityStep, group: ActivityGroup, messages: Message[], tools?: Transcript['tools']) {
  return observedActivityNames(step, group, messages, tools)?.[0];
}

type ChecklistActivityData = { activity: ActivityStep[]; shared: boolean; durationMs?: number; durationKind?: 'step' | 'window'; completionWindows?: ProgressCompletionBatch[] };
export type ChecklistActivityRow =
  | (ProgressChecklistRow<'inProgress'> & ChecklistActivityData & { preview?: ActivityStep; runningSinceMs?: number })
  | (ProgressChecklistRow<'completed' | 'pending'> & ChecklistActivityData & { preview?: never; runningSinceMs?: never });

// Canonical plan/activity projection, independent of React. A row can
// only originate in a native plan; actual execution without a native active
// step uses the ordinary work slot. Every historical activity has one owner,
// including real work after the plan is finished. A preview never doubles
// as a historical activity.
export type ChecklistActivity = {
  rows: ChecklistActivityRow[];
  ordinary: ActivityStep[];
  preview?: ActivityStep;
};

export function checklistActivityRows(group: ActivityGroup, steps: ActivityStep[], messages: Message[], tools?: Transcript['tools'], live?: { latest?: ActivityStep }): ChecklistActivity {
  const plan = group.progressPlan ?? progressPlan(group.checklist ?? [], group.completionBatches ?? []);
  const makeRow = (row: ProgressChecklistRow<'completed'> | ProgressChecklistRow<'inProgress'> | ProgressChecklistRow<'pending'>): ChecklistActivityRow =>
    ({ ...row, activity: [], shared: row.names.length > 1 || row.batch?.shared === true, completionWindows: row.batch ? [row.batch] : undefined });
  let rows = [...plan.completed, ...(plan.active ? [plan.active] : []), ...plan.pending].map(makeRow);
  if (!rows.length) return { rows, ordinary: steps, preview: live?.latest };
  let active = rows.find(row => row.status === 'inProgress');
  const pending = rows.filter(row => row.status === 'pending');
  const uniqueOwner = (names: readonly string[] | undefined) => {
    if (!names?.length) return;
    const matching = rows.filter(row => names.every(name => row.names.includes(name)));
    return matching.length === 1 ? matching[0] : undefined;
  };
  const lastCompletion = Math.max(-Infinity, ...(group.completionBatches ?? []).map(batch => batch.completedAtMs));
  // Ownership is a sum type, not optional fields that can describe an
  // ownerless action. A shared assignment always refers to existing rows.
  type Owner =
    | { kind: 'native'; row: ChecklistActivityRow }
    | { kind: 'shared'; candidates: [ChecklistActivityRow, ...ChecklistActivityRow[]] }
    | { kind: 'ordinary' };
  const direct = (row: ChecklistActivityRow): Owner => ({ kind: 'native', row });
  const sharedOwner = ([first, ...rest]: ChecklistActivityRow[]): Owner => first ? { kind: 'shared', candidates: [first, ...rest] } : { kind: 'ordinary' };
  const completed = rows.filter(row => row.status === 'completed');
  const assignments = steps.map(step => ({ step, owner: classify(step) }));
  function classify(step: ActivityStep): Owner {
    const at = activityStart(step, messages, tools);
    const message = messages[step.message];
    const block = message?.role === 'assistant' ? message.content[step.block] : undefined;
    const running = block?.type === 'toolCall' && tools?.[block.id]?.running === true;
    const afterCompletion = typeof at === 'number' && Number.isFinite(lastCompletion) && at >= lastCompletion;
    // An unfinished call may continue across a new native plan snapshot.
    // Without any remaining plan steps it is ordinary work, not a made-up
    // active checklist item or a running call under a completed checkmark.
    if (live && running) {
      if (active) {
        if (uniqueOwner(observedActivityNames(step, group, messages, tools)) !== active) active.shared = true;
        return direct(active);
      }
      return sharedOwner(pending);
    }
    const observed = observedActivityNames(step, group, messages, tools);
    const exact = uniqueOwner(observed);
    if (exact) return direct(exact);
    const next = typeof at === 'number'
      ? rows.filter(row => row.batch && at < row.batch.completedAtMs)
          .sort((a, b) => a.batch!.completedAtMs - b.batch!.completedAtMs)[0]
      : undefined;
    if (next) { next.shared = true; return direct(next); }
    if (afterCompletion) {
      if (active) { active.shared = true; return direct(active); }
      return sharedOwner(pending);
    }
    if (live && active && step.key === live.latest?.key) {
      active.shared = true;
      return direct(active);
    }
    // Unknown historical ownership is represented by a shared group of
    // actual plan labels, rather than an invented plan step.
    return sharedOwner(completed.length ? completed : active ? [active] : pending);
  }

  // Collapse an ambiguous set once. Remap both exact and shared historical
  // owners to its actual native labels. No arbitrary status or synthetic
  // index is ever generated by this projection.
  const replacements = new Map<ChecklistActivityRow, ChecklistActivityRow>();
  for (const candidates of [completed, ...(active ? [[active]] : []), pending]) {
    if (!candidates.length || !assignments.some(({owner}) => owner.kind === 'shared' && owner.candidates[0] === candidates[0])) continue;
    const [first] = candidates;
    const shared: ChecklistActivityRow = { ...first, names: candidates.flatMap(row => row.names),
      batch: candidates.length === 1 ? first.batch : undefined, completionWindows: candidates.every(row => row.completionWindows?.length) ? candidates.flatMap(row => row.completionWindows!) : undefined, shared: true };
    const joined = new Set(candidates);
    for (const candidate of candidates) replacements.set(candidate, shared);
    rows = rows.flatMap(row => row === first ? [shared] : joined.has(row) ? [] : [row]);
    if (active && joined.has(active) && shared.status === 'inProgress') active = shared;
  }
  const ordinary: ActivityStep[] = [];
  for (const { step, owner } of assignments) {
    if (owner.kind === 'ordinary') ordinary.push(step);
    else {
      const row = owner.kind === 'native' ? owner.row : owner.candidates[0];
      (replacements.get(row) ?? row).activity.push(step);
    }
  }
  if (live?.latest && active) active.preview = live.latest;

  // Timing derives from the very same observed groups. A shared active
  // interval measures the group once, never apportions it to its members.
  const intervals = group.stepIntervals ?? [];
  for (const row of rows) {
    const uniqueNames = row.names.every(name => group.checklist?.filter(step => step.step === name).length === 1);
    const matching = uniqueNames || row.status === 'inProgress' ? intervals.filter(interval => sameProgressNames(intervalNames(interval), row.names)) : [];
    const closed = matching.filter(interval => interval.completedAtMs !== undefined);
    // Exact observed active time wins for a single step. For completed
    // groups (or late completion without a tracked active interval), use
    // the measured shared window rather than inventing per-step times.
    if (row.status === 'completed') {
      if (row.names.length === 1 && closed.length) {
        row.durationMs = closed.reduce((sum, interval) => sum + Math.max(0, interval.completedAtMs! - interval.startedAtMs), 0);
        row.durationKind = 'step';
      } else {
        const duration = completionWindowDuration(row.completionWindows ?? []);
        if (duration !== undefined) { row.durationMs = duration; row.durationKind = 'window'; }
        else if (closed.length) {
          row.durationMs = closed.reduce((sum, interval) => sum + Math.max(0, interval.completedAtMs! - interval.startedAtMs), 0);
          row.durationKind = row.names.length === 1 ? 'step' : 'window';
        }
      }
    } else if (row.status === 'inProgress') {
      if (closed.length) row.durationMs = closed.reduce((sum, interval) => sum + Math.max(0, interval.completedAtMs! - interval.startedAtMs), 0);
      if (live && row === active) row.runningSinceMs = matching.findLast(interval => interval.completedAtMs === undefined)?.startedAtMs;
      row.durationKind = row.names.length === 1 && uniqueNames ? 'step' : 'window';
    }
  }
  return { rows, ordinary, preview: active ? undefined : live?.latest };
}

export function checklistRowDuration(row: ChecklistActivityRow, now: number) {
  return row.runningSinceMs === undefined ? row.durationMs : (row.durationMs ?? 0) + Math.max(0, now - row.runningSinceMs);
}

type Working = { kind: 'working'; latest?: ActivityStep; note?: string };
export type WorkState = { kind: 'worked' } | Working;
export type ActivityGroup = { id: string; steps: ActivityStep[]; checklistActivity?: ChecklistActivity; startedAtMs?: number; endedAtMs?: number; checklist?: ProgressStep[]; progressPlan?: ProgressBlock['plan']; stepIntervals?: ProgressBlock['stepIntervals']; completionBatches?: ProgressBlock['completionBatches'] };
export type ConversationWork = { kind: 'idle' } | { kind: 'inline' | 'footer'; group: ActivityGroup; state: Working };
const worked: WorkState = { kind: 'worked' };
export function workState(group: ActivityGroup, work: ConversationWork): WorkState {
  return work.kind !== 'idle' && work.group === group ? work.state : worked;
}
export type AssistantEntry =
  | { kind: 'work'; group: ActivityGroup }
  | { kind: 'prose'; block: number; text: string };
export type Turn = { id: string; steps: ActivityStep[]; groups: ActivityGroup[]; checklist?: ProgressStep[]; progressPlan?: ProgressBlock['plan']; stepIntervals?: ProgressBlock['stepIntervals']; completionBatches?: ProgressBlock['completionBatches'] };
type Tail = Extract<AssistantEntry, { kind: 'work' }>;

export function assistantStatus(message: Extract<Message, { role: 'assistant' }>) {
  if (message.stopReason === 'error') return message.errorMessage || 'Codex could not complete this response.';
  if (message.stopReason === 'aborted') return message.errorMessage || 'Interrupted';
}

export function rendersToolResult(message: Extract<Message, { role: 'toolResult' }>) {
  return message.content.some(block => block.type === 'image' || !!block.text.trim());
}

// The presentation model owns every header, including the waiting placeholder.
// Only an actually rendered boundary can end a work group; empty streamed blocks,
// message splits, and progress updates cannot create consecutive work entries.
export function conversationTurns(messages: Message[], offset: number, progress: Pick<Transcript, 'busy' | 'activity'> & Partial<Pick<Transcript, 'tools' | 'runStartedAt'>>, previous: ReadonlyMap<string, string>) {
  const membership = new Map<string, string>();
  const byMessage = new Map<number, Turn>();
  const assistantEntries = new Map<number, AssistantEntry[]>();
  const beforeUser = new Map<number, ActivityGroup>();
  const turns: Turn[] = [];
  let turn: Turn | undefined;
  let tail: Tail | undefined;
  let canTakePreviousId = false;
  let hasProse = false;
  let segmentStart: number | undefined;
  let steeredSegment = false;

  for (const [index, message] of messages.entries()) {
    const key = messageKey(message, offset + index);
    if (message.role === 'user' && message.workSteered && message.workStartedAtMs !== undefined && turn) {
      if (tail) tail.group.endedAtMs = message.workStartedAtMs;
      else if (!hasProse && turn.groups.length === 0 && segmentStart !== undefined) {
        beforeUser.set(index, { id: `waiting:${turn.id}`, steps: [], startedAtMs: segmentStart, endedAtMs: message.workStartedAtMs });
      }
    }
    if (!turn || message.role === 'user') {
      segmentStart = message.role === 'user' ? message.workStartedAtMs : undefined;
      steeredSegment = message.role === 'user' && message.workSteered === true;
      turn = { id: key, steps: [], groups: [] };
      turns.push(turn);
      canTakePreviousId = true;
      hasProse = false;
      tail = undefined;
    }
    const priorId = previous.get(key);
    if (priorId && canTakePreviousId) { turn.id = priorId; canTakePreviousId = false; }
    byMessage.set(index, turn);
    if (message.role !== 'assistant') {
      // Invisible transport rows don't split the activity users see.
      if (message.role === 'user' || (message.role !== 'system' && !(message.role === 'custom' && !message.display) &&
        (message.role !== 'toolResult' || rendersToolResult(message)))) tail = undefined;
      continue;
    }

    const entries: AssistantEntry[] = [];
    for (const [block, value] of message.content.entries()) {
      if (!value) continue;
      if (value.type === 'text') {
        if (!value.text.trim()) continue;
        entries.push({ kind: 'prose', block, text: value.text });
        hasProse = true;
        if (tail) tail.group.endedAtMs = value.startedAtMs;
        tail = undefined;
        continue;
      }
      if (value.type === 'thinking' && !value.thinking.trim()) continue;
      if (value.type === 'progress') { turn.checklist = value.steps; turn.progressPlan = value.plan ?? progressPlan(value.steps, value.completionBatches); turn.stepIntervals = value.stepIntervals; turn.completionBatches = value.completionBatches; }
      const step = { key: `${key}|${block}`, message: index, block };
      const identity = `activity:${step.key}`;
      const known = previous.get(identity);
      if (!tail) {
        const group: ActivityGroup = { id: known ?? identity, steps: [], startedAtMs: !hasProse && turn.groups.length === 0 ? segmentStart : undefined };
        tail = { kind: 'work', group };
        entries.push(tail);
        turn.groups.push(group);
      } else if (known) {
        // An earlier history page may reveal the start of an open disclosure.
        tail.group.id = known;
      }
      tail.group.steps.push(step);
      turn.steps.push(step);
    }
    if (entries.length) assistantEntries.set(index, entries);
    if (tail && message.workEndedAtMs !== undefined) tail.group.endedAtMs = message.workEndedAtMs;
    if (assistantStatus(message)) tail = undefined;
  }

  for (const [index, owner] of byMessage) membership.set(messageKey(messages[index], offset + index), owner.id);
  for (const owner of turns) for (const group of owner.groups) {
    for (const step of group.steps) membership.set(`activity:${step.key}`, group.id);
  }

  // A busy transcript must have one live row. Either the trailing work
  // group owns it, or the model places a footer, including during prose.
  const note = progress.activity.trim();
  const firstLiveStart = !hasProse && (turn?.groups.length ?? 0) <= (tail ? 1 : 0) ? segmentStart ?? (steeredSegment ? undefined : progress.runStartedAt) : undefined;
  if (tail && progress.busy) tail.group.startedAtMs ??= firstLiveStart;
  const state: Working = { kind: 'working', ...(note && note.toLowerCase() !== 'working' ? { note } : {}) };
  const work: ConversationWork = !progress.busy ? { kind: 'idle' } : tail
    ? { kind: 'inline', group: tail.group, state: { ...state, latest: tail.group.steps.at(-1) } }
    : { kind: 'footer', group: { id: `waiting:${turn?.id ?? 'new'}`, steps: [], startedAtMs: firstLiveStart }, state };
  for (const owner of turns) {
    if (!owner.checklist?.length) continue;
    const group = owner === turn && work.kind !== 'idle' ? work.group : owner.groups.at(-1);
    if (!group) continue;
    group.checklist = owner.checklist;
    group.progressPlan = owner.progressPlan;
    group.stepIntervals = owner.stepIntervals;
    group.completionBatches = owner.completionBatches;
    // Keep each timed action under its checklist step even if a prose update
    // split the original log. Don't move unclassified activities or prose.
    const moved = new Set(owner.steps.filter(step => planStepForActivity(step, group, messages, progress.tools)));
    if (moved.size) {
      const contained = new Set(group.steps);
      group.steps = owner.steps.filter(step => moved.has(step) || contained.has(step));
      for (const older of owner.groups) if (older !== group) older.steps = older.steps.filter(step => !moved.has(step));
      owner.groups = owner.groups.filter(candidate => candidate.steps.length || candidate === group);
    }
    const visible = visibleActivitySteps(group.steps, messages);
    const live = work.kind !== 'idle' && work.group === group;
    group.checklistActivity = checklistActivityRows(group, visible, messages, progress.tools, live ? { latest: visible.at(-1) } : undefined);

  }
  for (const [index, entries] of assistantEntries) {
    assistantEntries.set(index, entries.filter(entry => entry.kind !== 'work' || entry.group.steps.length || entry.group === (work.kind === 'idle' ? undefined : work.group)));
  }

  return { turns, byMessage, assistantEntries, beforeUser, membership, work };
}
