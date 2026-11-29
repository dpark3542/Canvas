import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Readable } from 'node:stream';
import type { RpcCommand, RpcExtensionUIRequest, RpcExtensionUIResponse, RpcResponse } from '@earendil-works/pi-coding-agent';
import type { PiEvent } from '../shared.ts';

export type RpcEvent = PiEvent | RpcExtensionUIRequest | {
  type: 'extension_error'; extensionPath: string; event: string; error: string;
};
type ResponseData<T extends RpcCommand['type']> = T extends RpcCommand['type']
  ? Extract<RpcResponse, { command: T; success: true }> extends { data: infer D } ? D : undefined
  : never;

function terminateChild(child: ChildProcessWithoutNullStreams, force = false) {
  // Node emulates these signals on Windows. On a forced timeout, taskkill also
  // reaches any shell/tool descendants that Windows does not group with Pi.
  if (force && process.platform === 'win32' && child.pid) {
    try {
      const systemRoot = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows';
      spawnSync(join(systemRoot, 'System32', 'taskkill.exe'), ['/F', '/T', '/PID', String(child.pid)], {
        stdio: 'ignore', timeout: 2_000, windowsHide: true,
      });
    } catch {}
  }
  try { child.kill(force ? 'SIGKILL' : 'SIGTERM'); } catch {}
}

// Use the package's declared executable, not a machine-specific Pi path.
export function piExecutable(): string {
  const root = resolve(dirname(fileURLToPath(import.meta.resolve('@earendil-works/pi-coding-agent'))), '..');
  const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  return resolve(root, typeof manifest.bin === 'string' ? manifest.bin : manifest.bin.pi);
}

// Node readline also splits U+2028/U+2029, which are valid INSIDE a JSON record.
export function readJsonLines(stream: Readable, receive: (value: unknown) => void, fail: (error: Error) => void) {
  stream.setEncoding('utf8');
  let fragments: string[] = [];
  const line = (text: string) => {
    if (!text.trim()) return;
    try { receive(JSON.parse(text)); }
    catch (error) { fail(new Error(`Invalid Pi JSONL record: ${String(error)}`)); }
  };
  stream.on('data', (text: string) => {
    let start = 0;
    for (let end = text.indexOf('\n'); end !== -1; end = text.indexOf('\n', start)) {
      fragments.push(text.slice(start, end));
      line(fragments.join('').replace(/\r$/, ''));
      fragments = [];
      start = end + 1;
    }
    if (start < text.length) fragments.push(text.slice(start));
  });
  stream.on('end', () => { if (fragments.length) line(fragments.join('')); });
}

export class PiProcess {
  child: ChildProcessWithoutNullStreams;
  private pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  private nextId = 0;
  private alive = true;
  private closing = false;
  private exited: Promise<void>;
  private stderr = '';

  constructor(options: {
    cwd: string; args?: string[]; env?: NodeJS.ProcessEnv;
    onEvent: (event: RpcEvent) => void; onExit: (error: Error) => void;
  }) {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const [key, value] of Object.entries(options.env ?? {})) {
      const inherited = process.platform === 'win32' ? Object.keys(env).find(name => name.toUpperCase() === key.toUpperCase()) : undefined;
      if (inherited && inherited !== key) delete env[inherited];
      env[key] = value;
    }
    // These describe the agent that launched Canvas, not the new child session.
    // Environment names are case-insensitive on Windows, so remove mixed-case variants too.
    const inheritedSessionKeys = new Set(['PI_SESSION_FILE', 'PI_SESSION_ID', 'PI_PROVIDER', 'PI_MODEL', 'PI_REASONING_LEVEL', 'PI_MANAGED_INSTALL_ROOT']);
    for (const key of Object.keys(env)) if (inheritedSessionKeys.has(key.toUpperCase())) delete env[key];
    const usageExtension = fileURLToPath(new URL('../extensions/codex-usage.ts', import.meta.url));
    this.child = spawn(process.execPath, [piExecutable(), '--mode', 'rpc', '--offline', '--extension', usageExtension, ...options.args ?? []], {
      cwd: options.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    const failure = (error: Error) => {
      for (const pending of this.pending.values()) pending.reject(error);
      this.pending.clear();
    };
    this.child.stderr.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-16_384);
      process.stderr.write(chunk);
    });
    this.child.stdin.on('error', failure);
    this.child.on('error', failure);
    readJsonLines(this.child.stdout, value => {
      const record = value as RpcResponse | RpcEvent;
      if (record.type === 'response') {
        const pending = record.id ? this.pending.get(record.id) : undefined;
        if (!pending) return;
        this.pending.delete(record.id!);
        if (!record.success) pending.reject(new Error(record.error));
        else pending.resolve('data' in record ? record.data : undefined);
      } else options.onEvent(record);
    }, error => {
      failure(error);
      options.onExit(error);
      terminateChild(this.child);
    });
    this.exited = new Promise(done => this.child.once('close', (code, signal) => {
      this.alive = false;
      const error = new Error(`Pi exited (${signal ?? code}). ${this.stderr.trim()}`);
      failure(error);
      if (!this.closing) options.onExit(error);
      done();
    }));
  }

  request<T extends RpcCommand>(command: T, timeoutMs = 30_000, consume?: (data: ResponseData<T['type']>) => void): Promise<ResponseData<T['type']>> {
    if (!this.alive || this.closing) return Promise.reject(new Error('Pi is not running. Resume the session to restart it.'));
    const id = `canvas-${++this.nextId}`;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Pi did not answer ${command.type} within ${timeoutMs / 1000}s.`));
      }, timeoutMs) : undefined;
      this.pending.set(id, {
        resolve: data => {
          clearTimeout(timer);
          try { consume?.(data as ResponseData<T['type']>); resolve(data as ResponseData<T['type']>); }
          catch (error) { reject(error); }
        },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      void this.write({ ...command, id }).catch(error => {
        this.pending.get(id)?.reject(error);
        this.pending.delete(id);
      });
    });
  }

  write(record: RpcCommand | RpcExtensionUIResponse): Promise<void> {
    if (!this.alive || this.child.stdin.destroyed) return Promise.reject(new Error('Pi stdin is closed.'));
    return new Promise((resolve, reject) => {
      this.child.stdin.write(`${JSON.stringify(record)}\n`, error => error ? reject(error) : resolve());
    });
  }

  async stop(): Promise<void> {
    if (!this.alive) return;
    if (this.closing) return this.exited;
    this.closing = true;
    // EOF lets Pi abort, run session_shutdown, and settle OAuth credential writes.
    this.child.stdin.end();
    const terminate = setTimeout(() => terminateChild(this.child), 10_000);
    const kill = setTimeout(() => {
      console.error('Pi did not shut down in 15s; forcing exit.');
      terminateChild(this.child, true);
    }, 15_000);
    try { await this.exited; }
    finally { clearTimeout(terminate); clearTimeout(kill); }
  }
}
