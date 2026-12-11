import { searchQueryLimit, type SearchResult } from '../search.ts';
import { messageText } from '../shared.ts';
import type { Agent } from './agent.ts';
import type { Sessions } from './sessions.ts';

function excerpt(value: string, query: string) {
  const index = value.toLowerCase().indexOf(query);
  if (index < 0) return;
  const from = Math.max(0, index - 55);
  const to = Math.min(value.length, index + query.length + 85);
  return (from ? '…' : '') + value.slice(from, to) + (to < value.length ? '…' : '');
}

export async function searchAll(agent: Agent, sessions: Sessions, raw: string | null, signal: AbortSignal) {
  const query = raw?.trim().replace(/\s+/g, ' ').toLowerCase() ?? '';
  if (query.length > searchQueryLimit) throw new Error('Search query is too long.');
  if (!query) return { results: [], incomplete: false };
  const list = await sessions.list();
  const metadata = sessions.metadata.get();
  const groups = new Map(metadata.groups.map(folder => [folder.id, folder.name]));
  const archived = new Set(metadata.archivedSessions);
  const chats = list.filter(session => !archived.has(session.path)).map(session => ({
    session, result: {
      path: session.path,
      title: session.name?.trim() || session.firstMessage.trim().replace(/\s+/g, ' ').slice(0, 80) || 'New chat',
      folder: groups.get(metadata.sessionGroups[session.path]),
    } satisfies SearchResult,
  }));
  const resultLimit = 50;
  const results: SearchResult[] = chats.filter(({ result }) => result.title.toLowerCase().includes(query)).slice(0, 15).map(({ result }) => result);
  let incomplete = false;
  for (const { session, result } of chats) {
    if (signal.aborted || results.length >= resultLimit) break;
    try {
      for await (const messages of agent.searchMessages(session, signal)) {
        for (const message of messages) {
          if ((message.role !== 'user' && message.role !== 'assistant') || !message.entryId) continue;
          // Do not index reasoning, system injections, or tool output.
          const content = message.role === 'assistant'
            ? message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n\n')
            : messageText(message);
          const found = excerpt(content.replace(/\s+/g, ' '), query);
          if (found) results.push({ ...result, hit: { role: message.role, entryId: message.entryId, excerpt: found } });
          if (results.length >= resultLimit) break;
        }
        if (results.length >= resultLimit) break;
      }
    } catch {
      // One unavailable thread must not hide matches in the other chats.
      incomplete = !signal.aborted;
    }
  }
  const nowArchived = new Set(sessions.metadata.get().archivedSessions);
  return { results: results.filter(result => !nowArchived.has(result.path)), incomplete };
}
