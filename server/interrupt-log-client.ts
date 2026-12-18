import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import type { LogSummary } from './interrupt-logs.ts';

// Codex state/src/log_db.rs batches entries on a 10-second timer.
export const NATIVE_LOG_FLUSH_WAIT_MS = 12_000;

export async function nativeInterruptLogSummary(appCwd: string, threadId: string, turnId: string, startedAt: number | undefined, detectedAt: number, waitForFlush = () => delay(NATIVE_LOG_FLUSH_WAIT_MS, undefined, { ref: false })): Promise<string> {
  const home = resolve(appCwd, process.env.CODEX_HOME || resolve(homedir(), '.codex'));
  // Diagnostics must never start, restart, or otherwise contact the native
  // app-server. The standard CODEX_HOME (including its log subdir) is read
  // directly; a custom log database path may be unavailable.
  const dirs = [home, resolve(home, 'log')];
  // Keep the query interval anchored to the interrupted turn, but allow the
  // delayed write to commit before reading. This does not delay chat or exit.
  await waitForFlush();
  const summary = await new Promise<LogSummary>(resolveResult => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./interrupt-logs.ts', import.meta.url), {
        workerData: { dirs, threadId, turnId,
          fromMs: Math.max(detectedAt - 300_000, startedAt ?? detectedAt - 60_000),
          toMs: detectedAt + 1000 },
        execArgv: ['--no-warnings'],
      });
    } catch { resolveResult({ status: 'unavailable', evidence: [] }); return; }
    let done = false;
    const finish = (summary: LogSummary) => {
      if (done) return;
      done = true; clearTimeout(timer);
      void worker.terminate().catch(() => {});
      resolveResult(summary);
    };
    const failure = () => finish({ status: 'unavailable', evidence: [] });
    const timer = setTimeout(failure, 2200);
    timer.unref();
    worker.once('message', (value: LogSummary) => finish(value));
    worker.once('error', failure);
    worker.once('exit', failure);
  });
  if (summary.status !== 'checked') return 'Native logs unavailable (no matching readable log database or query timed out).';
  if (!summary.evidence.length) return 'Native logs: no recognized interruption-related event for this turn or thread in the checked interval.';
  return 'Native logs (evidence, not proven cause): ' + summary.evidence.slice(0, 8)
    .map(row => row.category + ' ×' + row.count + ' (' + row.scope + ')').join('; ') + '.';
}
