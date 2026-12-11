export const searchQueryLimit = 200;
export const searchResultLimit = 50;

export type SearchDetail = { kind: 'note' | 'context' | 'bookmark'; id: string };
export type SearchMessage = { kind: 'message'; role: 'user' | 'assistant'; entryId: string };
export type SearchTarget = SearchMessage | SearchDetail;
export type SearchResult<T extends SearchTarget = SearchTarget> = {
  path: string;
  title: string;
  folder?: string;
  target: T;
  excerpt: string;
  matchStart: number;
  matchLength: number;
};

export function normalizeSearchText(value: string) {
  return value.trim().replace(/\s+/g, ' ');
}

export function literalSearchPattern(query: string) {
  return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
}

export function searchExcerpt(value: string, query: RegExp) {
  value = normalizeSearchText(value);
  const match = query.exec(value);
  if (!match) return;
  const index = match.index;
  const matchLength = match[0].length;
  const from = Math.max(0, index - 55);
  const to = Math.min(value.length, index + matchLength + 85);
  return {
    excerpt: (from ? '…' : '') + value.slice(from, to) + (to < value.length ? '…' : ''),
    matchStart: index - from + (from ? 1 : 0),
    matchLength,
  };
}
