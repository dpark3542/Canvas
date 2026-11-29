import type { Message, Transcript } from '../shared.ts';

export const messageKey = (message: Message, position: number) => `${message.role}:${message.timestamp}:${position}`;
export type Turn = { id: string; indexes: number[]; callIds: string[]; steps: { key: string; message: number; block: number }[]; active?: string; header?: number };
export function conversationTurns(messages: Message[], offset: number, tools: Transcript['tools'], busy: boolean, previous: Map<string, string>) {
  const batches: number[][] = [];
  for (let index = 0; index < messages.length; index++) {
    if (!batches.length || messages[index].role === 'user') batches.push([]);
    batches.at(-1)!.push(index);
  }
  const membership = new Map<string, string>();
  const byMessage = new Map<number, Turn>();
  const turns = batches.map((indexes): Turn => {
    const keys = indexes.map(i => messageKey(messages[i], offset + i));
    const id = keys.map(key => previous.get(key)).find(Boolean) ?? keys[0];
    for (const key of keys) membership.set(key, id);
    const turn: Turn = { id, indexes, callIds: [], steps: [] };
    for (const index of indexes) {
      byMessage.set(index, turn);
      const message = messages[index];
      if (message.role !== 'assistant') continue;
      message.content.forEach((block, blockIndex) => {
        if (block?.type === 'toolCall') turn.callIds.push(block.id);
        // Agent prose is always part of the conversation, even when Pi placed it
        // beside a tool call. Only reasoning and tool activity belong in Worked.
        if (block && block.type !== 'text') turn.steps.push({ key: `${keys[indexes.indexOf(index)]}|${blockIndex}`, message: index, block: blockIndex });
      });
    }
    turn.header = turn.steps[0]?.message;
    return turn;
  });
  const current = turns.at(-1);
  if (busy && current) {
    const pendingIndex = current.indexes.findLast(i => messages[i].role === 'assistant' && (messages[i] as Extract<Message, { role: 'assistant' }>).stopReason === 'pending');
    if (pendingIndex !== undefined) {
      const message = messages[pendingIndex] as Extract<Message, { role: 'assistant' }>;
      const last = message.content.findLastIndex(Boolean);
      const key = `${messageKey(message, offset + pendingIndex)}|${last}`;
      if (current.steps.some(step => step.key === key)) current.active = key;
    } else {
      current.active = current.steps.findLast(step => {
        const message = messages[step.message];
        const block = message.role === 'assistant' ? message.content[step.block] : undefined;
        return block?.type === 'toolCall' && tools[block.id]?.running;
      })?.key;
    }
  }
  return { turns, byMessage, membership };
}
