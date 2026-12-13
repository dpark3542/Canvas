import { useEffect } from 'react';

type Visibility = Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
type Lock = Pick<WakeLockSentinel, 'released' | 'release'>;

export function holdShutdownWakeLock(visibility: Visibility, request: () => Promise<Lock>) {
  let held: Lock | undefined;
  let pending = false;
  let disposed = false;
  let visibilityEpoch = 0;

  function release(lock: Lock | undefined) {
    if (lock && !lock.released) void lock.release().catch(() => {});
  }
  function sync() {
    if (disposed || visibility.visibilityState !== 'visible') {
      const old = held;
      held = undefined;
      release(old);
      return;
    }
    if (pending || (held && !held.released)) return;
    const requestedAt = visibilityEpoch;
    pending = true;
    void (async () => {
      try {
        const lock = await request();
        if (disposed || requestedAt !== visibilityEpoch || visibility.visibilityState !== 'visible') release(lock);
        else held = lock;
      } catch { /* Unsupported or declined; retry only on a visibility change. */ }
      finally {
        pending = false;
        if (requestedAt !== visibilityEpoch && !disposed && visibility.visibilityState === 'visible') sync();
      }
    })();
  }
  function visibilityChanged() {
    ++visibilityEpoch;
    sync();
  }
  visibility.addEventListener('visibilitychange', visibilityChanged);
  sync();
  return () => {
    disposed = true;
    visibility.removeEventListener('visibilitychange', visibilityChanged);
    sync();
  };
}

export function useShutdownWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !navigator.wakeLock) return;
    return holdShutdownWakeLock(document, () => navigator.wakeLock.request('screen'));
  }, [active]);
}
