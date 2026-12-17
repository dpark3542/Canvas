import type { ProgressStep } from '../progress.ts';
import type { Message, ProgressBlock, Transcript } from '../shared.ts';

export const messageKey = (message: Message, position: number) => message.entryId ? `${message.role}:id:${encodeURIComponent(message.entryId)}` : `${message.role}:${message.timestamp}:${position}`;
export type ActivityStep = { key: string; message: number; block: number };
export function planStepForActivity(step: ActivityStep, group: ActivityGroup, messages: Message[], tools?: Transcript['tools']) {
  const message = messages[step.message];
  const block = message?.role === 'assistant' ? message.content[step.block] : undefined;
  const at = block?.type === 'toolCall' ? tools?.[block.id]?.startedAtMs : block?.type === 'thinking' ? block.startedAtMs : undefined;
  if (typeof at !== 'number') return;
  const owner = group.stepIntervals?.findLast(range => at >= range.startedAtMs &&
    (range.completedAtMs === undefined || at < range.completedAtMs));
  if (owner && group.checklist?.filter(step => step.step === owner.step).length === 1) return owner.step;
  if (block?.type !== 'toolCall') return;
  // Prefer an observed active step. Otherwise a bounded completion window
  // owns the call once; pre-plan or untimed activity stays where it was.
  const batch = group.completionBatches?.findLast(value => value.startedAtMs !== undefined &&
    at >= value.startedAtMs && at < value.completedAtMs);
  return batch?.steps[0];
}
type Working = { kind: 'working'; latest?: ActivityStep; note?: string; startedAtMs?: number };
export type WorkState = { kind: 'worked' } | Working;
export type ActivityGroup = { id: string; steps: ActivityStep[]; checklist?: ProgressStep[]; stepIntervals?: ProgressBlock['stepIntervals']; completionBatches?: ProgressBlock['completionBatches'] };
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
  const turns: Turn[] = [];
  let turn: Turn | undefined;
  let tail: Tail | undefined;
  let canTakePreviousId = false;
  let hasProse = false;

  for (const [index, message] of messages.entries()) {
    const key = messageKey(message, offset + index);
    if (!turn || message.role === 'user') {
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
        tail = undefined;
        continue;
      }
      if (value.type === 'thinking' && !value.thinking.trim()) continue;
      if (value.type === 'progress') { turn.checklist = value.steps; turn.stepIntervals = value.stepIntervals; turn.completionBatches = value.completionBatches; }
      const step = { key: `${key}|${block}`, message: index, block };
      const identity = `activity:${step.key}`;
      const known = previous.get(identity);
      if (!tail) {
        const group: ActivityGroup = { id: known ?? identity, steps: [] };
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
    if (assistantStatus(message)) tail = undefined;
  }

  for (const [index, owner] of byMessage) membership.set(messageKey(messages[index], offset + index), owner.id);
  for (const owner of turns) for (const group of owner.groups) {
    for (const step of group.steps) membership.set(`activity:${step.key}`, group.id);
  }

  // A busy transcript must have one live row. Either the trailing work
  // group owns it, or the model places a footer, including during prose.
  const note = progress.activity.trim();
  const state: Working = { kind: 'working', ...(progress.runStartedAt !== undefined && !hasProse && (turn?.groups.length ?? 0) <= (tail ? 1 : 0) ? { startedAtMs: progress.runStartedAt } : {}), ...(note && note.toLowerCase() !== 'working' ? { note } : {}) };
  const work: ConversationWork = !progress.busy ? { kind: 'idle' } : tail
    ? { kind: 'inline', group: tail.group, state: { ...state, latest: tail.group.steps.at(-1) } }
    : { kind: 'footer', group: { id: `waiting:${turn?.id ?? 'new'}`, steps: [] }, state };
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

  return { turns, byMessage, assistantEntries, membership, work };
}
