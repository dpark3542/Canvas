import { Worker } from 'node:worker_threads';

export const tikzSourceLimit = 16 * 1024;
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
      workerData: source, resourceLimits: { maxOldGenerationSizeMb: 128 }, stdout: true, stderr: true,
    });
    job.stdout.resume();
    job.stderr.resume();
    return await new Promise<string | null>(resolve => {
      abort = () => resolve(null);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      timer = setTimeout(abort, 6500);
      job.once('error', abort);
      job.once('exit', abort);
      job.once('message', result => resolve(typeof result === 'string' ? result : null));
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (abort) signal.removeEventListener('abort', abort);
    try { await worker?.terminate(); }
    finally { active--; }
  }
}
