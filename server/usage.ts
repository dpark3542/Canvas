import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import type { UsageReadout, UsageRow } from '../shared.ts';
import type { CodexNotification, CodexRpc } from './codex.ts';

const authCheckInterval = 2_000;
const noSession = { status: 'Open a session to load usage.' };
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
function formatReset(time: number | undefined, now: number) {
  if (time === undefined) return '—';
  const soon = time >= now && time - now <= 7 * 86_400_000;
  return new Date(time).toLocaleString([], {
    ...(soon ? { weekday: 'short' } : { month: 'short', day: 'numeric' }),
    hour: 'numeric', minute: '2-digit',
  });
}
function resetRow(root: Record<string, unknown> | undefined, now: number): UsageRow | undefined {
  const summary = record(root?.rateLimitResetCredits ?? root?.rate_limit_reset_credits);
  const raw = summary?.availableCount ?? summary?.available_count;
  const count = typeof raw === 'number' ? raw : typeof raw === 'bigint' || (typeof raw === 'string' && /^\d+$/.test(raw)) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(count) || count < 0) return;
  const credits = count > 0 && Array.isArray(summary?.credits) ? summary.credits : [];
  const expiries = credits.map(record).map(credit => timestamp(credit?.expiresAt ?? credit?.expires_at)).filter((value): value is number => value !== undefined);
  return { label: 'Reset', value: String(count), resets: formatReset(expiries.length ? Math.min(...expiries) : undefined, now) };
}

/** Codex may send a quota-only notification between full readings. */
export function quotaReadout(payload: unknown, now = Date.now(), previous?: UsageReadout): UsageReadout | undefined {
  const root = record(payload);
  const limits = record(root?.rateLimits ?? root?.rate_limit) ?? root;
  const primary = readWindow(limits?.primary ?? limits?.primary_window);
  const secondary = readWindow(limits?.secondary ?? limits?.secondary_window);
  if (!primary && !secondary) return;
  const windowRow = (label: '5 hr' | 'Week', window?: Window): UsageRow => ({
    label, value: window ? `${window.used.toFixed(1)}%` : '—', resets: formatReset(window?.resetAt, now),
  });
  const reset = resetRow(root, now) ?? previous?.rows?.find(row => row.label === 'Reset') ?? { label: 'Reset' as const, value: '—', resets: '—' };
  return { rows: [windowRow('5 hr', primary), windowRow('Week', secondary), reset] };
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
  private lastReading?: UsageReadout;
  private readout?: UsageReadout;
  private authPresent: boolean;
  private authGeneration = 0;
  private readonly authPath: string;
  private readonly unsubscribe: () => void;
  private readonly codex: CodexRpc;
  private readonly publish: (readout: UsageReadout | undefined) => void;

  constructor(codex: CodexRpc, publish: (readout: UsageReadout | undefined) => void, cwd = process.cwd()) {
    this.codex = codex;
    this.publish = publish;
    this.authPath = resolve(cwd, process.env.CODEX_HOME || resolve(homedir(), '.codex'), 'auth.json');
    this.authPresent = hasCodexAuthFile(this.authPath);
    if (this.authPresent) this.readout = noSession;
    this.unsubscribe = codex.onNotification(notification => this.notification(notification));
    this.authTimer = setInterval(() => {
      const wasPresent = this.authPresent;
      if (this.syncAuth() && !wasPresent) void this.refresh();
    }, authCheckInterval);
    this.authTimer.unref();
  }

  current(): UsageReadout | undefined {
    return hasCodexAuthFile(this.authPath) ? this.readout ?? noSession : undefined;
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

  private update(readout?: UsageReadout) {
    this.readout = readout;
    this.publish(readout);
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
    const reading = quotaReadout(notification.params, Date.now(), this.lastReading);
    if (reading) { this.lastReading = reading; this.update(reading); }
  }

  async refresh() {
    if (!this.syncAuth() || !this.active || this.request) return;
    const generation = this.authGeneration;
    const stillAuthorized = () => this.syncAuth() && generation === this.authGeneration;
    if (!this.lastReading) this.update({ status: 'Loading usage…' });
    this.request = (async () => {
      try {
        const value = await this.codex.request('account/rateLimits/read', {});
        if (!stillAuthorized()) return;
        const reading = quotaReadout(value, Date.now(), this.lastReading);
        if (!reading) throw new Error('Usage unavailable');
        this.lastReading = reading;
        this.update(reading);
      } catch {
        if (stillAuthorized()) this.update({ ...this.lastReading, status: this.lastReading ? 'Refresh failed · showing last reading' : 'Usage unavailable · retrying automatically.' });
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
