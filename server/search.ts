import { literalSearchPattern, normalizeSearchText, searchExcerpt, searchQueryLimit, searchResultLimit, type SearchMessage, type SearchResult } from '../search.ts';
import { UNSORTED } from '../folders.ts';
import { messageText, type Message } from '../shared.ts';
import type { Agent } from './agent.ts';
import type { Sessions } from './sessions.ts';

function searchableText(message: Message) {
  // Keep previews and search restricted to the same text, excluding reasoning and tool output.
  if (message.role === 'assistant') return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n\n');
  return message.role === 'user' ? messageText(message) : '';
}

export async function previewSearchMessage(agent: Agent, sessions: Sessions, path: string, role: string, entryId: string, signal: AbortSignal) {
  if (!path || !entryId || (role !== 'user' && role !== 'assistant')) return;
  const session = await sessions.requireKnown(path).catch(() => undefined);
  if (!session) return;
  for await (const messages of agent.searchMessages(session, signal)) {
    const message = messages.find(value => value.entryId === entryId && value.role === role);
    if (message && !signal.aborted && !sessions.metadata.get().archivedSessions?.includes(path) && sessions.versions(path).at(-1) === session.id) {
      return { text: searchableText(message) };
    }
  }
}

export async function searchAll(agent: Agent, sessions: Sessions, raw: string | null, signal: AbortSignal) {
  const query = normalizeSearchText(raw ?? '');
  if (query.length > searchQueryLimit) throw new Error('Search query is too long.');
  if (!query) return { results: [], incomplete: false };
  const literal = literalSearchPattern(query);
  const list = await sessions.list();
  const metadata = sessions.metadata.get();
  const groups = new Map(metadata.groups.map(folder => [folder.id, folder.name]));
  const archived = new Set(metadata.archivedSessions);
  const chats = list.filter(session => !archived.has(session.path)).map(session => ({
    session, result: {
      path: session.path,
      title: session.name?.trim() || session.firstMessage.trim().replace(/\s+/g, ' ').slice(0, 80) || 'New chat',
      folder: groups.get(metadata.sessionGroups[session.path] ?? UNSORTED),
    },
  }));
  const results: SearchResult<SearchMessage>[] = [];
  let incomplete = false;
  for (const { session, result } of chats) {
    if (signal.aborted || results.length >= searchResultLimit) break;
    try {
      for await (const messages of agent.searchMessages(session, signal)) {
        for (const message of messages) {
          if ((message.role !== 'user' && message.role !== 'assistant') || !message.entryId) continue;
          const found = searchExcerpt(searchableText(message), literal);
          if (found) results.push({ ...result, target: { kind: 'message', role: message.role, entryId: message.entryId }, ...found });
          if (results.length >= searchResultLimit) break;
        }
        if (results.length >= searchResultLimit) break;
      }
    } catch {
      // One unavailable thread must not hide matches in the other chats.
      incomplete = !signal.aborted;
    }
  }
  const nowArchived = new Set(sessions.metadata.get().archivedSessions);
  return { results: results.filter(result => !nowArchived.has(result.path)), incomplete };
}
