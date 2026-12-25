import { eligibleContext } from '../contexts.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isThinkingLevel, type CanvasCommand, type NewChatSettings } from '../shared.ts';
import { UNSORTED } from '../folders.ts';
import { goalObjectiveLimit } from '../goals.ts';
import { Agent, Conflict, PromptAdmissionUncertain } from './agent.ts';
import { boundedCodexRequest, CodexAppServer, type CodexRpc } from './codex.ts';
import { expandPath, MetadataStore, Sessions, validateFolderPrompt, validateRightPaneWidth, validateSessionBookmarks, validateSessionContexts, workingDirectory } from './sessions.ts';
import { listCapabilities } from './capabilities.ts';
import { openLocalImage } from './images.ts';
import { openCanvasAttachment } from './attachments.ts';
import { openWorkspaceVideo, videoRange } from './videos.ts';
import { customMcpIcon, mcpServerRows, mcpToolTitles, selectMcpServerIcon, validMcpServerName } from './mcp-icons.ts';
import { pipeline } from 'node:stream/promises';
import { PROMPT_REQUEST_BYTES, promptInput } from './input.ts';
import { listHooks, setHookState } from './hooks.ts';
import { searchAll, previewSearchMessage } from './search.ts';
import { suggestDirectories } from './directory-suggestions.ts';
import { NOTE_LIMIT } from '../note-format.ts';
import { BackgroundFailure } from './background.ts';
import { isTikzPicture, renderTikz, tikzSourceLimit } from './tikz.ts';
import { isMainModule } from './entrypoint.ts';

