import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
// @ts-expect-error Runtime JavaScript launcher, not bundled into Canvas.
import { startUpdateSupervisor } from '../scripts/update-supervisor.mjs';

const source = `
  import { createServer } from 'node:http';
  import { readFileSync } from 'node:fs';
  const port = Number(process.argv.at(-1));
  const enabled = (() => {
    try { return JSON.parse(readFileSync('.cache/fixture-ui.json', 'utf8')).autoUpdateEnabled !== false; }
    catch { return true; }
  })();
  const server = createServer(async (req, res) => {
    if (req.url === '/api/bootstrap') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ metadata: {}, build: BUILD }));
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

async function setup(t: TestContext, candidate = source.replace('BUILD', '2')) {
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
  await writeFile(join(checkout, '.gitignore'), '.cache/\nnode_modules/\n');
  await writeFile(join(checkout, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0', type: 'module', scripts: { build: 'node --check server/index.ts' } }));
  await writeFile(join(checkout, 'package-lock.json'), JSON.stringify({ name: 'fixture', version: '1.0.0', lockfileVersion: 3, packages: { '': { name: 'fixture', version: '1.0.0' } } }));
  const file = join(checkout, 'server/index.ts');
  await writeFile(file, source.replace('BUILD', '1'));
  git(checkout, 'add', '.');
  git(checkout, 'commit', '-m', 'Local copy');
  const local = git(checkout, 'rev-parse', 'HEAD');
  await writeFile(file, candidate);
  git(checkout, 'commit', '-am', 'New build');
  const latest = git(checkout, 'rev-parse', 'HEAD');
  git(checkout, 'push', 'origin', 'main');
  git(checkout, 'reset', '--hard', local);
  const logs: string[] = [];
  return {
    checkout, local, latest, logs, git: (...args: string[]) => git(checkout, ...args),
    async launch() {
      const instance = await startUpdateSupervisor(checkout, { port: 0, log: (line: string) => logs.push(line) });
      try {
        const response = await fetch(instance.url + '/api/bootstrap');
        assert.equal(response.status, 200);
        return (await response.json()).build;
      } finally { await instance.close(); }
    },
  };
}

test('startup checks origin and serves the updated build from the first request', { skip: !process.env.npm_execpath, timeout: 30_000 }, async t => {
  const fixture = await setup(t);
  assert.equal(await fixture.launch(), 2);
  assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.latest);
  assert(fixture.logs.some(line => line.startsWith('Checking for Canvas updates')));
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

test('a candidate that cannot launch falls back without moving main', { skip: !process.env.npm_execpath, timeout: 30_000 }, async t => {
  const fixture = await setup(t, 'process.exit(42);');
  assert.equal(await fixture.launch(), 1);
  assert.equal(fixture.git('rev-parse', 'HEAD'), fixture.local);
  assert(fixture.logs.includes('Canvas restored the previous version.'));
});
