import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

export type CodexNotification = { method: string; params: Record<string, unknown> };
export type CodexNoticeListener = (message: string) => void;
export type CodexNotificationListener = (notification: CodexNotification) => void;
export type CodexDisconnectListener = (error: Error) => void;

/** The small JSON-RPC surface Canvas needs from a persistent Codex app-server. */
export interface CodexRpc {
  start(): Promise<void>;
  request<T = unknown>(method: string, params?: unknown): Promise<T>;
  notify(method: string, params?: unknown): void;
  onNotification(listener: CodexNotificationListener): () => void;
  onNotice(listener: CodexNoticeListener): () => void;
  onDisconnect(listener: CodexDisconnectListener): () => void;
  close(): Promise<void>;
}

export class CodexRpcError extends Error {
  readonly code?: number;
  readonly data?: unknown;
  constructor(message: string, code?: number, data?: unknown) {
    super(message);
    this.name = 'CodexRpcError';
    this.code = code;
    this.data = data;
  }
}

type Pending = { resolve: (value: unknown) => void; reject: (reason: unknown) => void };
type RpcMessage = { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code?: number; message?: string; data?: unknown } };

/** Canvas runs Codex approval callbacks in always-auto-approve mode. */
export function autoApprovalResponse(method: string, params: Record<string, unknown>): Record<string, unknown> | undefined {
  switch (method) {
    // Current turn/item APIs.
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval':
      return { decision: 'accept' };
    case 'item/permissions/requestApproval': {
      const permissions = params.permissions;
      return permissions && typeof permissions === 'object' && !Array.isArray(permissions) ? { permissions, scope: 'turn' } : undefined;
    }
    // Legacy app-server APIs remain harmless to support if an older Codex
    // server sends one on a resumed conversation.
    case 'execCommandApproval':
    case 'applyPatchApproval':
      return { decision: 'approved' };
    default:
      return undefined;
  }
}

/**
 * Long-lived stdio transport for `codex app-server`.
 *
 * This is deliberately not `codex exec` or a process per prompt: one app-server
 * owns the JSON-RPC connection for Canvas's lifetime and all conversation work
 * travels through its typed RPC methods/notifications.
 */
export class CodexAppServer implements CodexRpc {
  private readonly cwd: string;
  private readonly command: string;
  private readonly args: string[];
  private child?: ChildProcessWithoutNullStreams;
  private startPromise?: Promise<void>;
  private readonly pending = new Map<number, Pending>();
  private readonly notifications = new Set<CodexNotificationListener>();
  private readonly notices = new Set<CodexNoticeListener>();
  private readonly disconnects = new Set<CodexDisconnectListener>();
  private nextId = 1;
  private buffer = '';
  private ready = false;
  private closing = false;

  constructor(options: { cwd: string; command?: string; args?: string[] }) {
    this.cwd = options.cwd;
    this.command = options.command ?? 'codex';
    this.args = options.args ?? ['app-server', '--stdio'];
  }

  onNotification(listener: CodexNotificationListener) {
    this.notifications.add(listener);
    return () => this.notifications.delete(listener);
  }
  onNotice(listener: CodexNoticeListener) {
    this.notices.add(listener);
    return () => this.notices.delete(listener);
  }
  onDisconnect(listener: CodexDisconnectListener) {
    this.disconnects.add(listener);
    return () => this.disconnects.delete(listener);
  }
  private notice(message: string) {
    for (const listener of this.notices) listener(message);
  }

  async start(): Promise<void> {
    if (this.ready) return;
    if (this.startPromise) return this.startPromise;
    this.startPromise = this.spawnAndInitialize().finally(() => { this.startPromise = undefined; });
    return this.startPromise;
  }

