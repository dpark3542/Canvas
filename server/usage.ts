import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import type { CodexNotification, CodexRpc } from './codex.ts';

const authCheckInterval = 2_000;
const noSession = ['Open a session to load usage.'];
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

function hasCodexAuthFile(path: string): boolean {
  try {
    // Only check file metadata. Codex is responsible for reading credentials.
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Canvas-owned, best-effort subscription-usage display backed by Codex app-server auth. */
export class CodexUsageService {
  private timer?: ReturnType<typeof setInterval>;
  private readonly authTimer: ReturnType<typeof setInterval>;
  private request?: Promise<void>;
  private active = false;
  private stopped = false;
  private lastReading?: string[];
  private lines?: string[];
  private authPresent: boolean;
  private authGeneration = 0;
  private readonly authPath: string;
  private readonly unsubscribe: () => void;
  private readonly codex: CodexRpc;
  private readonly publish: (lines: string[] | undefined) => void;

  constructor(codex: CodexRpc, publish: (lines: string[] | undefined) => void, cwd = process.cwd()) {
    this.codex = codex;
    this.publish = publish;
    this.authPath = resolve(cwd, process.env.CODEX_HOME || resolve(homedir(), '.codex'), 'auth.json');
    this.authPresent = hasCodexAuthFile(this.authPath);
    if (this.authPresent) this.lines = noSession;
    this.unsubscribe = codex.onNotification(notification => this.notification(notification));
    this.authTimer = setInterval(() => {
      const wasPresent = this.authPresent;
      if (this.syncAuth() && !wasPresent) void this.refresh();
    }, authCheckInterval);
    this.authTimer.unref();
  }

  current(): string[] | undefined {
    return hasCodexAuthFile(this.authPath) ? this.lines ?? noSession : undefined;
  }

  setActive(active: boolean) {
    this.active = active;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    if (!active || this.stopped) return;
    this.timer = setInterval(() => { void this.refresh(); }, refreshInterval);
    this.timer.unref();
    void this.refresh();
  }

  private update(lines?: string[]) {
    this.lines = lines;
    this.publish(lines);
  }

  private syncAuth() {
    if (this.stopped) return false;
    const present = hasCodexAuthFile(this.authPath);
    if (present !== this.authPresent) {
      this.authPresent = present;
      this.authGeneration++;
      this.lastReading = undefined;
      this.update(present ? noSession : undefined);
    }
    return present;
  }

  private notification(notification: CodexNotification) {
    if (notification.method !== 'account/rateLimits/updated' || !this.syncAuth()) return;
    const lines = quotaLines({ rateLimits: notification.params.rateLimits });
    if (lines) { this.lastReading = lines; this.update(lines); }
  }

  async refresh() {
    if (!this.syncAuth() || !this.active || this.request) return;
    const generation = this.authGeneration;
    const stillAuthorized = () => this.syncAuth() && generation === this.authGeneration;
    if (!this.lastReading) this.update(['Loading usage…']);
    this.request = (async () => {
      try {
        const value = await this.codex.request('account/rateLimits/read', {});
        if (!stillAuthorized()) return;
        const lines = quotaLines(value);
        if (!lines) throw new Error('Usage unavailable');
        this.lastReading = lines;
        this.update(lines);
      } catch {
        if (stillAuthorized()) this.update(this.lastReading ? [...this.lastReading, 'Refresh failed · showing last reading'] : ['Usage unavailable · retrying automatically.']);
      }
    })();
    try { await this.request; }
    finally {
      this.request = undefined;
      // A login observed during the previous request needs its own fresh reading.
      if (generation !== this.authGeneration && this.authPresent) void this.refresh();
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    clearInterval(this.authTimer);
    this.timer = undefined;
    this.stopped = true;
    this.active = false;
    this.unsubscribe();
  }
}