const root = resolve(dirnameOf(import.meta.url), '..');
function dirnameOf(url: string) { return fileURLToPath(new URL('.', url)); }
function isInside(directory: string, file: string) {
  const path = relative(directory, file);
  return path === '' || (!path.startsWith(`..${sep}`) && path !== '..' && !isAbsolute(path));
}
export function launchPort(argv = process.argv.slice(2), env: NodeJS.ProcessEnv = process.env): number {
  let requested: string | undefined;
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === '--port') {
      requested = argv[++index];
      if (requested === undefined) throw new Error('Missing port after --port.');
    } else if (argv[index].startsWith('--port=')) requested = argv[index].slice('--port='.length);
  }
  const value = requested ?? env.PORT ?? '5173';
  if (!/^(?:0|[1-9]\d*)$/.test(value)) throw new Error('Port must be an integer from 0 through 65535.');
  const port = Number(value);
  if (port > 65_535) throw new Error('Port must be an integer from 0 through 65535.');
  return port;
}
const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf',
};
export function sameSecret(actual: string | undefined, expected: string): boolean {
  if (!actual) return false;
  const a = Buffer.from(actual), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function trustedRequest(req: IncomingMessage, port: number): boolean {
  const host = req.headers.host;
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) return false;
  const origin = req.headers.origin;
  if (origin !== undefined && origin !== `http://${host}`) return false;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    if (origin !== `http://${host}` || req.headers['x-canvas-request'] !== '1') return false;
  }
  return true;
}
function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
async function body(req: IncomingMessage, limit = 1024 * 1024): Promise<Record<string, unknown>> {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') throw new Error('Expected application/json.');
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > limit) throw new Error(`Request exceeds ${limit / 1024 / 1024} MiB.`);
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a JSON object.');
  return value;
}
function text(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Missing ${field}.`);
  return value;
}
export function controlCommand(value: unknown): CanvasCommand {
  if (!value || typeof value !== 'object') throw new Error('Invalid command.');
  const c = value as Record<string, unknown>;
  switch (c.type) {
    case 'prompt': return promptInput(c);
    case 'goal': {
      if (c.action === 'pause' || c.action === 'resume' || c.action === 'retry' || c.action === 'clear') return { type: 'goal', action: c.action };
      if (c.action !== 'set') throw new Error('Unsupported goal action.');
      const objective = text(c.objective, 'goal objective').trim();
      if (objective.length > goalObjectiveLimit) throw new Error(`Goal objective must be at most ${goalObjectiveLimit} characters.`);
      return { type: 'goal', action: 'set', objective };
    }
    case 'cancel_background': {
      const itemId = text(c.itemId, 'background command id');
      if (!/^[a-zA-Z0-9_-]{1,160}$/.test(itemId)) throw new Error('Invalid background command id.');
      return { type: 'cancel_background', itemId };
    }
    case 'abort':
      if (c.source !== undefined && c.source !== 'button') throw new Error('Unsupported interrupt source.');
      return { type: 'abort', ...(c.source === 'button' ? { source: c.source } : {}) };
    case 'get_available_models': case 'get_available_thinking_levels': return { type: c.type };
    case 'set_model': return { type: 'set_model', provider: text(c.provider, 'provider'), modelId: text(c.modelId, 'modelId') };
    case 'set_thinking_level':
      if (!isThinkingLevel(c.level)) throw new Error('Invalid thinking level.');
      return { type: 'set_thinking_level', level: c.level as Extract<CanvasCommand, { type: 'set_thinking_level' }>['level'] };
    default: throw new Error('Unsupported browser command.');
  }
}

type Supervisor = { token: string; launchToken: string; shutdown: (reason?: string) => void; updates?: boolean };

export async function createCanvasServer(options: { port?: number; cwd?: string; homeDirectory?: string; dataDir?: string; dev?: boolean; codex?: CodexRpc; codexCommand?: string; supervisor?: Supervisor } = {}) {
  const supervisor = options.supervisor;
  if (supervisor && (!/^[a-f0-9]{64}$/.test(supervisor.token) || !/^[a-f0-9]{64}$/.test(supervisor.launchToken) ||
      sameSecret(supervisor.token, supervisor.launchToken))) throw new Error('Invalid Canvas supervisor credentials.');
  const cwd = expandPath(options.cwd ?? process.cwd());
  const dataDir = options.dataDir ? expandPath(options.dataDir, cwd) : resolve(cwd, '.canvas');
  const metadata = new MetadataStore(resolve(dataDir, 'ui.json'));
  await metadata.load();
  const codex = options.codex ?? new CodexAppServer({ cwd, command: options.codexCommand });
  const sessions = new Sessions(cwd, metadata, codex, options.homeDirectory);
  const clients = new Set<ServerResponse>();
  const noteRequests = new Set<AbortController>();
  const publish = (event: string, value: unknown) => {
    if (event === 'sessions-changed') { sessions.invalidate(); queueMicrotask(() => sessions.discoverInBackground()); }
    const record = `event: ${event}\ndata: ${JSON.stringify(value)}\n\n`;
    for (const res of clients) {
      // A suspended tab must not hold up Codex or buffer unbounded transcript data.
      if (res.writableEnded || res.destroyed) { clients.delete(res); continue; }
      if (res.writableLength > 4 * 1024 * 1024) { clients.delete(res); res.destroy(); }
      else res.write(record);
    }
  };
  const agent = new Agent(sessions, codex, publish, { attachmentsDir: resolve(dataDir, 'attachments') });
  await codex.start();
  sessions.watch(items => publish('sessions', items));
  sessions.watchStatus(status => publish('session-discovery', status));
  sessions.discoverInBackground();
  const token = supervisor?.launchToken ?? randomBytes(32).toString('hex');
  let writes = 0, draining = false, updateStopping = false;
  let toolRenderingClosing = false;
  let toolRenderingRefresh: Promise<void> | undefined;
  const refreshToolRendering = () => toolRenderingRefresh ??= (async () => {
    if (await metadata.reloadToolRenderingFiles() && !toolRenderingClosing) publish('metadata', metadata.get());
  })().finally(() => { toolRenderingRefresh = undefined; });
  const idleForUpdate = () => writes === 0 && agent.idleForUpdate();
  let port = 0;
  let vite: import('vite').ViteDevServer | undefined;
  const server = createServer((req, res) => { void handle(req, res); });
  if (options.dev) {
    const { createServer: createVite } = await import('vite');
    vite = await createVite({ root, server: { middlewareMode: true, hmr: false }, appType: 'spa' });
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    let admittedWrite = false;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; media-src 'self' https:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      if (!trustedRequest(req, port)) return json(res, 403, { error: 'Untrusted browser request.' });
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      const path = decodeURIComponent(url.pathname);
      if (path.startsWith('/api/')) {
        if (path === '/api/update/drain') {
          if (!supervisor || req.method !== 'POST') return json(res, 404, { error: 'Not found.' });
          const authorization = req.headers.authorization;
          if (!authorization?.startsWith('Bearer ') || !sameSecret(authorization.slice(7), supervisor.token)) {
            return json(res, 403, { error: 'Invalid supervisor token.' });
          }
          const input = await body(req, 24_576);
          if (updateStopping) throw new Conflict('Canvas is stopping for an update.');
          if (input.action === 'unlock') {
            draining = false;
            return json(res, 200, { locked: false });
          }
          const updateEnabled = () => supervisor.updates !== false && metadata.get().autoUpdateEnabled !== false;
          const enabled = updateEnabled();
          if (input.action === 'status') return json(res, 200, { enabled });
          if (!enabled) throw new Conflict('Canvas auto-update is off.');
          if (input.action === 'check') {
            if (draining || !idleForUpdate() || await agent.nativeIdleForUpdate() === undefined || draining || !idleForUpdate() || !updateEnabled()) throw new Conflict('Canvas or Codex has active, queued, or unverified work.');
            return json(res, 200, { ready: true });
          }
          if (input.action === 'lock') {
            // Recheck local admission after the native read, before locking.
            if (draining || !idleForUpdate()) throw new Conflict('Canvas has active or queued work.');
            const lease = await agent.nativeIdleForUpdate();
            if (lease === undefined || draining || !idleForUpdate() || !updateEnabled() || !agent.nativeUpdateLeaseValid(lease)) throw new Conflict('Canvas or Codex has active, queued, or unverified work.');
            draining = true;
            return json(res, 200, { locked: true });
          }
          if (input.action === 'shutdown') {
            if (!draining || !idleForUpdate()) throw new Conflict('Canvas must be locked and idle before restarting.');
            const lease = await agent.nativeIdleForUpdate();
            if (lease === undefined || !draining || !idleForUpdate() || !updateEnabled() || !agent.nativeUpdateLeaseValid(lease)) throw new Conflict('Codex is not confirmed idle.');
            draining = updateStopping = true;
            const shutdown = () => {
              res.off('finish', shutdown);
              res.off('close', shutdown);
              // A native turn can start even after the browser lock. Cancel
              // an update if native activity crossed the final response.
              if (!agent.nativeUpdateLeaseValid(lease)) {
                draining = updateStopping = false;
                return;
              }
              supervisor.shutdown('auto-update');
            };
            // A broken connection during the response still commits an
            // authenticated shutdown; don't leave Canvas locked indefinitely.
            res.once('finish', shutdown);
            res.once('close', shutdown);
            return json(res, 200, { locked: true });
          }
          throw new Error('Invalid supervisor action.');
        }
        if (path === '/api/connect' && req.method === 'POST') {
          if (!sameSecret(req.headers.authorization?.replace(/^Bearer /, ''), token)) return json(res, 403, { error: 'Invalid launch token.' });
          res.setHeader('Set-Cookie', `canvas_${port}=${token}; HttpOnly; SameSite=Strict; Path=/`);
          return json(res, 200, {});
        }
        const cookie = req.headers.cookie?.split('; ').find(c => c.startsWith(`canvas_${port}=`))?.split('=')[1];
        if (!sameSecret(cookie, token)) return json(res, 401, { error: 'Open the launch URL printed by Canvas to connect.' });
        res.setHeader('Cache-Control', 'no-store');
        if (path === '/api/bootstrap' && req.method === 'HEAD') { res.writeHead(204); return res.end(); }
        if (path === '/api/bootstrap' && req.method === 'GET') {
          sessions.discoverInBackground();
          await refreshToolRendering();
          return json(res, 200, { metadata: metadata.get(), sessions: sessions.cached(), cwd, homeDirectory: sessions.homeDirectory,
            ...(supervisor && supervisor.updates !== false ? { autoUpdateAvailable: true } : {}),
          });
        }
        if (path === '/api/unread-notification-preview' && req.method === 'GET') {
          const completed = Number(url.searchParams.get('completed'));
          const preview = Number.isSafeInteger(completed) && completed > 0
            ? agent.unreadNotificationPreview(url.searchParams.get('chat') ?? '', completed) : undefined;
          return json(res, 200, { preview });
        }
        if (path === '/api/chat-attachment' && req.method === 'GET') {
          const file = await openCanvasAttachment(resolve(dataDir, 'attachments'), url.searchParams.get('name') ?? '');
          if (!file) return json(res, 404, { error: 'Image not available.' });
          try {
            res.writeHead(200, { 'Content-Type': file.contentType, 'Content-Length': file.size, 'Cross-Origin-Resource-Policy': 'same-origin' });
            await pipeline(file.handle.createReadStream(), res).catch(() => {});
            return;
          } finally { await file.handle.close().catch(() => {}); }
        }
        if (path === '/api/tool-icon' && req.method === 'GET') {
          const image = await metadata.toolIcon(url.searchParams.get('id') ?? '');
          if (!image) return json(res, 404, { error: 'Icon not available.' });
          // Even if navigated to directly instead of embedded as an image,
          // an SVG must have no script privileges or external resources.
          res.writeHead(200, { 'Content-Type': image.type, 'Content-Length': image.bytes.length,
            'Cross-Origin-Resource-Policy': 'same-origin',
            'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" });
          res.end(image.bytes);
          return;
        }
        if (path === '/api/chat-image' && req.method === 'GET') {
          const session = agent.view.state?.sessionId;
          if (!session || url.searchParams.get('session') !== session) return json(res, 404, { error: 'Image not available.' });
          const image = await openLocalImage(agent.view.cwd, url.searchParams.get('path') ?? '', sessions.homeDirectory);
          if (!image) return json(res, 404, { error: 'Image file could not be loaded.' });
          try {
            if (agent.view.state?.sessionId !== session) return json(res, 404, { error: 'Image not available.' });
            res.writeHead(200, { 'Content-Type': image.contentType, 'Content-Length': image.size,
              'Cross-Origin-Resource-Policy': 'same-origin',
              // SVG is an image, but direct navigation must not give its
              // contents script privileges or access to Canvas cookies.
              'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" });
            await pipeline(image.handle.createReadStream(), res).catch(() => {});
            return;
          } finally { await image.handle.close().catch(() => {}); }
        }
        if (path === '/api/chat-video' && (req.method === 'GET' || req.method === 'HEAD')) {
          const session = agent.view.state?.sessionId;
          if (!session || url.searchParams.get('session') !== session) return json(res, 404, { error: 'Video not available.' });
          const video = await openWorkspaceVideo(agent.view.cwd, url.searchParams.get('path') ?? '', dataDir);
          if (!video) return json(res, 404, { error: 'Video not available.' });
          try {
            if (agent.view.state?.sessionId !== session) return json(res, 404, { error: 'Video not available.' });
            const { size, contentType, handle } = video;
            const range = req.headers.range === undefined ? undefined : videoRange(req.headers.range, size);
            const headers = {
              'Content-Type': contentType,
              'Accept-Ranges': 'bytes',
              'Cross-Origin-Resource-Policy': 'same-origin',
            };
            if (req.headers.range !== undefined && !range) {
              res.writeHead(416, { ...headers, 'Content-Range': `bytes */${size}`, 'Content-Length': 0 });
              return res.end();
            }
            const { start, end } = range ?? { start: 0, end: size - 1 };
            res.writeHead(range ? 206 : 200, {
              ...headers, 'Content-Length': end - start + 1,
              ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
            });
            if (req.method === 'HEAD') return res.end();
            // Browsers commonly cancel a range as soon as metadata is loaded.
            await pipeline(handle.createReadStream({ start, end }), res).catch(() => {});
            return;
          } finally { await video.handle.close().catch(() => {}); }
        }
        if (path === '/api/mcp-servers' && req.method === 'GET') {
          const controller = new AbortController();
          const close = () => controller.abort();
          res.once('close', close);
          try {
            const session = agent.view.state?.sessionFile;
            if (url.searchParams.has('session') && url.searchParams.get('session') !== (session ?? ''))
              return json(res, 409, { error: 'The active session changed. Reopen MCP to retry.' });
            const threadId = agent.activeNativeThreadId(session);
            const names = new Set<string>();
            const inventories: unknown[] = [];
            let cursor: string | undefined;
            const seen = new Set<string>();
            do {
              const inventory = await boundedCodexRequest<{ nextCursor?: string | null; data: unknown[] }>(codex, 'mcpServerStatus/list',
                { ...(threadId ? { threadId } : {}), cursor, limit: 100, detail: 'toolsAndAuthOnly' }, 4000, controller.signal).catch(() => null);
              if (controller.signal.aborted) return;
              if (!inventory || !Array.isArray(inventory.data)) return json(res, 503, { error: 'Couldn’t load MCP servers.' });
              inventories.push(...inventory.data);
              for (const name of mcpServerRows(inventory)) names.add(name);
              cursor = typeof inventory.nextCursor === 'string' ? inventory.nextCursor : undefined;
              if (cursor && (seen.has(cursor) || seen.size >= 20)) return json(res, 503, { error: 'Couldn’t load the complete MCP server list.' });
              if (cursor) seen.add(cursor);
            } while (cursor);
            if (session !== agent.view.state?.sessionFile || threadId !== agent.activeNativeThreadId(session)) return json(res, 409, { error: 'The active session changed. Reopen MCP to retry.' });
            return json(res, 200, { servers: [...names].sort((a, b) => a.localeCompare(b)).map(name =>
              ({ name, src: selectMcpServerIcon({ data: inventories }, name) })) });
          } finally { res.off('close', close); }
        }
        if (path === '/api/mcp-icon' && req.method === 'GET') {
          const session = url.searchParams.get('session') ?? undefined;
          const server = url.searchParams.get('server');
          const threadId = agent.activeNativeThreadId(session);
          if (!threadId) return json(res, 404, { src: null });
          if (!server || server.length > 200 || /[\u0000-\u001f]/.test(server)) return json(res, 400, { src: null });
          // Optional metadata only. Older Codex versions and servers without
          // icons or titles must not interrupt the transcript or show a user-facing error.
          const inventory = await codex.request('mcpServerStatus/list', { threadId, serverName: server, limit: 8, detail: 'toolsAndAuthOnly' }).catch(() => null);
          if (threadId !== agent.activeNativeThreadId(session)) return json(res, 404, { src: null });
          return json(res, 200, { src: selectMcpServerIcon(inventory, server), toolTitles: mcpToolTitles(inventory, server) });
        }
        if (path === '/api/hooks' && req.method === 'GET') {
          const threadId = agent.activeNativeThreadId(agent.view.state?.sessionFile);
          return json(res, 200, await listHooks(codex, threadId ? { threadId } : { cwds: [agent.view.cwd || cwd] }));
        }
        if (path === '/api/new-chat-options' && req.method === 'GET') return json(res, 200, await agent.newChatOptions());
        if (path === '/api/capabilities' && req.method === 'GET') {
          const directory = agent.view.state ? agent.view.cwd : await workingDirectory(sessions.homeDirectory);
          return json(res, 200, await listCapabilities(codex, directory));
        }
        if ((path === '/api/search' || path === '/api/search/preview') && req.method === 'GET') {
          const controller = new AbortController();
          const close = () => controller.abort();
          res.once('close', close);
          try {
            if (path === '/api/search/preview') {
              const get = (key: string) => url.searchParams.get(key) ?? '';
              const preview = await previewSearchMessage(agent, sessions, get('chat'), get('role'), get('entry'), controller.signal);
              if (!controller.signal.aborted) return preview ? json(res, 200, preview) : json(res, 404, { error: 'This message is no longer available.' });
              return;
            }
            const result = await searchAll(agent, sessions, url.searchParams.get('q'), controller.signal);
            if (!controller.signal.aborted) return json(res, 200, result);
            return;
          } finally { res.off('close', close); }
        }
        if (path === '/api/directory-suggestions' && req.method === 'GET') {
          const controller = new AbortController();
          const cancel = () => controller.abort();
          res.once('close', cancel);
          try {
            const directories = await suggestDirectories(url.searchParams.get('q') ?? '', sessions.homeDirectory, controller.signal);
            if (!controller.signal.aborted) return json(res, 200, { directories });
            return;
          } finally { res.off('close', cancel); }
        }
        if (path === '/api/sessions' && req.method === 'GET') { sessions.discoverInBackground(); return json(res, 200, sessions.cached()); }
        if (path === '/api/events' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
          res.write(`event: snapshot\ndata: ${JSON.stringify(agent.snapshot())}\n\n`);
          const cached = sessions.cached();
          if (cached.length || sessions.status() === 'ready') res.write(`event: sessions\ndata: ${JSON.stringify(cached)}\n\n`);
          res.write(`event: session-discovery\ndata: ${JSON.stringify(sessions.status())}\n\n`);
          clients.add(res);
          res.write(`event: metadata\ndata: ${JSON.stringify(metadata.get())}\n\n`);
          const previews = agent.browserPreviews();
          if (previews.length) res.write(`event: session-warm-cache\ndata: ${JSON.stringify(previews)}\n\n`);
          const heartbeat = setInterval(() => {
            if (res.writableEnded || res.destroyed || res.writableLength > 4 * 1024 * 1024) { res.destroy(); return; }
            res.write('event: heartbeat\ndata: null\n\n');
          }, 10_000);
          res.on('close', () => { clearInterval(heartbeat); clients.delete(res); });
          return;
        }
        if (req.method !== 'POST') return json(res, 404, { error: 'Not found.' });
        if (path === '/api/tikz') {
          const { source } = await body(req, tikzSourceLimit * 6 + 100);
          if (!isTikzPicture(source)) return json(res, 400, { error: 'Expected one tikzpicture (up to 16 KiB).' });
          const controller = new AbortController();
          const abort = () => controller.abort();
          res.once('close', abort);
          if (res.destroyed) abort();
          try {
            const image = await renderTikz(source, controller.signal);
            if (res.destroyed) return;
            return image ? json(res, 200, { image }) : json(res, 422, { error: 'Couldn’t render TikZ.' });
          } finally { res.off('close', abort); }
        }
        // History pagination is read-only. All other authenticated POSTs own an
        // admission slot before their bodies are read, so an in-flight request
        // cannot resume on the far side of a successful drain lock.
        if (path !== '/api/history') {
          if (draining || updateStopping) throw new Conflict('Canvas is updating. Try again after it reloads.');
          ++writes;
          admittedWrite = true;
        }
        const input = await body(req, path === '/api/command' ? PROMPT_REQUEST_BYTES : path === '/api/notes/polish' ? 100_000 : undefined);
        switch (path) {
          case '/api/new': {
            const settings: NewChatSettings = {};
            if (input.model !== undefined) {
              if (!input.model || typeof input.model !== 'object') throw new Error('Invalid model.');
              const model = input.model as Record<string, unknown>;
              settings.model = { id: text(model.id, 'model id'), provider: text(model.provider, 'model provider') };
            }
            if (input.thinkingLevel !== undefined) {
              const command = controlCommand({ type: 'set_thinking_level', level: input.thinkingLevel });
              if (command.type === 'set_thinking_level') settings.thinkingLevel = command.level;
            }
            return json(res, 200, await agent.open({ folderId: input.folderId === undefined ? UNSORTED : text(input.folderId, 'folder id'), settings }));
          }
          case '/api/open': return json(res, 200, await agent.open({ path: text(input.path, 'conversation id') }));
          case '/api/history': return json(res, 200, await agent.history(text(input.sessionId, 'session id'), text(input.before, 'history cursor')));
          case '/api/command': return json(res, 200, await agent.command(text(input.sessionId, 'session id'), controlCommand(input.command)) ?? null);
          case '/api/dequeue': return json(res, 200, await agent.dequeue(text(input.sessionId, 'session id'), text(input.submissionId, 'submission id')));
          case '/api/review-thinking-level': {
            const level = input.level;
            if (level !== null && !isThinkingLevel(level)) throw new Error('Invalid review thinking level.');
            return json(res, 200, await agent.setReviewThinkingLevel(text(input.sessionId, 'session id'), level));
          }
          case '/api/rewrite': {
            const annotation = input.annotation;
            if (annotation !== undefined && (!annotation || typeof annotation !== 'object' || Array.isArray(annotation) || input.text !== undefined)) {
              throw new Error('Invalid annotation edit.');
            }
            const edit = annotation === undefined ? text(input.text, 'replacement') : annotation as { index: number; comment: string };
            return json(res, 200, await agent.rewrite(text(input.sessionId, 'session id'), text(input.revision, 'history revision'), input.position as number, edit));
          }
          case '/api/read': return json(res, 200, await agent.markRead(text(input.path, 'conversation id'), input.completed as number));
          case '/api/hooks': {
            const key = text(input.key, 'hook key'), hash = text(input.hash, 'hook version');
            const action = input.action;
            if (action !== 'trust' && action !== 'remove') throw new Error('Invalid hook action.');
            const sessionId = agent.view.state?.sessionId;
            if (input.sessionId !== (sessionId ?? null)) throw new Conflict('The conversation changed.');
            const threadId = agent.activeNativeThreadId(agent.view.state?.sessionFile);
            const scope = threadId ? { threadId } : { cwds: [agent.view.cwd || cwd] };
            const current = await listHooks(codex, scope);
            const matches = current.hooks.filter(hook => hook.key === key && hook.currentHash === hash);
            if (agent.view.state?.sessionId !== sessionId || matches.length !== 1) throw new Conflict('The hook changed. Review it again.');
            const [hook] = matches;
            if (hook.trust === 'managed' || (action === 'trust' && !hook.canTrust)) throw new Conflict('This hook cannot be changed here.');
            await setHookState(codex, hook, action);
            const next = await listHooks(codex, scope);
            const updated = next.hooks.find(item => item.key === key);
            if (!next.available || (action === 'remove' ? !!updated : updated?.trust !== 'trusted' || updated.currentHash !== hash)) {
              throw new Conflict('Codex did not confirm the change.');
            }
            return json(res, 200, next);
          }
          case '/api/archive-chat': await agent.archiveChat(text(input.path, 'conversation id')); return json(res, 200, {});
          case '/api/delete-chat': await agent.deleteChat(text(input.path, 'conversation id')); return json(res, 200, {});
          case '/api/rename': await agent.rename(text(input.path, 'conversation id'), text(input.name, 'name')); return json(res, 200, {});
          case '/api/details-width': {
            const width = validateRightPaneWidth(input.width);
            const next = await metadata.update(m => ({ ...m, rightPaneWidth: width }));
            publish('metadata', next);
            return json(res, 200, { width });
          }
          case '/api/folder-prompt': {
            const id = text(input.folderId, 'folder id'), prompt = validateFolderPrompt(input.prompt);
            const next = await metadata.update(current => {
              if (!current.groups.some(folder => folder.id === id)) throw new Conflict('This folder no longer exists.');
              const prompts = { ...current.folderPrompts, [id]: prompt };
              if (!prompt) delete prompts[id];
              return { ...current, folderPrompts: prompts };
            });
            publish('metadata', next);
            return json(res, 200, next);
          }
          case '/api/folder-directory': {
            const id = text(input.folderId, 'folder id'), cwd = text(input.cwd, 'working directory');
            const current = metadata.get();
            const target = current.groups.find(folder => folder.id === id);
            if (!target || id === UNSORTED || target.parentId) throw new Conflict('This folder’s working directory cannot be changed.');
            const next = await agent.savePreferences({ ...current, groups: current.groups.map(folder => folder.id === id ? { ...folder, cwd } : folder) });
            publish('metadata', next);
            return json(res, 200, next);
          }
          case '/api/mcp-icon': {
            const { server, src } = input;
            if (!validMcpServerName(server)) throw new Error('Invalid MCP server name.');
            const icon = src === null ? null : customMcpIcon(src);
            const next = await metadata.update(current => {
              const overrides = icon === null ? { ...current.mcpIconOverrides } : { ...current.mcpIconOverrides, [server]: icon };
              if (icon === null) delete overrides[server];
              return { ...current, mcpIconOverrides: overrides };
            });
            publish('metadata', next);
            return json(res, 200, next);
          }
          case '/api/ui': {
            const next = await agent.savePreferences(input);
            if (next.notePolishEnabled === false) for (const request of noteRequests) request.abort();
            publish('metadata', next);
            return json(res, 200, next);
          }
          case '/api/context': {
            const path = text(input.path, 'conversation id');
            await sessions.requireKnown(path);
            const operation = input.operation as Record<string, unknown> | undefined;
            const next = await metadata.update(m => {
              const current = m.sessionContexts[path] ?? [];
              let contexts = current;
              if (operation !== undefined) {
                if (!operation || typeof operation !== 'object' || typeof operation.id !== 'string' ||
                    !['remove', 'replace'].includes(String(operation.type))) throw new Error('Invalid Context edit.');
                if (!current.some(item => item.id === operation.id)) throw new Conflict('This Context entry has changed.');
                if (operation.type === 'remove') contexts = current.filter(item => item.id !== operation.id);
                else {
                  const value = text(operation.text, 'Context text').trim();
                  contexts = current.map(item => {
                    if (item.id !== operation.id) return item;
                    const replacement = { ...item, text: value };
                    if (!eligibleContext(replacement)) throw new Error('Context only keeps assumptions and explicit agent permission limits.');
                    return replacement;
                  });
                }
              } else contexts = validateSessionContexts({ [path]: input.contexts })[path];
              return { ...m, sessionContexts: { ...m.sessionContexts, [path]: contexts } };
            });
            publish('metadata', next);
            agent.contextChanged(path);
            return json(res, 200, next);
          }
          case '/api/notes/polish': {
            if (metadata.get().notePolishEnabled !== true) throw new Conflict('Auto-polish notes is turned off.');
            const note = text(input.text, 'note');
            if (!note.trim() || note.length > NOTE_LIMIT) throw new Error('Invalid note text.');
            const controller = new AbortController();
            const abort = () => controller.abort();
            res.once('close', abort);
            noteRequests.add(controller);
            try {
              const polished = await agent.polishNotes(note, controller.signal);
              if (res.destroyed) return;
              if (controller.signal.aborted) throw new Conflict('Auto-polish notes was stopped.');
              return json(res, 200, { text: polished });
            } catch (error) {
              if (res.destroyed) return;
              if (controller.signal.aborted) throw new Conflict('Auto-polish notes was stopped.');
              const code = error instanceof BackgroundFailure ? error.kind : 'unavailable';
              const failures = {
                'codex-auth': [409, 'Sign in to Codex, then retry.'],
                'timed-out': [504, 'Note polish timed out.'],
                'invalid-result': [502, 'The formatter returned an unusable result.'],
                'unavailable': [503, 'Note polish is temporarily unavailable.'],
              } as const;
              return json(res, failures[code][0], { code, error: failures[code][1] });
            } finally { res.off('close', abort); noteRequests.delete(controller); }
          }
          case '/api/bookmarks': {
            const path = text(input.path, 'conversation id');
            await sessions.requireKnown(path);
            const operation = input.operation;
            const next = await metadata.update(m => {
              const current = m.sessionBookmarks[path] ?? [];
              let bookmarks;
              if (operation && typeof operation === 'object' && !Array.isArray(operation)) {
                const op = operation as Record<string, unknown>;
                if (op.type === 'add') {
                  const bookmark = validateSessionBookmarks({ [path]: [op.bookmark] })[path][0];
                  bookmarks = current.some(value => value.id === bookmark.id) ? current : [...current, bookmark];
                } else if (op.type === 'remove') {
                  const id = text(op.id, 'bookmark id');
                  bookmarks = current.filter(value => value.id !== id);
                } else throw new Error('Invalid bookmark operation.');
              } else bookmarks = validateSessionBookmarks({ [path]: input.bookmarks })[path];
              return { ...m, sessionBookmarks: { ...m.sessionBookmarks, [path]: bookmarks } };
            });
            publish('metadata', next);
            return json(res, 200, next);
          }
          default: return json(res, 404, { error: 'Not found.' });
        }
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed.' });
      if (path.split('/').some(p => ['.git', '.canvas', '.reference', '.cache', '.env'].includes(p) || p.startsWith('.env.'))) return json(res, 404, { error: 'Not found.' });
      if (vite) {
        vite.middlewares(req, res, () => json(res, 404, { error: 'Not found.' }));
        return;
      }
      const directory = resolve(root, 'dist');
      const file = resolve(directory, path === '/' ? 'index.html' : `.${path}`);
      if (!isInside(directory, file) || !(await stat(file)).isFile()) return json(res, 404, { error: 'Not found.' });
      const content = await readFile(file);
      res.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream', 'Cache-Control': 'no-store' });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      const status = error instanceof Conflict ? 409 : (error as NodeJS.ErrnoException).code === 'ENOENT' ? 404 : 400;
      json(res, status, { error: error instanceof Error ? error.message : String(error), ...(error instanceof PromptAdmissionUncertain ? { admissionUncertain: true } : {}) });
    } finally { if (admittedWrite) --writes; }
  }
  await new Promise<void>((done, fail) => {
    server.once('error', fail);
    server.listen(options.port ?? 5173, '127.0.0.1', done);
  });
  port = (server.address() as { port: number }).port;
  agent.warmBackgroundModel();
  // A small periodic scan also handles atomic saves, directory recreation, and
  // filesystems where watch events are unreliable. No scans while no tab is open.
  const toolRenderingTimer = setInterval(() => {
    if (clients.size) void refreshToolRendering().catch(error => console.warn('Cannot refresh tool-rendering rules:', error));
  }, 1000);
  toolRenderingTimer.unref();
  return {
    server, agent, sessions, metadata, token, url: `http://127.0.0.1:${port}`,
    async close(reason = 'server shutdown') {
      toolRenderingClosing = true;
      clearInterval(toolRenderingTimer);
      const closed = new Promise<void>((done, fail) => server.close(error => error ? fail(error) : done()));
      const closingClients = [...clients];
      clients.clear();
      for (const client of closingClients) client.end();
      // Browsers can leave an interrupted asset request or SSE socket open.
      // This process is shutting down; do not wait for the browser to close it.
      server.closeAllConnections();
      sessions.close();
      await agent.stop(reason);
      await codex.close();
      await metadata.flush();
      await vite?.close();
      await closed;
    },
  };
}

