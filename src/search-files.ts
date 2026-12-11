import { literalSearchPattern, searchExcerpt, searchResultLimit } from '../search.ts';

export const searchFilesKey = 'canvas.search.files';
const byteLimit = 512 * 1024;
const totalLimit = 2 * 1024 * 1024;
const maxFiles = 32;
type SearchFile = { name: string; entries: [string, string][] };

export function loadSearchFiles(): SearchFile[] {
  try {
    const files: unknown = JSON.parse(localStorage.getItem(searchFilesKey) ?? '[]');
    if (!Array.isArray(files)) return [];
    return files.filter((file): file is SearchFile => !!file && typeof file.name === 'string' && Array.isArray(file.entries)
      && file.entries.every((pair: unknown) => Array.isArray(pair) && pair.length === 2 && pair.every(value => typeof value === 'string')));
  } catch { return []; }
}

export function saveSearchFiles(files: SearchFile[]) {
  const serialized = JSON.stringify(files);
  if (files.length > maxFiles || new TextEncoder().encode(serialized).length > totalLimit) throw new Error('Search files exceed the browser storage limit.');
  localStorage.setItem(searchFilesKey, serialized);
}

export async function importSearchFiles(incoming: File[]) {
  const parsed: SearchFile[] = [];
  if (incoming.length > maxFiles) throw new Error('Select up to 32 JSON files.');
  for (const file of incoming) {
    if (file.size > byteLimit) throw new Error(`${file.name}: maximum size is 512 KiB.`);
    let object: unknown;
    try { object = JSON.parse(await file.text()); }
    catch { throw new Error(`${file.name}: invalid JSON.`); }
    if (!object || typeof object !== 'object' || Array.isArray(object)) throw new Error(`${file.name}: expected one object of string keys and string values.`);
    const entries = Object.entries(object);
    if (entries.some(([, value]) => typeof value !== 'string')) throw new Error(`${file.name}: every value must be a string.`);
    parsed.push({ name: file.name, entries });
  }
  const byName = new Map(loadSearchFiles().map(file => [file.name, file]));
  for (const file of parsed) byName.set(file.name, file);
  const files = [...byName.values()];
  saveSearchFiles(files);
  return files;
}

export type CustomSearchResult = {
  target: { kind: 'custom'; file: string; key: string };
  title: string;
  fullText: string;
  excerpt: string;
  matchStart: number;
  matchLength: number;
};

export function searchCustom(files: SearchFile[], query: string) {
  const results: CustomSearchResult[] = [];
  if (!query) return results;
  const pattern = literalSearchPattern(query);
  for (const { name, entries } of files) {
    for (const [key, value] of entries) {
      const hit = searchExcerpt(key, pattern) ?? searchExcerpt(value, pattern);
      if (hit) results.push({ target: { kind: 'custom', file: name, key }, title: name, fullText: value, ...hit });
      if (results.length >= searchResultLimit) return results;
    }
  }
  return results;
}
