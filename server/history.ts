import { visibleMessages, type HistoryPage, type Transcript } from '../shared.ts';

export const HISTORY_PAGE_SIZE = 40;
export const HISTORY_PAGE_BYTES = 256 * 1024;

// This pages only the browser's view. Codex owns and loads the complete native conversation.
// A call and its results travel together, even across large parallel-tool batches.
export function historyPage(transcript: Transcript, revision: string, before?: number): HistoryPage {
  const visible = visibleMessages(transcript.messages);
  const end = before ?? visible.length;
  if (!Number.isSafeInteger(end) || end < 0 || end > visible.length) throw new Error('Invalid history cursor.');
  const children = new Map<string, string[]>();
  for (const [id, tool] of Object.entries(transcript.tools)) {
    if (tool.parentToolCallId) children.set(tool.parentToolCallId, [...children.get(tool.parentToolCallId) ?? [], id]);
  }
  const selected = new Set<string>();
  let tools: Transcript['tools'] = {};
  let offset = end, bytes = 0;
  // Never leave a live assistant outside the snapshot: later deltas must find it.
  const active = before === undefined ? visible.findIndex(m => m.role === 'assistant' &&
    (m.stopReason === 'pending' || m.content.some(b => b?.type === 'toolCall' && transcript.tools[b.id]?.running))) : -1;
  while (offset > 0) {
    const message = visible[offset - 1];
    const ids = new Set<string>();
    const include = (id: string) => {
      if (ids.has(id) || selected.has(id)) return;
      ids.add(id);
      for (const child of children.get(id) ?? []) include(child);
    };
    if (message.role === 'assistant') for (const block of message.content) if (block?.type === 'toolCall') include(block.id);
    const extra = Object.fromEntries([...ids].filter(id => Object.hasOwn(transcript.tools, id)).map(id => [id, transcript.tools[id]]));
    const size = Buffer.byteLength(JSON.stringify({ message, tools: extra }));
    const required = active >= 0 && offset > active;
    // A single oversized message is kept intact, never truncated or skipped.
    if (offset < end && !required && (end - offset >= HISTORY_PAGE_SIZE || bytes + size > HISTORY_PAGE_BYTES)) break;
    offset--; bytes += size;
    for (const id of ids) selected.add(id);
    tools = { ...tools, ...extra };
  }
  return { revision, offset, before: offset ? `${revision}:${offset}` : undefined, messages: visible.slice(offset, end), tools };
}
