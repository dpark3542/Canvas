import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { holdShutdownWakeLock } from '../src/useShutdownWakeLock.ts';

function documentFixture(initial: DocumentVisibilityState) {
  return Object.assign(new EventTarget(), {
    visibilityState: initial,
    show(this: EventTarget & { visibilityState: DocumentVisibilityState }, state: DocumentVisibilityState) {
      this.visibilityState = state;
      this.dispatchEvent(new Event('visibilitychange'));
    },
  });
}
function lockFixture() {
  return { released: false, async release() { this.released = true; } };
}

test('countdown holds a screen lock only when visible and releases it on cleanup', async () => {
  const visibility = documentFixture('hidden'), locks: ReturnType<typeof lockFixture>[] = [];
  const stop = holdShutdownWakeLock(visibility, async () => {
    const lock = lockFixture();
    locks.push(lock);
    return lock;
  });
  assert.equal(locks.length, 0);
  visibility.show('visible');
  await setImmediate();
  assert.equal(locks.length, 1);
  visibility.show('hidden');
  assert.equal(locks[0].released, true);
  visibility.show('visible');
  await setImmediate();
  assert.equal(locks.length, 2);
  assert.equal(locks[1].released, false);
  stop();
  assert.equal(locks[1].released, true);
  visibility.show('visible');
  assert.equal(locks.length, 2);
});

test('a late lock after cleanup is released and no new request is made', async () => {
  const visibility = documentFixture('visible'), lock = lockFixture();
  let deliver!: (result: typeof lock) => void;
  const stop = holdShutdownWakeLock(visibility, () => new Promise(resolve => { deliver = resolve; }));
  stop();
  deliver(lock);
  await setImmediate();
  assert.equal(lock.released, true);
});

test('denial does not loop and an old visibility request cannot hold a stale lock', async () => {
  const visibility = documentFixture('visible');
  const stale = lockFixture(), resumed = lockFixture();
  let attempt = 0, deliver!: (result: typeof stale) => void;
  const stop = holdShutdownWakeLock(visibility, async () => {
    switch (++attempt) {
      case 1: throw new Error('Wake lock denied');
      case 2: return new Promise(resolve => { deliver = resolve; });
      default: return resumed;
    }
  });
  await setImmediate();
  assert.equal(attempt, 1);
  visibility.show('hidden');
  visibility.show('visible');
  visibility.show('hidden');
  visibility.show('visible');
  assert.equal(attempt, 2);
  deliver(stale);
  await setImmediate();
  assert.equal(stale.released, true);
  assert.equal(attempt, 3);
  assert.equal(resumed.released, false);
  stop();
  assert.equal(resumed.released, true);
});
