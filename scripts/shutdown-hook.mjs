import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, isAbsolute, join } from 'node:path';

export async function readShutdownHook(config = join(homedir(), '.canvas', 'hooks.json')) {
  let contents;
  try { contents = await readFile(config, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  const value = JSON.parse(contents.replace(/^\uFEFF/, ''));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object.');
  const path = value.autoShutdown;
  if (path === undefined || path === null) return;
  if (typeof path !== 'string' || !isAbsolute(path) || !(await stat(path).catch(() => null))?.isFile()) {
    throw new Error('autoShutdown must be the absolute path to an existing script.');
  }
  return path;
}

export function runShutdownHook(path, cwd, signal, timeout = 10_000) {
  const extension = extname(path).toLowerCase();
  const [file, args] = ['.js', '.mjs', '.cjs'].includes(extension) ? [process.execPath, [path]]
    : extension === '.ps1' && process.platform === 'win32' ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-File', path]]
    : extension === '.sh' ? ['bash', [path]] : [path, []];
  return new Promise(resolve => {
    // The configured file is trusted local code. Never treat a path as a
    // shell command, pass chat text to the script, or expose stdout to the UI.
    execFile(file, args, { cwd, signal, timeout, killSignal: 'SIGKILL', windowsHide: true, maxBuffer: 64 * 1024 },
      error => resolve(!error));
  });
}
