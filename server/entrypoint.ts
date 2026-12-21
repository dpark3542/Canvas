import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function isMainModule(url: string, argvEntry = process.argv[1]) {
  if (!argvEntry) return false;
  const path = (file: string) => {
    try { return realpathSync.native(file); }
    catch { return resolve(file); }
  };
  // Node can canonicalize import.meta.url while leaving the symbolic spelling
  // in argv[1]. macOS updater worktrees beneath /var are a common example.
  const entry = path(argvEntry), current = path(fileURLToPath(url));
  return process.platform === 'win32' ? entry.toLowerCase() === current.toLowerCase() : entry === current;
}
