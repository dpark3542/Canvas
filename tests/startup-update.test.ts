import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
// @ts-expect-error Runtime JavaScript launcher, not bundled into Canvas.
import { startUpdateSupervisor } from '../scripts/update-supervisor.mjs';
// @ts-expect-error Runtime JavaScript launcher, not bundled into Canvas.
import { prepareProduction } from '../scripts/production.mjs';

const source = `
  import { createServer } from 'node:http';
  import { readFileSync } from 'node:fs';
  import { fileURLToPath } from 'node:url';
  import { isMainModule } from './entrypoint.ts';
  if (!isMainModule(import.meta.url)) process.exit(0);
  const port = Number(process.argv.at(-1));
  const dev = process.argv.includes('--dev');
  const updates = process.env.CANVAS_SUPERVISOR_UPDATES === '1';
  const enabled = (() => {
    try { return updates && JSON.parse(readFileSync('.cache/fixture-ui.json', 'utf8')).autoUpdateEnabled !== false; }
    catch { return updates; }
  })();
  const server = createServer(async (req, res) => {
    if (req.url === '/api/connect') {
      res.setHeader('Set-Cookie', 'canvas_' + port + '=' + process.env.CANVAS_LAUNCH_TOKEN + '; HttpOnly; Path=/');
      res.end('{}');
    } else if (req.url === '/api/bootstrap') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ metadata: {}, build: BUILD, dev, updates, runDir: fileURLToPath(new URL('..', import.meta.url)) }));
    } else if (req.url === '/') {
      res.end(dev ? 'vite' : readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8'));
    } else if (req.url === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('event: fixture\\ndata: null\\n\\n');
      setTimeout(() => res.destroy(), 100);
    } else if (req.url === '/api/update/drain') {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { action } = JSON.parse(body);
      res.setHeader('Content-Type', 'application/json');
      if (action === 'shutdown') res.once('finish', () => process.exit(0));
      res.end(JSON.stringify({ enabled }));
    } else { res.writeHead(404).end(); }
  });
  process.on('SIGTERM', () => process.exit(0));
  server.listen(port, '127.0.0.1');
`;

