import type { Message, Transcript } from '../shared.ts';

export const messageKey = (message: Message, position: number) => `${message.role}:${message.timestamp}:${position}`;
export type ActivityStep = { key: string; message: number; block: number };
export type ActivityGroup = { id: string; message: number; start: number; steps: ActivityStep[]; active?: string };
export type Turn = { id: string; indexes: number[]; callIds: string[]; steps: ActivityStep[]; groups: ActivityGroup[]; active?: string; header?: number };

// Keep activity batches in their native content order. Agent prose is never
// absorbed into Worked: prose separates two independently expandable batches.
export function conversationTurns(messages: Message[], offset: number, tools: Transcript['tools'], busy: boolean, previous: Map<string, string>) {
  const batches: number[][] = [];
  for (let index = 0; index < messages.length; index++) {
    if (!batches.length || messages[index].role === 'user') batches.push([]);
    batches.at(-1)!.push(index);
  }
  const membership = new Map<string, string>();
  const byMessage = new Map<number, Turn>();
  const groupsByMessage = new Map<number, ActivityGroup[]>();
  const groupByStep = new Map<string, ActivityGroup>();
  const turns = batches.map((indexes): Turn => {
    const keys = indexes.map(index => messageKey(messages[index], offset + index));
    const id = keys.map(key => previous.get(key)).find(Boolean) ?? keys[0];
    for (const key of keys) membership.set(key, id);
    const turn: Turn = { id, indexes, callIds: [], steps: [], groups: [] };
    let carry: ActivityGroup | undefined;
    for (const [messageOffset, index] of indexes.entries()) {
      byMessage.set(index, turn);
      const message = messages[index];
      if (message.role !== 'assistant') {
        // Matching tool results are normally projected out of visible history,
        // but an orphaned result can remain visible. It is still part of the
        // surrounding action run, not a second Worked line.
        if (message.role !== 'toolResult' && message.role !== 'system' && !(message.role === 'custom' && !message.display)) carry = undefined;
        continue;
      }
      const groups: ActivityGroup[] = [];
      let group = carry;
      for (let block = 0; block < message.content.length; block++) {
        const value = message.content[block];
        // Text is an explicit chronological boundary. Adjacent assistant
        // messages containing only activity remain one native Worked batch.
        if (!value || (value.type === 'thinking' && !value.thinking.trim())) continue;
        if (value.type === 'text') { group = undefined; continue; }
        const key = `${keys[messageOffset]}|${block}`;
        const identity = `activity:${key}`;
        const known = previous.get(identity);
        if (value.type === 'toolCall') turn.callIds.push(value.id);
        if (!group) {
          group = { id: known ?? identity, message: index, start: block, steps: [] };
          groups.push(group); turn.groups.push(group);
        } else if (known && group.id !== known) {
          // A backward page may reveal the start of an already displayed
          // batch. Keep that continuation's disclosure identity.
          group.id = known;
        }
        const step = { key, message: index, block };
        group.steps.push(step); turn.steps.push(step); groupByStep.set(key, group);
      }
      carry = group;
      if (groups.length) groupsByMessage.set(index, groups);
    }
    for (const group of turn.groups) for (const step of group.steps) membership.set(`activity:${step.key}`, group.id);
    turn.header = turn.groups[0]?.message;
    return turn;
  });
  const current = turns.at(-1);
  if (busy && current) {
    let active: string | undefined;
    const pendingIndex = current.indexes.findLast(index => messages[index].role === 'assistant' && (messages[index] as Extract<Message, { role: 'assistant' }>).stopReason === 'pending');
    if (pendingIndex !== undefined) {
      const message = messages[pendingIndex] as Extract<Message, { role: 'assistant' }>;
      const last = message.content.findLastIndex(Boolean);
      const key = `${messageKey(message, offset + pendingIndex)}|${last}`;
      if (groupByStep.has(key)) active = key;
    } else {
      active = current.steps.findLast(step => {
        const message = messages[step.message];
        const block = message.role === 'assistant' ? message.content[step.block] : undefined;
        return block?.type === 'toolCall' && tools[block.id]?.running;
      })?.key;
    }
    if (active) {
      current.active = active;
      groupByStep.get(active)!.active = active;
    }
  }
  return { turns, byMessage, membership, groupsByMessage, groupByStep };
}