  private async spawnAndInitialize() {
    this.closing = false;
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(this.command, this.args, {
        cwd: this.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      throw new CodexRpcError(`Could not start Codex app-server: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.child = child;
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => this.receive(String(chunk)));
    // Drain stderr so the child cannot block on a full pipe, but never retain
    // or relay diagnostic output that could contain workspace-sensitive text.
    child.stderr.on('data', () => {});
    child.stdin.on('error', error => this.fail(error));
    child.stdout.on('error', error => this.fail(error));
    child.stderr.on('error', error => this.fail(error));
    child.once('error', error => this.fail(error));
    child.once('close', (code, signal) => {
      // Do not reflect app-server stderr into the browser: it can include
      // workspace output or other sensitive diagnostic context.
      this.fail(new CodexRpcError(this.closing ? 'Codex app-server closed.' : `Codex app-server stopped${code === null ? '' : ` (${code})`}${signal ? ` (${signal})` : ''}`));
    });

    const startup = this.rawRequest('initialize', {
      clientInfo: { name: 'canvas', title: 'Canvas', version: '0.1.0' },
      // Thread settings, history paging and approval callbacks are negotiated
      // app-server features rather than CLI flags.
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => reject(new CodexRpcError('Codex app-server did not initialize within 30 seconds.')), 30_000);
    });
    try {
      await Promise.race([startup, timeout]);
      this.ready = true;
      this.notify('initialized', {});
    } catch (error) {
      // Do not leave a failed initialization process behind, and do not retain
      // an initialization timeout that would keep a caller alive for 30 seconds.
      this.closing = true;
      if (this.child === child) child.kill();
      // The close event normally follows immediately, but reject the startup
      // request now as well so a stubborn child cannot retain it indefinitely.
      this.fail(error);
      throw error;
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  request<T = unknown>(method: string, params: unknown = {}): Promise<T> {
    return this.start().then(() => this.rawRequest(method, params) as Promise<T>);
  }

  notify(method: string, params: unknown = {}) {
    if (!this.child?.stdin.writable) throw new CodexRpcError('Codex app-server is not connected.');
    this.send({ method, params });
  }

  private rawRequest(method: string, params: unknown): Promise<unknown> {
    if (!this.child?.stdin.writable) return Promise.reject(new CodexRpcError('Codex app-server is not connected.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try { this.send({ id, method, params }); }
      catch (error) { this.pending.delete(id); reject(error); }
    });
  }

  private send(value: unknown) {
    const text = `${JSON.stringify(value)}\n`;
    if (!this.child?.stdin.write(text)) {
      // Node queues small writes itself. A suspended child is still bounded by
      // the app-server's own stdin buffer; requests remain correlated in pending.
    }
  }

  private receive(chunk: string) {
    this.buffer += chunk;
    for (;;) {
      const newline = this.buffer.indexOf('\n');
      if (newline < 0) break;
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let message: RpcMessage;
      try { message = JSON.parse(line) as RpcMessage; }
      catch {
        this.notice('Codex app-server emitted invalid JSON.');
        continue;
      }
      this.handle(message);
    }
  }

  private handle(message: RpcMessage) {
    if (message.method && message.id !== undefined) {
      const approval = autoApprovalResponse(message.method, message.params ?? {});
      if (approval) {
        this.send({ id: message.id, result: approval });
        return;
      }
      // Only native approval callbacks are auto-approved. Other server
      // requests can require real user input or client-side tool execution,
      // neither of which Canvas can safely invent.
      this.send({ id: message.id, error: { code: -32000, message: `Canvas cannot answer Codex request ${message.method}.` } });
      this.notice(`Codex requires input for ${message.method}; Canvas cannot provide it.`);
      return;
    }
    if (message.id !== undefined && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'))) {
      const id = typeof message.id === 'number' ? message.id : Number(message.id);
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      if (message.error) pending.reject(new CodexRpcError(message.error.message ?? 'Codex RPC request failed.', message.error.code, message.error.data));
      else pending.resolve(message.result);
      return;
    }
    if (message.method) {
      const notification: CodexNotification = { method: message.method, params: message.params ?? {} };
      for (const listener of this.notifications) listener(notification);
    }
  }

  private fail(error: unknown) {
    const wasReady = this.ready;
    this.ready = false;
    this.child = undefined;
    const reason = error instanceof Error ? error : new Error(String(error));
    for (const pending of this.pending.values()) pending.reject(reason);
    this.pending.clear();
    if (wasReady && !this.closing) {
      this.notice(reason.message);
      for (const listener of this.disconnects) listener(reason);
    }
  }

  async close() {
    this.closing = true;
    this.ready = false;
    const child = this.child;
    this.child = undefined;
    if (!child) return;
    for (const pending of this.pending.values()) pending.reject(new CodexRpcError('Codex app-server is closing.'));
    this.pending.clear();
    const exited = new Promise<void>(resolve => child.once('close', () => resolve()));
    child.stdin.end();
    const timer = setTimeout(() => child.kill(), 2_000);
    try { await exited; }
    finally { clearTimeout(timer); }
  }
}
