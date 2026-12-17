import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer, request } from 'node:http';
import { pipeline } from 'node:stream';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { createShutdownSchedule, runShutdownHook, shutdownHookConfig as defaultShutdownHookConfig } from './shutdown-hook.mjs';

const exec = promisify(execFile);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const hash = /^[a-f0-9]{40,64}$/;
const tabId = /^[a-f0-9-]{36}$/i;
const privatePath = '/api/update/drain';
const statusPath = '/api/update/status';
const tabLeaseMs = 60_000;
const write = (res, status, value) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(value));
};
function sameSecret(a, b) {
  if (typeof a !== 'string') return false;
  const actual = Buffer.from(a), expected = Buffer.from(b);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(server.address().port);
    });
  });
}
async function body(req) {
  if (req.headers['content-type']?.split(';', 1)[0] !== 'application/json') throw Error();
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    if ((bytes += chunk.length) > 2048) throw Error();
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString());
  if (!value || typeof value.id !== 'string' || !tabId.test(value.id) || typeof value.blocked !== 'boolean' ||
      (value.shutdownBlocked !== undefined && typeof value.shutdownBlocked !== 'boolean') ||
      (value.locked !== undefined && (typeof value.locked !== 'string' || !tabId.test(value.locked))) ||
      (value.leaving !== undefined && value.leaving !== true)) throw Error();
  return value;
}

// The host keeps the browser's port and credentials. The replaceable worker
// owns the app process, request handling, update policy, and shutdown hooks.
export const updateHandoffVersion = 1;

