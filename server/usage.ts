import type { CodexNotification, CodexRpc } from './codex.ts';

const refreshInterval = 5 * 60_000;
type Window = { used: number; resetAt?: number };

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function timestamp(value: unknown): number | undefined {
  const time = typeof value === 'number' ? (value > 1e12 ? value : value * 1000) : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) && Number.isFinite(new Date(time).getTime()) ? time : undefined;
}
function readWindow(value: unknown): Window | undefined {
  const data = record(value);
  const used = data?.usedPercent ?? data?.used_percent;
  const reset = data?.resetsAt ?? data?.reset_at;
  return typeof used === 'number' && Number.isFinite(used) ? { used: Math.max(0, Math.min(100, used)), resetAt: timestamp(reset) } : undefined;
}
function quotaLine(label: string, window: Window | undefined, includeDay = false): string {
  const reset = window?.resetAt === undefined ? 'unavailable' : new Date(window.resetAt).toLocaleString([], {
    weekday: includeDay ? 'short' : undefined, hour: 'numeric', minute: '2-digit',
  });
  return `${label} ${window ? `${window.used.toFixed(1)}% used` : 'unavailable'} · Reset ${reset}`;
}
function manualResetLine(payload: unknown): string {
  const root = record(payload);
  const summary = record(root?.rateLimitResetCredits ?? root?.rate_limit_reset_credits);
  const count = summary?.availableCount ?? summary?.available_count;
  if (typeof count === 'number' ? count < 1 : typeof count === 'string' ? count === '0' : typeof count === 'bigint' ? count < 1n : true) return 'Reset none';
  const credits = summary?.credits;
  if (!Array.isArray(credits) || !credits.length) return 'Reset available';
  const expiries = credits.map(record).map(credit => timestamp(credit?.expiresAt ?? credit?.expires_at)).filter((value): value is number => value !== undefined);
  const expiry = expiries.length ? new Date(Math.min(...expiries)).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'expiry unknown';
  return `Reset ${expiry}`;
}

/** Accepts the Codex app-server camelCase response, with the old shape retained for tests/backward compatibility. */
export function quotaLines(payload: unknown): string[] | undefined {
  const root = record(payload);
  const limits = record(root?.rateLimits ?? root?.rate_limit) ?? root;
  const primary = readWindow(limits?.primary ?? limits?.primary_window);
  const secondary = readWindow(limits?.secondary ?? limits?.secondary_window);
  if (!primary && !secondary) return;
  return [quotaLine('5 hr', primary), quotaLine('Week', secondary, true), manualResetLine(payload)];
}

/** Canvas-owned, best-effort subscription-usage display backed by Codex app-server auth. */
export class CodexUsageService {
  private timer?: ReturnType<typeof setInterval>;
  private request?: Promise<void>;
  private active = false;
  private lastReading?: string[];
  private readonly unsubscribe: () => void;
  private readonly codex: CodexRpc;
  private readonly publish: (lines: string[] | undefined) => void;

  constructor(codex: CodexRpc, publish: (lines: string[] | undefined) => void) {
    this.codex = codex;
    this.publish = publish;
    this.unsubscribe = codex.onNotification(notification => this.notification(notification));
  }

  setActive(active: boolean) {
    this.active = active;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (!active) return;
    this.timer = setInterval(() => { void this.refresh(); }, refreshInterval);
    this.timer.unref();
    void this.refresh();
  }

  private notification(notification: CodexNotification) {
    if (notification.method !== 'account/rateLimits/updated') return;
    const lines = quotaLines({ rateLimits: notification.params.rateLimits });
    if (lines) { this.lastReading = lines; this.publish(lines); }
  }

  async refresh() {
    if (!this.active || this.request) return;
    if (!this.lastReading) this.publish(['Loading usage…']);
    this.request = (async () => {
      try {
        const value = await this.codex.request('account/rateLimits/read', {});
        const lines = quotaLines(value);
        if (!lines) throw new Error('Usage unavailable');
        this.lastReading = lines;
        this.publish(lines);
      } catch {
        this.publish(this.lastReading ? [...this.lastReading, 'Refresh failed · showing last reading'] : ['Usage unavailable · retrying automatically.']);
      }
    })();
    try { await this.request; }
    finally { this.request = undefined; }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.active = false;
    this.unsubscribe();
  }
}
