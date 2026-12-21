import { Worker } from 'node:worker_threads';

export const tikzSourceLimit = 16 * 1024;
const startupTimeout = 20_000;
const renderTimeout = 6500;
let active = 0;

export function isTikzPicture(source: unknown): source is string {
  return typeof source === 'string' && Buffer.byteLength(source) <= tikzSourceLimit &&
    /^\s*\\begin\{tikzpicture\}[\s\S]*\\end\{tikzpicture\}\s*$/.test(source);
}

export async function renderTikz(source: string, signal: AbortSignal): Promise<string | null> {
  if (signal.aborted || active >= 2) return null;
  active++;
  let worker: Worker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    const job = worker = new Worker(new URL('./tikz-worker.ts', import.meta.url), {
      resourceLimits: { maxOldGenerationSizeMb: 128 }, stdout: true, stderr: true,
    });
    job.stdout.resume();
    job.stderr.resume();
    return await new Promise<string | null>(resolve => {
      const stop = abort = () => resolve(null);
      signal.addEventListener('abort', stop, { once: true });
      if (signal.aborted) stop();
      timer = setTimeout(stop, startupTimeout);
      job.once('error', stop);
      job.once('exit', stop);
      job.once('message', ready => {
        if (ready !== 'ready' || signal.aborted) return stop();
        // Loading bundled TeX assets can be slow under I/O or CPU contention.
        // Start the shorter deadline only when the worker can accept input.
        clearTimeout(timer);
        timer = setTimeout(stop, renderTimeout);
        job.once('message', result => resolve(typeof result === 'string' ? result : null));
        job.postMessage(source);
      });
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (abort) signal.removeEventListener('abort', abort);
    try { await worker?.terminate(); }
    finally { active--; }
  }
}
