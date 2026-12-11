import { UNSORTED } from '../folders.ts';
import { sessionTitle } from './Sidebar.tsx';
import { literalSearchPattern, searchExcerpt, searchResultLimit, type SearchDetail, type SearchResult } from '../search.ts';
import type { Metadata, SessionItem } from '../shared.ts';
import { readStoredNotes } from './Notes.tsx';

export function searchDetails(sessions: SessionItem[], metadata: Metadata, query: string) {
  const results: (SearchResult<SearchDetail> & { fullText: string })[] = [];
  if (!query) return results;
  const pattern = literalSearchPattern(query);
  const folders = new Map(metadata.groups.map(folder => [folder.id, folder.name]));
  const archived = new Set(metadata.archivedSessions);
  for (const session of sessions) {
    const { path } = session;
    if (archived.has(path)) continue;
    const title = sessionTitle(session);
    const folder = folders.get(metadata.sessionGroups[path] ?? UNSORTED);
    function add(kind: SearchDetail['kind'], id: string, text: string) {
      if (results.length >= searchResultLimit) return;
      const found = searchExcerpt(text, pattern);
      if (found) results.push({ path, title, folder, target: { kind, id }, fullText: text, ...found });
    }
    // Notes are browser-only and follow the stable Canvas path through native rewrites.
    for (const note of readStoredNotes(path) ?? []) add('note', note.id, note.text);
    for (const entry of metadata.sessionContexts[path] ?? []) add('context', entry.id, entry.text);
    for (const bookmark of metadata.sessionBookmarks[path] ?? []) add('bookmark', bookmark.id, bookmark.label);
    if (results.length >= searchResultLimit) break;
  }
  return results;
}
