import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { exitTool, exitToolResult } from './exit-notifications.ts';

export type CodexNotification = { method: string; params: Record<string, unknown> };
export type CodexNoticeListener = (message: string) => void;
export type CodexNotificationListener = (notification: CodexNotification) => void;
export type CodexDisconnectListener = (error: Error) => void;
export type CodexExitToolHandler = (params: Record<string, unknown>) => Promise<unknown>;

/** The small JSON-RPC surface Canvas needs from a persistent Codex app-server. */
export interface CodexRpc {
  start(): Promise<void>;
  request<T = unknown>(method: string, params?: unknown, signal?: AbortSignal): Promise<T>;
  notify(method: string, params?: unknown): void;
  onNotification(listener: CodexNotificationListener): () => void;
  onDiagnostic?(listener: CodexNotificationListener): () => void;
  onNotice(listener: CodexNoticeListener): () => void;
  onDisconnect(listener: CodexDisconnectListener): () => void;
  onExitTool?(handler: CodexExitToolHandler): () => void;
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

// Only use for calls that can safely be abandoned. Cancel our transport wait
// and ignore a late reply; this is not a cancellation of work inside Codex.
export async function boundedCodexRequest<T>(codex: CodexRpc, method: string, params: unknown, timeoutMs: number, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(new CodexRpcError('Codex did not answer in time.', -32001)), timeoutMs);
  const interrupted = new Promise<never>((_, reject) =>
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }));
  try { return await Promise.race([interrupted, codex.request<T>(method, params, controller.signal)]); }
  finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

