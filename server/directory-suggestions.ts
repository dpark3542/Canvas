import { opendir } from 'node:fs/promises';
import { posix, win32 } from 'node:path';

export type DirectorySuggestion = { path: string; name: string };

export function directoryPrefix(input: string, home: string, windows = process.platform === 'win32') {
  const value = input.trim();
  if (value.length > 4096 || /[\x00-\x1f]/.test(value)) return;
  const paths = windows ? win32 : posix;
  const separator = windows && !value.includes('/') ? '\\' : '/';
  if (!value || value === '~') return { parent: home, prefix: `~${separator}`, match: '' };
  if (windows && /^[A-Za-z]:$/.test(value)) return { parent: value + '\\', prefix: value + '\\', match: '' };
  // Don't contact network shares or device paths on speculative keystrokes.
  if (windows && /^[\\/]{2}/.test(value)) return;
  const separatorIndex = windows ? Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\')) : value.lastIndexOf('/');
  if (separatorIndex < 0) return;
  const prefix = value.slice(0, separatorIndex + 1);
  const homeRelative = /^~\//.test(prefix) || (windows && /^~\\/.test(prefix));
  if (!homeRelative && !paths.isAbsolute(prefix)) return;
  const parent = homeRelative ? paths.resolve(home, prefix.slice(2)) : paths.normalize(prefix);
  return { parent, prefix, match: value.slice(separatorIndex + 1) };
}

export async function suggestDirectories(input: string, home: string, signal?: AbortSignal): Promise<DirectorySuggestion[]> {
  const parsed = directoryPrefix(input, home);
  if (!parsed || signal?.aborted) return [];
  const { parent, prefix, match } = parsed;
  const choices: DirectorySuggestion[] = [];
  const needle = match.toLowerCase();
  try {
    const dir = await opendir(parent);
    for await (const entry of dir) {
      if (signal?.aborted) return [];
      if (entry.isDirectory() && (match.startsWith('.') || !entry.name.startsWith('.')) && entry.name.toLowerCase().startsWith(needle)) {
        choices.push({ path: prefix + entry.name, name: entry.name });
      }
    }
  } catch { return []; } // Nonexistent or inaccessible prefixes are normal while typing.
  return choices.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).slice(0, 12);
}