if (isMainModule(import.meta.url)) {
  const supervisorToken = process.env.CANVAS_SUPERVISOR_TOKEN;
  const launchToken = process.env.CANVAS_LAUNCH_TOKEN;
  const updates = process.env.CANVAS_SUPERVISOR_UPDATES !== '0';
  delete process.env.CANVAS_SHUTDOWN_HOOK;
  delete process.env.CANVAS_SHUTDOWN_HOOK_CONFIG;
  delete process.env.CANVAS_SUPERVISOR_UPDATES;
  delete process.env.CANVAS_SUPERVISOR_TOKEN;
  delete process.env.CANVAS_LAUNCH_TOKEN;
  const app = await createCanvasServer({
    dev: process.argv.includes('--dev'), port: launchPort(), dataDir: process.env.CANVAS_DATA_DIR,
    ...(supervisorToken !== undefined || launchToken !== undefined ? {
      supervisor: { token: supervisorToken ?? '', launchToken: launchToken ?? '', shutdown: reason => stop(reason), updates },
    } : {}),
  });
  if (supervisorToken === undefined) console.log(`\nCanvas · Codex\n${app.url}/#${app.token}\n\nOpen this private launch URL in your browser. Ctrl+C stops Canvas and Codex.\n`);
  let stopping = false;
  const stop = (reason = 'server shutdown') => {
    if (stopping) return;
    stopping = true;
    void app.close(reason).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGHUP', () => stop('SIGHUP'));
  if (process.platform === 'win32') process.on('SIGBREAK', () => stop('SIGBREAK'));
}
