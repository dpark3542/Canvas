import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

function key(...parts) {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(part).update('\0');
  return hash.digest('hex');
}

async function dependencyKey(root) {
  const npmrc = await readFile(join(root, '.npmrc')).catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  return key(process.version, process.platform, process.arch, npmrc,
    await readFile(join(root, 'package.json')), await readFile(join(root, 'package-lock.json')));
}

function cleanRevision(root) {
  const git = (...args) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 5000, windowsHide: true,
  }).trim();
  try {
    if (git('rev-parse', '--show-prefix') || git('status', '--porcelain', '--untracked-files=normal')) return;
    return git('rev-parse', 'HEAD');
  } catch { /* Non-Git installations and dirty checkouts rebuild on start. */ }
}

async function matches(file, expected) {
  try { return (await readFile(file, 'utf8')) === expected; }
  catch { return false; }
}

// The updater runs its candidate in a separate worktree and advances main.
// Its temporary node_modules and dist are not copied to the main checkout.
// Validate the local install/build before starting a new production process.
export async function prepareProduction(root) {
  const npm = (...args) => {
    if (!process.env.npm_execpath) throw new Error('Start Canvas with npm start to prepare its production build.');
    execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
      cwd: root, stdio: 'inherit', windowsHide: true,
    });
  };
  const installStamp = join(root, 'node_modules', '.canvas-install');
  const buildStamp = join(root, 'dist', '.canvas-build');
  const index = join(root, 'dist', 'index.html');
  const dependencies = await dependencyKey(root);
  const revision = cleanRevision(root);
  const build = revision && key(revision, dependencies);
  if (!(await matches(installStamp, dependencies))) {
    // Invalidate both stamps before any operation that could partially fail.
    await rm(buildStamp, { force: true });
    await rm(installStamp, { force: true });
    npm('ci', '--include=dev', '--prefer-offline', '--no-audit', '--no-fund');
    await mkdir(join(root, 'node_modules'), { recursive: true });
    await writeFile(installStamp, dependencies);
  }
  if (!build || !existsSync(index) || !(await matches(buildStamp, build))) {
    await rm(buildStamp, { force: true });
    npm('run', 'build');
    if (!existsSync(index)) throw new Error('Canvas build did not produce dist/index.html.');
    if (dependencies !== await dependencyKey(root) || (revision && revision !== cleanRevision(root))) {
      throw new Error('Canvas checkout changed during production preparation. Run npm start again.');
    }
    if (build) await writeFile(buildStamp, build);
  }
}