async function setup(t: TestContext, candidate = source.replace('BUILD', '2'), options: { defer?: boolean; invalidLauncher?: boolean; failFirstBuild?: boolean; missingAssets?: boolean; changedDependencies?: boolean } = {}) {
  await mkdir(resolve('.cache'), { recursive: true });
  const root = await mkdtemp(resolve('.cache/startup-git-'));
  const remote = join(root, 'remote'), checkout = join(root, 'checkout');
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  git(root, 'init', '--bare', '-b', 'main', remote);
  git(root, 'clone', remote, checkout);
  git(checkout, 'config', 'user.name', 'Canvas test');
  git(checkout, 'config', 'user.email', 'fixture@example.invalid');
  await mkdir(join(checkout, 'server'));
  await mkdir(join(checkout, 'scripts'));
  await writeFile(join(checkout, 'server/entrypoint.ts'), await readFile('server/entrypoint.ts', 'utf8'));
  const workerFile = 'scripts/update-supervisor.mjs';
  const worker = await readFile(workerFile, 'utf8');
  await writeFile(join(checkout, workerFile), worker);
  await writeFile(join(checkout, '.gitignore'), '.cache/\nnode_modules/\ndist/\n');
  await writeFile(join(checkout, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0', type: 'module', scripts: { build: 'node build.mjs' } }));
  await writeFile(join(checkout, 'package-lock.json'), JSON.stringify({ name: 'fixture', version: '1.0.0', lockfileVersion: 3, packages: { '': { name: 'fixture', version: '1.0.0' } } }));
  await writeFile(join(checkout, 'build.mjs'), `import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
    mkdirSync('dist', { recursive: true });
    writeFileSync('dist/index.html', readFileSync('server/index.ts', 'utf8').match(/build: (\\d+)/)?.[1] ?? 'unknown');`);
  const file = join(checkout, 'server/index.ts');
  await writeFile(file, source.replace('BUILD', '1'));
  git(checkout, 'add', '.');
  git(checkout, 'commit', '-m', 'Local copy');
  const local = git(checkout, 'rev-parse', 'HEAD');
  git(checkout, 'push', 'origin', 'main');
  await writeFile(file, candidate);
  const buildGate = join(root, 'allow-build');
  if (options.missingAssets) {
    await writeFile(join(checkout, 'build.mjs'), 'console.log("no assets");');
  }
  if (options.changedDependencies) {
    const manifest = JSON.parse(await readFile(join(checkout, 'package.json'), 'utf8'));
    manifest.version = '2.0.0';
    await writeFile(join(checkout, 'package.json'), JSON.stringify(manifest));
    const lock = JSON.parse(await readFile(join(checkout, 'package-lock.json'), 'utf8'));
    lock.version = lock.packages[''].version = '2.0.0';
    await writeFile(join(checkout, 'package-lock.json'), JSON.stringify(lock));
  }
  if (options.failFirstBuild) {
    const manifest = JSON.parse(await readFile(join(checkout, 'package.json'), 'utf8'));
    manifest.scripts.build = 'node check-build.mjs';
    await writeFile(join(checkout, 'package.json'), JSON.stringify(manifest));
    await writeFile(join(checkout, 'check-build.mjs'), `import { accessSync } from 'node:fs'; accessSync(${JSON.stringify(buildGate)}); await import('./build.mjs');`);
    git(checkout, 'add', 'check-build.mjs');
  }
  const updatedWorker = worker.replace('({ phase, revision,', '({ launcherBuild: 2, phase, revision,');
  assert.notEqual(updatedWorker, worker);
  await writeFile(join(checkout, workerFile), options.invalidLauncher ? 'export const updateHandoffVersion = 99;' : updatedWorker);
  git(checkout, 'commit', '-am', 'New build');
  const latest = git(checkout, 'rev-parse', 'HEAD');
  const publish = (head = latest) => git(checkout, 'push', 'origin', head + ':refs/heads/main');
  if (!options.defer) publish();
  let following: string | undefined;
  if (options.defer) {
    await writeFile(file, source.replace('BUILD', '3'));
    await writeFile(join(checkout, workerFile), updatedWorker.replace('launcherBuild: 2', 'launcherBuild: 3'));
    git(checkout, 'commit', '-am', 'Following build');
    following = git(checkout, 'rev-parse', 'HEAD');
  }
  git(checkout, 'reset', '--hard', local);
  const logs: string[] = [], runDirs: string[] = [];
  const start = (dev = false) => startUpdateSupervisor(checkout, { port: 0, interval: 0, dev, autoUpdate: !dev, log: (line: string) => logs.push(line) });
  return {
    checkout, local, latest, following, logs, runDirs, publish, start, allowBuild: () => writeFile(buildGate, ''), git: (...args: string[]) => git(checkout, ...args),
    async launch() {
      const instance = await start();
      try {
        const response = await fetch(instance.url + '/api/bootstrap');
        assert.equal(response.status, 200);
        const result = await response.json();
        assert.equal(result.dev, false);
        assert.equal(result.updates, true);
        runDirs.push(result.runDir);
        return result.build;
      } finally { await instance.close(); }
    },
  };
}

test('startup checks origin and serves the updated build from the first request', { skip: !process.env.npm_execpath, timeout: 30_000 }, async t => {
  const fixture = await setup(t);
  assert.equal(await fixture.launch(), 2, fixture.logs.join('\n'));
  assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.latest);
  const stage = relative(fixture.checkout, fixture.runDirs[0]);
  assert(stage.startsWith('..') || isAbsolute(stage), 'Production assets must be served from the isolated staging checkout');
  assert(fixture.logs.some(line => line.startsWith('Checking for Canvas updates')));
});

test('staged updates boot when the temporary directory is reached by symlink', {
  skip: !process.env.npm_execpath || process.platform === 'win32', timeout: 30_000,
}, async t => {
  const staging = await mkdtemp(join(tmpdir(), 'canvas-test-temp-alias-'));
  const actual = join(staging, 'real-dir'), alias = join(staging, 'tmp-alias');
  await mkdir(actual);
  await symlink(actual, alias, 'dir');
  t.after(() => rm(staging, { recursive: true, force: true }));
  const old = process.env.TMPDIR;
  try {
    process.env.TMPDIR = alias;
    const fixture = await setup(t);
    assert.equal(await fixture.launch(), 2, fixture.logs.join('\n'));
    assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.latest);
    assert(!fixture.logs.some(line => line.includes('restored the previous version')));
  } finally {
    if (old === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = old;
  }
});

test('startup respects disabled auto-update and leaves local edits alone', { timeout: 30_000 }, async t => {
  const fixture = await setup(t);
  await mkdir(join(fixture.checkout, '.cache'));
  await writeFile(join(fixture.checkout, '.cache', 'fixture-ui.json'), '{"autoUpdateEnabled":false}');
  assert.equal(await fixture.launch(), 1);
  assert.equal(fixture.logs.length, 0);
  await rm(join(fixture.checkout, '.cache', 'fixture-ui.json'));
  await writeFile(join(fixture.checkout, 'local.txt'), 'do not replace');
  assert.equal(await fixture.launch(), 1);
  assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.local);
  assert.match(fixture.git('status', '--porcelain'), /\?\? local.txt/);
  assert(!fixture.logs.some(line => line.startsWith('Checking for Canvas updates')));
});

