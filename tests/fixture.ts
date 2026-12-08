import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { FakeCodex } from './fake-codex.ts';

/** Isolated filesystem plus an in-process Codex app-server double. */
export async function createFixture() {
  await mkdir(resolve('.cache'), { recursive: true });
  const root = await mkdtemp(resolve('.cache/test-'));
  const cwd = join(root, 'workspace');
  const otherCwd = join(root, 'other-workspace');
  await mkdir(cwd, { recursive: true });
  await mkdir(otherCwd, { recursive: true });
  await writeFile(join(cwd, 'hello.txt'), 'native-tool-result\n');
  await writeFile(join(otherCwd, 'hello.txt'), 'other-workspace-result\n');
  const codex = new FakeCodex();
  return {
    root, cwd, otherCwd, codex, requests: codex.requests,
    releaseThoughts() { codex.release(); },
    releaseTools() { codex.release(); },
    extendThought(_text: string) { /* The fake's fixed delta is enough for UI tests. */ },
    async close() { await rm(root, { recursive: true, force: true }); },
  };
}

export function seedHistory(codex: FakeCodex, cwd: string, turns = 80) {
  return codex.seedHistory(cwd, turns);
}

export const testPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aRZkAAAAASUVORK5CYII=', 'base64');