export async function startUpdateSupervisor(projectRoot, options = {}) {
  const { port = 5173, onShutdown } = options;
  const stopping = new AbortController();
  const reservation = createServer();
  const childPort = await listen(reservation, 0);
  await new Promise(resolve => reservation.close(resolve));
  let active, polling, timer, launching = true;
  const server = createServer((req, res) => {
    if (launching || !active) return write(res, 503, { error: 'Canvas is starting.' });
    void active.handle(req, res).catch(() => {
      if (!res.headersSent) write(res, 500, { error: 'Update supervisor error.' });
      else res.destroy();
    });
  });
  const publicPort = await listen(server, port);
  const host = {
    publicPort, childPort, signal: stopping.signal, tabs: new Map(),
    auth: randomBytes(32).toString('hex'), secret: randomBytes(32).toString('hex'),
    adopt(worker) { active = worker; },
  };
  function check(startup = false) {
    if (polling || !active || active.didAutoStop() || host.signal.aborted) return polling;
    polling = active.check(startup).finally(() => {
      polling = undefined;
      if (active?.didAutoStop()) onShutdown?.();
    });
    return polling;
  }
  async function close() {
    stopping.abort();
    clearInterval(timer);
    try {
      await polling;
      await active?.close();
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
  try {
    active = await createUpdateWorker(projectRoot, options, host);
    if (!active) { await close(); return; }
    await active.start();
    await check(true);
    await active.verify();
    launching = false;
    timer = setInterval(check, 2400);
    return { url: 'http://127.0.0.1:' + publicPort, token: host.auth, check, close };
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }
}

export async function createUpdateWorker(projectRoot, settings, host, candidate) {
  const { interval = 180_000, log = console.log, skipUnsupported = false, dev = true, shutdownHook, manageShutdownHooks } = settings;
  const shutdownHookConfig = settings.shutdownHookConfig ?? (manageShutdownHooks ? defaultShutdownHookConfig() : undefined);
  const { publicPort, childPort, auth, secret, signal, tabs } = host;
  const tracking = 'refs/canvas-updater/' + randomUUID();
  const options = { cwd: projectRoot, windowsHide: true, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 };
  const runGit = async (timeout, ...args) => (await exec('git', args, {
    ...options, timeout, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
  })).stdout.trim();
  const git = (...args) => runGit(45_000, ...args);
  let origin = candidate?.origin, startHead = candidate?.head;
  if (dev && !candidate) try {
    origin = await git('remote', 'get-url', 'origin');
    startHead = await git('rev-parse', 'HEAD');
    if (!hash.test(startHead) || await git('symbolic-ref', '--short', 'HEAD') !== 'main') throw new Error('Unsupported checkout.');
  } catch (error) {
    origin = startHead = undefined;
    if (!shutdownHook && !shutdownHookConfig && skipUnsupported) return;
    if (!shutdownHook && !shutdownHookConfig) throw new Error('Canvas auto-update runs only from a local main checkout with an origin remote.', { cause: error });
  }
  const backend = 'http://127.0.0.1:' + childPort;
  const cookie = 'canvas_' + childPort + '=' + auth;
  const roots = new Set();
  let revision = randomUUID(), phase = candidate ? 'ready' : 'idle', generation;
  const working = candidate?.stage ?? { root: projectRoot, head: startHead };
  let child;
  let refused, staged, updateWaitReason, reportedCheckout = false;
  // The backend's hook revision starts at zero after each verified handoff.
  const restoreHookSchedule = saved => saved && {
    path: saved.path, version: 0, schedule: createShutdownSchedule(undefined, saved.schedule),
  };
  let hookSchedule = restoreHookSchedule(candidate?.shutdownSchedule);
  let autoStopped = false, preparingShutdown = false;

  function trusted(req) {
    const host = req.headers.host;
    if (host !== `127.0.0.1:${publicPort}` && host !== `localhost:${publicPort}`) return false;
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://${host}`) return false;
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return false;
    return ['GET', 'HEAD'].includes(req.method) || (origin === `http://${host}` && req.headers['x-canvas-request'] === '1');
  }
  function prune() {
    for (const [id, tab] of tabs) {
      // Retain a known unsent draft until its tab leaves or reports it cleared.
      if (!tab.blocked && Date.now() - tab.seen > tabLeaseMs) tabs.delete(id);
    }
  }
  const snapshot = () => ({ phase, revision, ...(generation ? { generation } : {}),
    ...(preparingShutdown ? { shutdown: true } : {}), shutdownDeadline: hookSchedule?.schedule.displayDeadline() ?? null });
  async function handle(req, res) {
    if (!trusted(req)) return write(res, 403, { error: 'Untrusted browser request.' });
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname); }
    catch { return write(res, 400, { error: 'Invalid request.' }); }
    if (pathname === statusPath) {
      if (req.method !== 'POST') return write(res, 405, { error: 'Method not allowed.' });
      const token = req.headers.cookie?.split(/;\s*/).find(part => part.startsWith(`canvas_${childPort}=`))?.slice(`canvas_${childPort}=`.length);
      if (!sameSecret(token, auth)) return write(res, 401, { error: 'Connect to Canvas first.' });
      try {
        const entry = await body(req);
        prune();
        if (entry.leaving) tabs.delete(entry.id);
        else if (tabs.has(entry.id) || tabs.size < 100) tabs.set(entry.id, { ...entry, seen: Date.now() });
        else return write(res, 429, { error: 'Too many Canvas tabs.' });
        return write(res, 200, snapshot());
      } catch { return write(res, 400, { error: 'Invalid update status.' }); }
    }
    if (pathname.startsWith('/api/update/')) return write(res, 404, { error: 'Not found.' });
    if (phase === 'stopping') return write(res, 503, { error: 'Canvas is stopping.' });
    if (!child || phase === 'updating') return write(res, 503, { error: 'Canvas is updating. Try again shortly.' });
    const headers = { ...req.headers, host: `127.0.0.1:${childPort}` };
    if (headers.origin !== undefined) headers.origin = backend;
    delete headers['x-forwarded-host'];
    delete headers['x-forwarded-for'];
    const remote = request(backend, { path: req.url, method: req.method, headers }, response => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      // A response can abort after headers (SSE in particular). End the
      // public stream too, so EventSource can reconnect to a fresh snapshot.
      pipeline(response, res, () => {});
    });
    remote.on('error', () => {
      if (res.headersSent) res.destroy();
      else write(res, 503, { error: 'Canvas is restarting.' });
    });
    res.on('close', () => remote.destroy());
    req.pipe(remote);
  }

  async function drain(action, workVersion, hookPath, hookVersion) {
    return fetch(backend + privatePath, {
      method: 'POST', signal: AbortSignal.timeout(4_000),
      headers: { Origin: backend, Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json', 'X-Canvas-Request': '1' },
      body: JSON.stringify({ action, workVersion, hookPath, hookVersion }),
    });
  }
  function spawnApp(root) {
    const env = { ...process.env, CANVAS_SUPERVISOR_TOKEN: secret, CANVAS_LAUNCH_TOKEN: auth,
      CANVAS_SUPERVISOR_UPDATES: origin ? '1' : '0', CANVAS_SHUTDOWN_HOOK: shutdownHook ?? '',
      CANVAS_SHUTDOWN_HOOK_CONFIG: shutdownHookConfig ?? '' };
    if (dev && process.platform === 'win32' && process.arch === 'x64') {
      const binding = join(root, 'node_modules/@rolldown/binding-win32-x64-msvc/rolldown-binding.win32-x64-msvc.node');
      if (existsSync(binding)) env.NAPI_RS_NATIVE_LIBRARY_PATH ??= binding;
    }
    const processChild = spawn(process.execPath, [join(root, 'server/index.ts'), ...(dev ? ['--dev'] : []), '--port', String(childPort)],
      { cwd: projectRoot, env, stdio: 'inherit', windowsHide: true });
    const dead = new Promise(resolve => {
      processChild.once('error', resolve);
      processChild.once('exit', code => resolve(new Error(`Canvas server stopped (${code ?? 'signal'}).`)));
    });
    return { processChild, dead };
  }
  async function ready(processChild) {
    const check = async () => {
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline && !signal.aborted && processChild.processChild.exitCode === null && processChild.processChild.signalCode === null) {
        try {
          const response = await fetch(backend + '/api/bootstrap', { headers: { Cookie: cookie }, signal: AbortSignal.timeout(1000) });
          if (response.ok && (await response.json()).metadata) return;
        } catch { /* Wait until Canvas and its app-server connection are ready. */ }
        await delay(200);
      }
      throw new Error('Canvas did not become ready.');
    };
    await Promise.race([check(), processChild.dead.then(error => { throw error; })]);
  }
  async function stopChild(instance, locked = false) {
    if (!instance) return;
    if (locked) {
      const response = await drain('shutdown');
      if (response.status === 409) return false;
      if (!response.ok) throw new Error('Canvas could not shut down safely.');
    }
    else instance.processChild.kill('SIGTERM');
    return waitForChildExit(instance, !locked);
  }
  async function waitForChildExit(instance, force = true) {
    let timer;
    try {
      const didExit = await Promise.race([instance.dead.then(() => true), new Promise(resolve => { timer = setTimeout(() => resolve(false), 4000); })]);
      if (!didExit) {
        if (!force) {
          // If native activity crossed the shutdown response, the backend
          // cancels the update and stays alive. Do not kill active work.
          log('Canvas is waiting for its previous server to close safely.');
          for (;;) {
            const observed = await Promise.race([
              instance.dead.then(() => 'exited'),
              drain('status').then(response => response.ok ? 'cancelled' : 'waiting').catch(() => 'waiting'),
            ]);
            if (observed === 'exited') return true;
            if (observed === 'cancelled') return false;
            if (await Promise.race([instance.dead.then(() => true), delay(1000).then(() => false)])) return true;
          }
        } else {
          instance.processChild.kill('SIGKILL');
          await instance.dead;
        }
      }
      return true;
    } finally { clearTimeout(timer); }
  }
  async function removeStage(stage) {
    if (!stage || stage.root === projectRoot) return;
    try {
      await git('worktree', 'remove', '--force', stage.root);
      roots.delete(stage);
    } catch { /* Leave Git's record rather than deleting an unexpected path. */ }
  }
  async function cleanAt(head) {
    return await git('symbolic-ref', '--short', 'HEAD') === 'main' && await git('rev-parse', 'HEAD') === head &&
      await git('remote', 'get-url', 'origin') === origin && !(await git('status', '--porcelain', '--untracked-files=normal'));
  }
  function updateTabs() {
    // A discarded browser tab may never send pagehide. A fresh heartbeat,
    // rather than its last known state, decides whether it can delay an update.
    // A returning tab still retains its drafts and controls its own reload.
    const now = Date.now();
    return [...tabs.values()].filter(tab => now - tab.seen <= tabLeaseMs);
  }
  function waitForUpdate(reason) {
    if (updateWaitReason !== reason) log(`Canvas update waiting: ${reason}.`);
    updateWaitReason = reason;
    return false;
  }
  async function prepareCandidate(args, runtime, step) {
    try { await exec(process.execPath, [process.env.npm_execpath, ...args], runtime); }
    catch (error) {
      const npmCode = String(error.stderr ?? '').match(/^npm (?:error|ERR!) code ([A-Z][A-Z0-9_]+)\s*$/m)?.[1];
      const reason = error.killed ? 'timed out' : npmCode ?? (error.code != null ? `exit ${error.code}` : 'failed');
      throw new Error(`${step} (${reason}); will retry on the next check.`, { cause: error });
    }
  }
  async function stage(head) {
    if (!process.env.npm_execpath) throw new Error('Start auto-update with npm so candidate dependencies can be installed.');
    // A live Vite server watches the checkout. Keep candidate tsconfig and
    // dependency changes outside that tree until we're ready to hand off.
    const root = await mkdtemp(join(tmpdir(), 'canvas-update-worktree-'));
    await rm(root, { recursive: true });
    const candidate = { root, head };
    await git('worktree', 'add', '--detach', root, head);
    roots.add(candidate);
    try {
      const runtime = { ...options, cwd: root, signal, timeout: 180_000 };
      await prepareCandidate(['ci', '--prefer-offline', '--no-audit', '--no-fund'], runtime, 'could not install dependencies');
      await prepareCandidate(['run', 'build'], runtime, 'could not build the new version');
      return candidate;
    } catch (error) { await removeStage(candidate); throw error; }
  }
  async function performUpdate(candidate) {
    if (signal.aborted) return false;
    prune();
    if (updateTabs().some(tab => tab.blocked)) return waitForUpdate('an open browser tab is busy or has unsaved input');
    if (!(await drain('check')).ok) return waitForUpdate('Canvas has active or queued work');
    if (!(await cleanAt(working.head))) return waitForUpdate('the main checkout has local changes');
    const previous = working;
    phase = 'prepare'; generation = randomUUID();
    let locked = false, restarted = false, next, shutdownSchedule;
    try {
      const until = Date.now() + 6500;
      for (;;) {
        prune();
        if (signal.aborted) return false;
        if (updateTabs().some(tab => tab.blocked)) return waitForUpdate('an open browser tab is busy or has unsaved input');
        if (Date.now() > until) return waitForUpdate('a browser tab has not acknowledged the update');
        if (updateTabs().every(tab => tab.locked === generation)) break;
        await delay(100);
      }
      if (!(await cleanAt(previous.head))) return false;
      // The set may have changed during Git I/O or the HTTP lock request.
      if (updateTabs().some(tab => tab.blocked || tab.locked !== generation)) return false;
      locked = (await drain('lock')).ok;
      if (!locked || updateTabs().some(tab => tab.blocked || tab.locked !== generation) || signal.aborted) return false;
      const candidateModule = await import(pathToFileURL(join(candidate.root, 'scripts/update-supervisor.mjs')).href);
      if (candidateModule.updateHandoffVersion !== updateHandoffVersion || typeof candidateModule.createUpdateWorker !== 'function') {
        throw new Error('The candidate does not support launcher handoff.');
      }
      // Preserve the cutoff across a launcher update without restoring a
      // schedule for a script changed since the last tick. No writes are
      // admitted while the backend is locked.
      if (hookSchedule) {
        const response = await drain('status');
        const { hookPath, hookVersion } = response.ok ? await response.json() : {};
        if (hookPath === hookSchedule.path && hookVersion === hookSchedule.version) {
          shutdownSchedule = { path: hookPath, schedule: hookSchedule.schedule.snapshot() };
        }
      }
      next = await candidateModule.createUpdateWorker(projectRoot, settings, host, { origin, head: candidate.head, stage: candidate, shutdownSchedule });
      if (!next || !['start', 'verify', 'handle', 'check', 'didAutoStop', 'claim', 'close'].every(method => typeof next[method] === 'function')) {
        throw new Error('Invalid candidate launcher.');
      }
      if (updateTabs().some(tab => tab.blocked || tab.locked !== generation) || signal.aborted) return false;
      phase = 'updating';
      if (!(await stopChild(child, true))) return false;
      child = undefined; restarted = true;
      hookSchedule = undefined;
      if (signal.aborted) return false;
      await next.start();
      if (!(await cleanAt(previous.head))) throw new Error('Checkout changed during the update.');
      await git('merge', '--ff-only', '--no-edit', candidate.head);
      next.claim();
      roots.delete(candidate);
      staged = undefined;
      host.adopt(next);
      next = undefined;
      log(`Canvas updated to ${candidate.head.slice(0, 8)}.`);
      await cleanup();
      return true;
    } catch (error) {
      refused = candidate.head;
      log(`Canvas update skipped: ${String(error.message).split('\n')[0]}`);
      if (restarted && !signal.aborted) {
        if (next) { await next.close(); next = undefined; }
        child = spawnApp(previous.root);
        await ready(child);
        hookSchedule = restoreHookSchedule(shutdownSchedule);
        revision = randomUUID(); phase = 'ready';
        log('Canvas restored the previous version.');
      }
      return false;
    } finally {
      if (next && typeof next.close === 'function') await next.close();
      if (locked && !restarted) await drain('unlock').catch(() => {});
      if (phase !== 'ready') phase = 'idle';
      generation = undefined;
    }
  }
  async function considerShutdown(hookPath, hookVersion) {
    if (!hookPath) { hookSchedule = undefined; return; }
    if (signal.aborted || !Number.isSafeInteger(hookVersion)) return;
    if (hookSchedule?.path !== hookPath || hookSchedule.version !== hookVersion) {
      hookSchedule = { path: hookPath, version: hookVersion, schedule: createShutdownSchedule() };
    }
    const { schedule } = hookSchedule;
    if (schedule.shouldCheck(Date.now())) {
      const reported = await runShutdownHook(hookPath, projectRoot, signal);
      // Don't advertise a newly returned deadline if the hook was disabled or
      // replaced while it was running.
      const status = await drain('status');
      const current = status.ok ? await status.json() : null;
      if (current?.hookPath !== hookPath || current.hookVersion !== hookVersion) { hookSchedule = undefined; return; }
      schedule.record(reported, Date.now());
    }
    if (signal.aborted || !child || !schedule.due(Date.now())) return;

    // A confirmed deadline is a stop, not an update. The backend rechecks
    // the hook, then interrupts work and closes without an idle/browser vote.
    phase = 'stopping'; preparingShutdown = true; generation = randomUUID();
    try {
      const response = await drain('scheduled-shutdown', undefined, hookPath, hookVersion);
      if (response.status === 409) { hookSchedule = undefined; return; }
      if (!response.ok) throw new Error('Canvas could not stop at its shutdown deadline.');
      await waitForChildExit(child);
      child = undefined;
      autoStopped = true;
      log('Canvas stopped by its auto-shutdown hook.');
    } finally {
      if (!autoStopped) {
        phase = 'idle'; preparingShutdown = false; generation = undefined;
      }
    }
  }

  let lastFetch = candidate ? Date.now() : 0;
  async function tick(startup = false) {
    if (signal.aborted) return;
    const status = await drain('status');
    if (!status.ok) return;
    const { enabled, hookPath, hookVersion } = await status.json();
    if (!startup) await considerShutdown(hookPath, hookVersion);
    if (autoStopped || signal.aborted || !origin) return;
    if (enabled !== true) {
      await removeStage(staged); staged = undefined;
      lastFetch = 0;
      return;
    }
    if (!staged && Date.now() - lastFetch < interval) return;
    if (Date.now() - lastFetch >= interval) {
      if (!(await cleanAt(working.head))) {
        if (!reportedCheckout) log('Canvas auto-update is waiting for an unchanged, clean main checkout.');
        reportedCheckout = true;
        return;
      }
      reportedCheckout = false;
      lastFetch = Date.now();
      if (startup) log('Checking for Canvas updates…');
      await runGit(startup ? 6_000 : 45_000, 'fetch', '--no-tags', 'origin', '+refs/heads/main:' + tracking);
      const head = await git('rev-parse', tracking);
      if (!hash.test(head) || head === working.head || head === refused) {
        await removeStage(staged); staged = undefined;
        return;
      }
      try { await git('merge-base', '--is-ancestor', working.head, head); }
      catch { refused = head; await removeStage(staged); staged = undefined; log('Canvas update skipped: local main and origin/main diverged.'); return; }
      if (staged?.head !== head) {
        await removeStage(staged); staged = undefined;
        updateWaitReason = undefined;
        // Staging has not interrupted the running app. A temporary npm or
        // build failure must not blacklist this revision until Canvas restarts.
        staged = await stage(head);
      }
    }
    if (staged && staged.head !== refused) {
      await performUpdate(staged);
      if (staged?.head === refused) { await removeStage(staged); staged = undefined; }
    }
  }

  async function cleanup() {
    await Promise.all([...roots].map(removeStage));
    if (origin) await git('update-ref', '-d', tracking).catch(() => {});
  }
  return {
    handle,
    async start() { child = spawnApp(working.root); await ready(child); },
    verify: () => ready(child),
    check: startup => tick(startup).catch(error => {
      if (!signal.aborted) log(`Canvas update skipped: ${String(error.message).split('\n')[0]}`);
    }),
    didAutoStop: () => autoStopped,
    claim: () => { if (candidate) roots.add(candidate.stage); },
    async close() {
      await stopChild(child).catch(() => {});
      child = undefined;
      await cleanup();
    },
  };
}
