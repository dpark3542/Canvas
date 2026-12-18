import { progressChecklistRows, type ProgressStep } from '../progress.ts';
import type { Message, ProgressBlock, Transcript } from '../shared.ts';

export const messageKey = (message: Message, position: number) => message.entryId ? `${message.role}:id:${encodeURIComponent(message.entryId)}` : `${message.role}:${message.timestamp}:${position}`;
export type ActivityStep = { key: string; message: number; block: number };
function activityStart(step: ActivityStep, messages: Message[], tools?: Transcript['tools']) {
  const message = messages[step.message];
  const block = message?.role === 'assistant' ? message.content[step.block] : undefined;
  return block?.type === 'toolCall' ? tools?.[block.id]?.startedAtMs : block?.type === 'thinking' ? block.startedAtMs : undefined;
}
export function planStepForActivity(step: ActivityStep, group: ActivityGroup, messages: Message[], tools?: Transcript['tools']) {
  const at = activityStart(step, messages, tools);
  if (typeof at !== 'number') return;
  const owner = group.stepIntervals?.findLast(range => at >= range.startedAtMs &&
    (range.completedAtMs === undefined || at < range.completedAtMs));
  if (owner && group.checklist?.filter(step => step.step === owner.step).length === 1) return owner.step;
  const message = messages[step.message];
  if (message?.role !== 'assistant' || message.content[step.block]?.type !== 'toolCall') return;
  // Prefer an observed active step. Otherwise a bounded completion window
  // owns the call once; pre-plan or untimed activity stays where it was.
  const batch = group.completionBatches?.findLast(value => value.startedAtMs !== undefined &&
    at >= value.startedAtMs && at < value.completedAtMs);
  return batch?.steps[0];
}
// A checklist owns a total partition of the activity in its work group.
// An observed step/batch is preferred. Before the first recorded completion
// (including a late or revised plan), the next completion is the cumulative
// boundary for that shared work. For activity without a usable boundary,
// combine the completed rows into one shared group instead of inventing an
// individual owner or emitting a sibling activity list. A plan with no
// completed step uses its active rows, or pending rows if none are active.
export function checklistActivityRows(group: ActivityGroup, steps: ActivityStep[], messages: Message[], tools?: Transcript['tools']) {
  const rows = progressChecklistRows(group.checklist ?? [], group.completionBatches ?? []).map(row => ({
    ...row, activity: [] as ActivityStep[], shared: false,
  }));
  if (!rows.length) return rows;
  const ownerFor = (name: string | undefined) => {
    if (name === undefined) return;
    const matching = rows.filter(row => row.names.includes(name));
    return matching.length === 1 ? matching[0] : undefined;
  };
  const assignments = steps.map(step => {
    const exact = ownerFor(planStepForActivity(step, group, messages, tools));
    if (exact) return { step, row: exact };
    const at = activityStart(step, messages, tools);
    const next = typeof at === 'number'
      ? rows.filter(row => row.batch && at < row.batch.completedAtMs)
          .sort((a, b) => a.batch!.completedAtMs - b.batch!.completedAtMs)[0]
      : undefined;
    if (next) next.shared = true;
    return { step, row: next };
  });
  const missing = assignments.some(entry => !entry.row);
  if (missing) {
    const status = rows.some(row => row.status === 'completed') ? 'completed' :
      rows.some(row => row.status === 'inProgress') ? 'inProgress' : 'pending';
    const candidates = rows.filter(row => row.status === status);
    const first = candidates[0];
    const shared = { ...first, names: candidates.flatMap(row => row.names),
      batch: candidates.length === 1 ? first.batch : undefined, shared: true };
    const joined = new Set(candidates);
    for (const entry of assignments) if (!entry.row || joined.has(entry.row)) entry.row = shared;
    const result = rows.flatMap(row => row === first ? [shared] : joined.has(row) ? [] : [row]);
    for (const { step, row } of assignments) row!.activity.push(step);
    return result;
  }
  for (const { step, row } of assignments) row!.activity.push(step);
  return rows;
}

type Working = { kind: 'working'; latest?: ActivityStep; note?: string };
export type WorkState = { kind: 'worked' } | Working;
export type ActivityGroup = { id: string; steps: ActivityStep[]; startedAtMs?: number; endedAtMs?: number; checklist?: ProgressStep[]; stepIntervals?: ProgressBlock['stepIntervals']; completionBatches?: ProgressBlock['completionBatches'] };
export type ConversationWork = { kind: 'idle' } | { kind: 'inline' | 'footer'; group: ActivityGroup; state: Working };
const worked: WorkState = { kind: 'worked' };
export function workState(group: ActivityGroup, work: ConversationWork): WorkState {
  return work.kind !== 'idle' && work.group === group ? work.state : worked;
}
export type AssistantEntry =
  | { kind: 'work'; group: ActivityGroup }
  | { kind: 'prose'; block: number; text: string };
export type Turn = { id: string; steps: ActivityStep[]; groups: ActivityGroup[]; checklist?: ProgressStep[]; stepIntervals?: ProgressBlock['stepIntervals']; completionBatches?: ProgressBlock['completionBatches'] };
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
      if (value.type === 'progress') { turn.checklist = value.steps; turn.stepIntervals = value.stepIntervals; turn.completionBatches = value.completionBatches; }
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
    group.stepIntervals = owner.stepIntervals;
    group.completionBatches = owner.completionBatches;
    // Keep each timed action under its checklist step even if a prose update
    // split the original log. Don't move unclassified activities or prose.
    const moved = new Set(owner.steps.filter(step => planStepForActivity(step, group, messages, progress.tools)));
    if (!moved.size) continue;
    const contained = new Set(group.steps);
    group.steps = owner.steps.filter(step => moved.has(step) || contained.has(step));
    for (const older of owner.groups) if (older !== group) older.steps = older.steps.filter(step => !moved.has(step));
    owner.groups = owner.groups.filter(candidate => candidate.steps.length || candidate === group);
  }
  for (const [index, entries] of assistantEntries) {
    assistantEntries.set(index, entries.filter(entry => entry.kind !== 'work' || entry.group.steps.length || entry.group === (work.kind === 'idle' ? undefined : work.group)));
  }

  return { turns, byMessage, assistantEntries, beforeUser, membership, work };
}