test('an unreachable Git origin does not prevent Canvas startup', { timeout: 15_000 }, async t => {
  const fixture = await setup(t);
  fixture.git('remote', 'set-url', 'origin', '.cache/missing-origin');
  assert.equal(await fixture.launch(), 1);
  assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.local);
  assert(fixture.logs.some(line => line.startsWith('Canvas update skipped:')));
});

test('an interrupted upstream event stream closes at the public port without killing the launcher', { timeout: 15_000 }, async t => {
  const fixture = await setup(t, undefined, { defer: true });
  fixture.git('remote', 'set-url', 'origin', '.cache/missing-origin');
  const instance = await fixture.start();
  try {
    const stream = await fetch(instance.url + '/api/events', { signal: AbortSignal.timeout(3_000) });
    assert.equal(stream.status, 200);
    const reader = stream.body!.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /event: fixture/);
    await assert.rejects(reader.read(), /terminated/);
    const app = await fetch(instance.url + '/api/bootstrap');
    assert.equal((await app.json()).build, 1);
    assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.local);
  } finally { await instance.close(); }
});

test('a candidate that cannot launch falls back without moving main', { skip: !process.env.npm_execpath, timeout: 30_000 }, async t => {
  const fixture = await setup(t, 'process.exit(42);');
  assert.equal(await fixture.launch(), 1);
  assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.local);
  assert(fixture.logs.includes('Canvas update skipped: new version failed to start: Canvas server stopped (42).'));
  assert(fixture.logs.includes('Canvas restored the previous version.'));
});

test('live updates repeatedly replace the launcher and app without changing the URL or browser cookie', { skip: !process.env.npm_execpath, timeout: 35_000 }, async t => {
  const fixture = await setup(t, undefined, { defer: true });
  const instance = await fixture.start();
  try {
    const origin = instance.url;
    const connected = await fetch(origin + '/api/connect');
    const cookie = connected.headers.get('set-cookie')!.split(';', 1)[0];
    assert(cookie.endsWith(instance.token));
    const id = randomUUID();
    const status = async (locked?: string) => {
      const response = await fetch(origin + '/api/update/status', {
        method: 'POST',
        headers: { Cookie: cookie, Origin: origin, 'X-Canvas-Request': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, blocked: false, locked }),
      });
      assert.equal(response.status, 200);
      return await response.json();
    };
    let before = await status();
    assert.equal(before.phase, 'idle');
    assert.equal(before.updateAvailable, false);
    assert.equal(before.launcherBuild, undefined);
    for (const [build, head] of [[2, fixture.latest], [3, fixture.following]] as const) {
      assert(head);
      fixture.publish(head);
      const checking = instance.check();
      let current = before;
      const until = Date.now() + 10_000;
      while (current.phase !== 'prepare') {
        assert(Date.now() < until, fixture.logs.join('\n'));
        await new Promise(resolve => setTimeout(resolve, 50));
        current = await status();
      }
      assert.equal(current.updateAvailable, true);
      await status(current.generation);
      await checking;
      const after = await status(); // Same URL and cookie, but new launcher code.
      assert.equal(after.phase, 'ready');
      assert.equal(after.updateAvailable, false);
      assert.equal(after.launcherBuild, build);
      assert.notEqual(after.revision, before.revision);
      const response = await fetch(origin + '/api/bootstrap', { headers: { Cookie: cookie } });
      const info = await response.json();
      assert.equal(info.build, build);
      assert.equal(info.dev, false);
      assert.equal(info.updates, true);
      assert.equal(await (await fetch(origin + '/', { headers: { Cookie: cookie } })).text(), String(build));
      assert.equal(fixture.git('rev-parse', 'HEAD'), head);
      before = after;
    }
  } finally { await instance.close(); }
  assert.equal(fixture.git('worktree', 'list').split('\n').length, 1);
  assert.equal(fixture.git('for-each-ref', 'refs/canvas-updater/'), '');
});

test('a candidate with an incompatible launcher leaves the current version running', { skip: !process.env.npm_execpath, timeout: 30_000 }, async t => {
  const fixture = await setup(t, undefined, { invalidLauncher: true });
  assert.equal(await fixture.launch(), 1);
  assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.local);
  assert(fixture.logs.some(line => line.includes('does not support launcher handoff')));
});


test('a failed candidate build retries the same commit without restarting the old app',
  { skip: !process.env.npm_execpath, timeout: 30_000 }, async t => {
    const fixture = await setup(t, undefined, { failFirstBuild: true });
    const instance = await fixture.start();
    try {
      const build = async () => (await (await fetch(instance.url + '/api/bootstrap')).json()).build;
      assert.equal(await build(), 1);
      assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.local);
      assert(fixture.logs.some(line => line.includes('could not build the new version') && line.includes('retry')));
      await fixture.allowBuild();
      await instance.check();
      assert.equal(await build(), 2);
      assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.latest);
    } finally { await instance.close(); }
  });

