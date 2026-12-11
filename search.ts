export const searchQueryLimit = 200;
export type SearchResult = {
  path: string;
  title: string;
  folder?: string;
  hit?: { role: 'user' | 'assistant'; entryId: string; excerpt: string };
};