// Native stderr can contain prompts, paths, credential strings and command
// output. Surface only known diagnostic categories, never raw stderr.
function nativeDiagnostic(line: string): string | undefined {
  if (/refresh_token_invalidated|refresh token (?:was )?(?:invalid|expired|revoked)|missing bearer or basic authentication|invalid api key|(?:http(?: status)?|unexpected status|response status(?: code)?)[ :="]+401\b/i.test(line)) return 'authentication rejected';
  if (/(?:http(?: status)?|unexpected status|response status(?: code)?)[ :="]+403\b/i.test(line)) return 'provider authorization rejected (HTTP 403)';
  if (/(?:http(?: status)?|unexpected status|response status(?: code)?)[ :="]+429\b|rate limit exceeded/i.test(line)) return 'provider rate limit (HTTP 429)';
  if (/thread already has an active writer|already has an active writer/i.test(line)) return 'conversation already has an active native writer';
  if (/thread .*panicked at|fatal runtime error/i.test(line)) return 'native runtime panic';
  if (/response stream disconnected|websocket.*connection.*(?:lost|failed|closed)|failed to connect to the response/i.test(line)) return 'native response connection failure';
  return;
}

type Pending = { resolve: (value: unknown) => void; reject: (reason: unknown) => void };
type RpcMessage = { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code?: number; message?: string; data?: unknown } };

// Set the same native reviewer at every entry point that can start or
// continue Codex work. Never change the configured sandbox or grant policy.
const automatedReviewMethods = new Set(['thread/start', 'thread/resume', 'thread/fork', 'turn/start']);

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
  private readonly diagnostics = new Set<CodexNotificationListener>();
  private readonly notices = new Set<CodexNoticeListener>();
  private readonly disconnects = new Set<CodexDisconnectListener>();
  private exitToolHandler?: CodexExitToolHandler;
  private nextId = 1;
  private buffer = '';
  private ready = false;
  private closing = false;
  private stopped = false;
  private readonly unsupportedRequests = new Set<string>();

  constructor(options: { cwd: string; command?: string; args?: string[] }) {
    this.cwd = options.cwd;
    this.command = options.command ?? 'codex';
    this.args = options.args ?? ['app-server', '--stdio'];
  }

  onNotification(listener: CodexNotificationListener) {
    this.notifications.add(listener);
    return () => this.notifications.delete(listener);
  }
  onDiagnostic(listener: CodexNotificationListener) {
    this.diagnostics.add(listener);
    return () => this.diagnostics.delete(listener);
  }

  onNotice(listener: CodexNoticeListener) {
    this.notices.add(listener);
    return () => this.notices.delete(listener);
  }
  onDisconnect(listener: CodexDisconnectListener) {
    this.disconnects.add(listener);
    return () => this.disconnects.delete(listener);
  }
  onExitTool(handler: CodexExitToolHandler) {
    this.exitToolHandler = handler;
    return () => { if (this.exitToolHandler === handler) this.exitToolHandler = undefined; };
  }
  private notice(message: string) {
    for (const listener of this.notices) {
      try { listener(message); } catch { console.warn('Canvas failed to project a Codex notice.'); }
    }
  }

  async start(): Promise<void> {
    if (this.stopped) throw new CodexRpcError('Codex app-server is closing.');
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
    this.buffer = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { if (this.child === child) this.receive(String(chunk)); });
    // Drain stderr and classify a small bounded line buffer. Never print
    // native stderr or copy credentials, prompts, or command content.
    let diagnosticTail = '';
    const diagnostics = new Set<string>();
    child.stderr.on('data', chunk => {
      if (this.child !== child) return;
      const lines = (diagnosticTail + String(chunk)).split('\n');
      diagnosticTail = (lines.pop() ?? '').slice(-4096);
      for (const line of lines) {
        const diagnostic = nativeDiagnostic(line.slice(0, 4096));
        if (diagnostic && !diagnostics.has(diagnostic)) {
          diagnostics.add(diagnostic);
          console.info(`Codex app-server (pid ${child.pid ?? 'unknown'}): ${diagnostic}.`);
        }
      }
    });
    child.stdin.on('error', error => this.fail(child, error));
    child.stdout.on('error', error => this.fail(child, error));
    child.stderr.on('error', error => this.fail(child, error));
    child.once('error', error => this.fail(child, error));
    child.once('close', (code, signal) => {
      // Do not reflect app-server stderr into the browser: it can include
      // workspace output or other sensitive diagnostic context.
      this.fail(child, new CodexRpcError(this.closing ? 'Codex app-server closed.' : `Codex app-server stopped${code === null ? '' : ` (exit code ${code})`}${signal ? ` (signal ${signal})` : ''}.`));
    });

    const startup = this.rawRequest('initialize', {
      clientInfo: { name: 'canvas', title: 'Canvas', version: '0.1.0' },
      // Thread settings and history paging are negotiated
      // app-server features rather than CLI flags.
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => reject(new CodexRpcError('Codex app-server did not initialize within 30 seconds.')), 30_000);
    });
    try {
      await Promise.race([startup, timeout]);
      if (this.stopped || this.child !== child) throw new CodexRpcError('Codex app-server is no longer connected.');
      this.ready = true;
      this.notify('initialized', {});
    } catch (error) {
      // Do not leave a failed initialization process behind, and do not retain
      // an initialization timeout that would keep a caller alive for 30 seconds.
      this.closing = true;
      if (this.child === child) child.kill();
      // The close event normally follows immediately, but reject the startup
      // request now as well so a stubborn child cannot retain it indefinitely.
      this.fail(child, error);
      throw error;
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  request<T = unknown>(method: string, params: unknown = {}, signal?: AbortSignal): Promise<T> {
    const input = automatedReviewMethods.has(method)
      ? { ...(params as Record<string, unknown>), approvalsReviewer: 'auto_review' }
      : params;
    if (signal?.aborted) return Promise.reject(signal.reason);
    return this.start().then(() => this.rawRequest(method, input, signal) as Promise<T>);
  }

  notify(method: string, params: unknown = {}) {
    if (!this.child?.stdin.writable) throw new CodexRpcError('Codex app-server is not connected.');
    this.send({ method, params });
  }

  private rawRequest(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    if (!this.child?.stdin.writable) return Promise.reject(new CodexRpcError('Codex app-server is not connected.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const cleanup = () => signal?.removeEventListener('abort', abort);
      const fail = (error: unknown) => { this.pending.delete(id); cleanup(); reject(error); };
      const abort = () => fail(signal?.reason);
      this.pending.set(id, { resolve: value => { cleanup(); resolve(value); }, reject: fail });
      signal?.addEventListener('abort', abort, { once: true });
      try { this.send({ id, method, params }); }
      catch (error) { fail(error); }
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
      if (!message || typeof message !== 'object' || Array.isArray(message)) {
        this.notice('Codex app-server emitted an invalid JSON-RPC message.');
        continue;
      }
      try { this.handle(message); }
      catch { this.notice('Canvas could not process a Codex JSON-RPC message.'); }
    }
  }

  private handle(message: RpcMessage) {
    if (message.method && message.id !== undefined) {
      const params = message.params;
      if (message.method === 'item/tool/call' && params?.tool === exitTool.name &&
          (params.namespace === undefined || params.namespace === null) && this.exitToolHandler) {
        const id = message.id;
        const child = this.child;
        const handler = this.exitToolHandler;
        void Promise.resolve().then(() => handler(params))
          .catch(() => exitToolResult(false, 'Canvas could not register this background command.'))
          .then(result => {
            if (this.child === child && child?.stdin.writable) this.send({ id, result });
          }).catch(() => { /* This transport may have closed during the callback. */ });
        return;
      }
      // Auto Review runs inside Codex. Unexpected client requests are not
      // forwarded to the browser and never receive an approval from Canvas.
      if (!this.unsupportedRequests.has(message.method)) {
        this.unsupportedRequests.add(message.method);
        console.info(`Canvas rejected unsupported Codex client request: ${message.method}.`);
      }
      // Diagnostic metadata only: no callback arguments or browser approval.
      if (typeof params?.threadId === 'string' && typeof params.turnId === 'string') {
        for (const listener of this.diagnostics) {
          try { listener({ method: 'canvas/unsupportedClientRequest', params: {
            threadId: params.threadId, turnId: params.turnId, requestMethod: message.method,
          } }); } catch { /* Optional terminal diagnostics never affect the callback response. */ }
        }
      }
      this.send({ id: message.id, error: { code: -32601, message: 'Canvas does not handle Codex client requests.' } });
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
    if (message.method) this.emitNotification({ method: message.method, params: message.params ?? {} });
  }

  private emitNotification(notification: CodexNotification) {
    for (const listener of this.notifications) {
      // UI projection bugs must not crash the host and close native stdin.
      try { listener(notification); }
      catch { console.warn(`Canvas failed to project Codex notification ${notification.method}.`); }
    }
  }

  private fail(child: ChildProcessWithoutNullStreams, error: unknown) {
    // A replaced child can still emit late error, close and data events.
    // They belong to that transport generation, never the current one.
    if (this.child !== child) return;
    const wasReady = this.ready;
    this.ready = false;
    this.child = undefined;
    this.buffer = '';
    const reason = error instanceof Error ? error : new Error(String(error));
    for (const pending of this.pending.values()) pending.reject(reason);
    this.pending.clear();
    if (wasReady && !this.closing) {
      console.warn(`Canvas lost Codex app-server (pid ${child.pid ?? 'unknown'}): ${reason.message.split('\n')[0]}`);
      this.notice(reason.message);
      for (const listener of this.disconnects) {
        try { listener(reason); } catch { console.warn('Canvas failed to project a Codex disconnect.'); }
      }
    }
  }

  async close() {
    this.stopped = true;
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
