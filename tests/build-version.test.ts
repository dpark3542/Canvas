import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { canvasBuildVersion } from '../scripts/build-version.ts';

test('version counts first-parent history and follows a detached updater snapshot', t => {
  const root = mkdtempSync(join(tmpdir(), 'canvas-build-version-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'project with spaces');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-b', 'main');
  git('config', 'user.name', 'Version fixture');
  git('config', 'user.email', 'version@example.invalid');
  const commit = (message: string) => git('commit', '--allow-empty', '-m', message);
  commit('baseline');
  const baseline = git('rev-parse', 'HEAD');
  const version = '0.1.0';
  assert.equal(canvasBuildVersion(repo, version, baseline), 'v0.1.0');

  commit('first main commit');
  const prior = git('rev-parse', 'HEAD');
  assert.equal(canvasBuildVersion(repo, version, baseline), 'v0.1.1');
  git('switch', '-c', 'feature');
  commit('feature commit one');
  commit('feature commit two');
  git('switch', 'main');
  git('merge', '--no-ff', '-m', 'merge feature', 'feature');
  assert.equal(git('rev-list', '--count', 'HEAD'), '5');
  assert.equal(canvasBuildVersion(repo, version, baseline), 'v0.1.2');

  const detached = join(root, 'candidate');
  git('worktree', 'add', '--detach', detached, prior);
  assert.equal(canvasBuildVersion(detached, version, baseline), 'v0.1.1');

  const shallow = join(root, 'shallow');
  git('clone', '--depth=1', pathToFileURL(repo).href, shallow);
  assert.equal(canvasBuildVersion(shallow, version, baseline), null);
  const nested = join(repo, 'copied-app');
  mkdirSync(nested);
  assert.equal(canvasBuildVersion(nested, version, baseline), null);
  assert.equal(canvasBuildVersion(repo, version, 'not-the-baseline'), null);
  assert.equal(canvasBuildVersion(root, version, baseline), null);
});
