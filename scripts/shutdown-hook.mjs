import { execFile } from 'node:child_process';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join } from 'node:path';

export const shutdownHookConfig = () => join(homedir(), '.canvas', 'hooks.json');

async function readConfig(config) {
  let contents;
  try { contents = await readFile(config, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
  const value = JSON.parse(contents.replace(/^\uFEFF/, ''));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object.');
  return value;
}

async function validatePath(path) {
  if (typeof path !== 'string' || path.length > 4096 || /[\x00-\x1f\x7f]/.test(path) ||
      !isAbsolute(path) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(path)) ||
      !(await stat(path).catch(() => null))?.isFile()) {
    throw new Error('Enter the absolute path to an existing script on this machine.');
  }
  return path;
}

export async function readShutdownHook(config = shutdownHookConfig()) {
  const { autoShutdown } = await readConfig(config);
  return autoShutdown == null ? undefined : validatePath(autoShutdown);
}

export async function writeShutdownHook(config, path) {
  const next = path === '' ? undefined : await validatePath(path);
  const value = await readConfig(config);
  if (next === undefined) delete value.autoShutdown;
  else value.autoShutdown = next;
  const temp = config + '.' + randomUUID() + '.tmp';
  await mkdir(dirname(config), { recursive: true });
  try {
    await writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await rename(temp, config);
  } finally { await rm(temp, { force: true }).catch(() => {}); }
  return next;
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
