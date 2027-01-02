import { Worker } from 'node:worker_threads';

export const tikzSourceLimit = 16 * 1024;
const startupTimeout = 20_000;
const renderTimeout = 6500;

export type TikzResult = { image: string } | { error: string; status: number };
type Prepared = { worker: Worker; ready: Promise<void> };

export function isTikzPicture(source: unknown): source is string {
  return typeof source === 'string' && Buffer.byteLength(source) <= tikzSourceLimit &&
    /^\s*\\begin\{tikzpicture\}[\s\S]*\\end\{tikzpicture\}\s*$/.test(source);
}

// Each worker renders only one untrusted picture. Preparing replacements in
// advance avoids repeated TeX startup without sharing state between pictures.
export class TikzRenderer {
  private idle: Prepared[] = [];
  private workers = new Set<Worker>();
  private active = 0;
  private closed = false;

  private prepare(): Prepared {
    const worker = new Worker(new URL('./tikz-worker.ts', import.meta.url), {
      resourceLimits: { maxOldGenerationSizeMb: 128 }, stdout: true, stderr: true,
    });
    worker.stdout.resume(); worker.stderr.resume();
    worker.unref();
    this.workers.add(worker);
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error('TikZ renderer startup timed out.')), startupTimeout);
      const finish = (error?: Error) => {
        clearTimeout(timer);
        worker.off('message', message); worker.off('error', failure); worker.off('exit', exit);
        if (error) reject(error); else resolve();
      };
      const failure = () => finish(new Error('TikZ renderer could not start.'));
      const exit = () => failure();
      const message = (value: unknown) => value === 'ready' ? finish() : failure();
      worker.once('message', message); worker.once('error', failure); worker.once('exit', exit);
    });
    const prepared = { worker, ready };
    // Avoid unhandled errors if a warm worker fails before it is used.
    worker.on('error', () => {});
    worker.once('exit', () => {
      this.workers.delete(worker);
      this.idle = this.idle.filter(item => item !== prepared);
    });
    void ready.catch(() => { this.idle = this.idle.filter(item => item !== prepared); void worker.terminate(); });
    return prepared;
  }

  async warm() {
    if (this.closed) return;
    try { while (this.idle.length < 2) this.idle.push(this.prepare()); }
    catch { /* Rendering can retry if worker startup is temporarily unavailable. */ }
    await Promise.allSettled(this.idle.map(item => item.ready));
  }

  async render(source: string, signal: AbortSignal): Promise<TikzResult> {
    if (signal.aborted) return { error: 'TikZ request cancelled.', status: 499 };
    if (this.closed) return { error: 'TikZ renderer stopped.', status: 503 };
    if (this.active >= 2) return { error: 'TikZ renderer is busy. Try again.', status: 503 };
    this.active++;
    let item: Prepared | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      item = this.idle.shift() ?? this.prepare();
      // Replace immediately, so subsequent diagrams can use a fresh worker.
      if (!this.closed) {
        try { this.idle.push(this.prepare()); } catch { /* Retry on the next request. */ }
      }
      const { worker, ready } = item;
      worker.ref();
      return await new Promise<TikzResult>(resolve => {
        let finished = false;
        const finish = (result: TikzResult) => {
          if (finished) return;
          finished = true;
          worker.off('error', failed); worker.off('exit', failed); worker.off('message', message);
          resolve(result);
        };
        abort = () => finish({ error: 'TikZ request cancelled.', status: 499 });
        const failed = () => finish({ error: 'TikZ render worker stopped unexpectedly.', status: 500 });
        const message = (result: TikzResult) => finish(result && (('image' in result && !!result.image) || ('error' in result && !!result.error)) ? result : { error: 'TikZ renderer returned no image.', status: 422 });
        signal.addEventListener('abort', abort, { once: true });
        worker.once('error', failed); worker.once('exit', failed);
        if (signal.aborted) return abort();
        void ready.then(() => {
          if (finished) return;
          timer = setTimeout(() => finish({ error: 'TikZ compilation timed out.', status: 504 }), renderTimeout);
          worker.once('message', message);
          worker.postMessage(source);
        }, () => finish({ error: 'TikZ renderer could not start.', status: 500 }));
      });
    } catch {
      return { error: 'TikZ renderer could not start.', status: 500 };
    } finally {
      if (timer) clearTimeout(timer);
      if (abort) signal.removeEventListener('abort', abort);
      try { await item?.worker.terminate(); }
      finally { this.active--; }
    }
  }

  async close() {
    this.closed = true;
    this.idle = [];
    await Promise.allSettled([...this.workers].map(worker => worker.terminate()));
  }
}
