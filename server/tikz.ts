import { Worker } from 'node:worker_threads';

export const tikzSourceLimit = 16 * 1024;
const startupTimeout = 20_000;
const renderTimeout = 6500;
let active = 0;

export type TikzResult = { image: string } | { error: string; status: number };

export function isTikzPicture(source: unknown): source is string {
  return typeof source === 'string' && Buffer.byteLength(source) <= tikzSourceLimit &&
    /^\s*\\begin\{tikzpicture\}[\s\S]*\\end\{tikzpicture\}\s*$/.test(source);
}

export async function renderTikz(source: string, signal: AbortSignal): Promise<TikzResult> {
  if (signal.aborted) return { error: 'TikZ request cancelled.', status: 499 };
  if (active >= 2) return { error: 'TikZ renderer is busy. Try again.', status: 503 };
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
    return await new Promise<TikzResult>(resolve => {
      abort = () => resolve({ error: 'TikZ request cancelled.', status: 499 });
      const failed = () => resolve({ error: 'TikZ render worker stopped unexpectedly.', status: 500 });
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      timer = setTimeout(() => resolve({ error: 'TikZ renderer startup timed out.', status: 504 }), startupTimeout);
      job.once('error', failed);
      job.once('exit', failed);
      job.once('message', ready => {
        if (ready !== 'ready') {
          return resolve(ready?.error ? ready : { error: 'TikZ renderer could not start.', status: 500 });
        }
        if (signal.aborted) return abort?.();
        // Loading bundled TeX assets can be slow under I/O or CPU contention.
        // Start the shorter deadline only when the worker can accept input.
        clearTimeout(timer);
        timer = setTimeout(() => resolve({ error: 'TikZ compilation timed out.', status: 504 }), renderTimeout);
        job.once('message', result => resolve(result?.image || result?.error ? result : { error: 'TikZ renderer returned no image.', status: 422 }));
        job.postMessage(source);
      });
    });
  } catch {
    return { error: 'TikZ renderer could not start.', status: 500 };
  } finally {
    if (timer) clearTimeout(timer);
    if (abort) signal.removeEventListener('abort', abort);
    try { await worker?.terminate(); }
    finally { active--; }
  }
}