test('an updating tab must still be reporting to block a pending update',
  { skip: !process.env.npm_execpath, timeout: 30_000 }, async t => {
    const fixture = await setup(t, undefined, { defer: true });
    const instance = await fixture.start();
    try {
      const connected = await fetch(instance.url + '/api/connect');
      const Cookie = connected.headers.get('set-cookie')!.split(';', 1)[0];
      const id = randomUUID();
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      const report = async () => {
        const response = await fetch(instance.url + '/api/update/status', {
          method: 'POST', headers: { Cookie, Origin: instance.url, 'X-Canvas-Request': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ id, blocked: true }),
        });
        assert.equal(response.status, 200);
      };
      await report();
      fixture.publish();
      await instance.check();
      assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.local);
      assert(fixture.logs.some(line => line.includes('an open browser tab is busy')));
      // A fresh heartbeat refreshes the lease; no clean pagehide is assumed.
      t.mock.timers.tick(55_000);
      await report();
      t.mock.timers.tick(10_000);
      await instance.check();
      assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.local);
      t.mock.timers.tick(55_000);
      await instance.check();
      assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.latest);
    } finally { await instance.close(); }
  });

test('development mode starts Vite without checking origin or exposing automatic updates', { timeout: 15_000 }, async t => {
  const fixture = await setup(t);
  const instance = await fixture.start(true);
  try {
    const info = await (await fetch(instance.url + '/api/bootstrap')).json();
    assert.equal(info.build, 1);
    assert.equal(info.dev, true);
    assert.equal(info.updates, false);
    assert.equal(await (await fetch(instance.url + '/')).text(), 'vite');
    await instance.check();
    assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.local);
    assert.deepEqual(fixture.logs, []);
  } finally { await instance.close(); }
});

test('production startup rebuilds the advanced checkout after an automatic update and reuses a matching install and build',
  { skip: !process.env.npm_execpath, timeout: 60_000 }, async t => {
    const fixture = await setup(t, undefined, { changedDependencies: true });
    const asset = join(fixture.checkout, 'dist', 'index.html');
    const installStamp = join(fixture.checkout, 'node_modules', '.canvas-install');
    const buildStamp = join(fixture.checkout, 'dist', '.canvas-build');
    await prepareProduction(fixture.checkout);
    assert.equal(await readFile(asset, 'utf8'), '1');
    const oldInstall = await readFile(installStamp, 'utf8');
    const oldBuild = await readFile(buildStamp, 'utf8');
    const instance = await fixture.start();
    try {
      assert.equal(await (await fetch(instance.url + '/')).text(), '2');
      assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.latest);
      // The original checkout still has the old local assets.
      assert.equal(await readFile(asset, 'utf8'), '1');
    } finally { await instance.close(); }
    await prepareProduction(fixture.checkout);
    assert.equal(await readFile(asset, 'utf8'), '2');
    assert.notEqual(await readFile(installStamp, 'utf8'), oldInstall);
    assert.notEqual(await readFile(buildStamp, 'utf8'), oldBuild);
    const { stat } = await import('node:fs/promises');
    const before = await Promise.all([installStamp, buildStamp, asset].map(async path => (await stat(path)).mtimeMs));
    await prepareProduction(fixture.checkout);
    assert.deepEqual(await Promise.all([installStamp, buildStamp, asset].map(async path => (await stat(path)).mtimeMs)), before);
    await rm(asset);
    await prepareProduction(fixture.checkout);
    assert.equal(await readFile(asset, 'utf8'), '2');
    const restarted = await fixture.start();
    try {
      assert.equal(await (await fetch(restarted.url + '/')).text(), '2');
      assert.equal((await (await fetch(restarted.url + '/api/bootstrap')).json()).dev, false);
    } finally { await restarted.close(); }
    // A source-only commit requires a new build, but not a new npm install.
    const originalInstall = (await stat(installStamp)).mtimeMs;
    await writeFile(join(fixture.checkout, 'server/index.ts'), source.replace('BUILD', '3'));
    fixture.git('commit', '-am', 'Source-only change');
    await prepareProduction(fixture.checkout);
    assert.equal(await readFile(asset, 'utf8'), '3');
    assert.equal((await stat(installStamp)).mtimeMs, originalInstall);
  });

test('a successful candidate build without production assets does not replace the running version',
  { skip: !process.env.npm_execpath, timeout: 30_000 }, async t => {
    const fixture = await setup(t, undefined, { missingAssets: true });
    assert.equal(await fixture.launch(), 1);
    assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.local);
    assert(fixture.logs.some(line => line.includes('did not produce dist/index.html')));
  });
