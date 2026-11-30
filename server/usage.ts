const provider = 'openai-codex';
const usageUrl = 'https://chatgpt.com/backend-api/wham/usage';
const resetsUrl = 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits';
const refreshInterval = 5 * 60_000;

type Window = { used: number; resetAt?: number };
type Auth = { auth?: { apiKey?: string } } | undefined;
export type UsageSession = { model?: { provider: string }; modelRuntime: { getAuth(provider: string): Promise<Auth> } };

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function timestamp(value: unknown): number | undefined {
  const time = typeof value === 'number' ? (value > 1e12 ? value : value * 1000) : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) && Number.isFinite(new Date(time).getTime()) ? time : undefined;
}
function readWindow(value: unknown): Window | undefined {
  const data = record(value), used = data?.used_percent;
  return typeof used === 'number' && Number.isFinite(used) ? { used: Math.max(0, Math.min(100, used)), resetAt: timestamp(data?.reset_at) } : undefined;
}
function quotaLine(label: string, window: Window | undefined, includeDay = false): string {
  const reset = window?.resetAt === undefined ? 'unavailable' : new Date(window.resetAt).toLocaleString([], {
    weekday: includeDay ? 'short' : undefined, hour: 'numeric', minute: '2-digit',
  });
  return `${label} ${window ? `${window.used.toFixed(1)}% used` : 'unavailable'} · Reset ${reset}`;
}
function manualResetLine(payload: unknown): string {
  const root = record(payload);
  const credits = (record(root?.rate_limit_reset_credits) ?? root)?.credits;
  if (!Array.isArray(credits)) return 'Reset unavailable';
  const available = credits.map(record).filter(credit => credit?.status === 'available');
  if (!available.length) return 'Reset none';
  const expiries = available.map(credit => timestamp(credit?.expires_at)).filter((time): time is number => time !== undefined);
  const expiry = expiries.length ? new Date(Math.min(...expiries)).toLocaleString([], {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }) : 'expiry unknown';
  return `Reset ${expiry}`;
}
export function quotaLines(payload: unknown, resetsPayload?: unknown): string[] | undefined {
  const limits = record(record(payload)?.rate_limit);
  const primary = readWindow(limits?.primary_window), secondary = readWindow(limits?.secondary_window);
  if (!primary && !secondary) return;
  return [quotaLine('5 hr', primary), quotaLine('Week', secondary, true), manualResetLine(resetsPayload)];
}
function accountId(token: string): string | undefined {
  try {
    const payload = record(JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')));
    const id = record(payload?.['https://api.openai.com/auth'])?.chatgpt_account_id;
    return typeof id === 'string' && id ? id : undefined;
  } catch { return; }
}

/** Canvas-owned, best-effort Codex subscription display. Authentication stays in Pi's runtime. */
export class CodexUsageService {
  private session?: UsageSession;
  private timer?: ReturnType<typeof setInterval>;
  private request?: AbortController;
  private lastReading?: string[];

  private readonly publish: (lines: string[] | undefined) => void;
  constructor(publish: (lines: string[] | undefined) => void) { this.publish = publish; }

  setSession(session: UsageSession | undefined) {
    if (this.session === session) { void this.refresh(); return; }
    this.request?.abort(); this.request = undefined; this.lastReading = undefined; this.session = session;
    if (this.timer) clearInterval(this.timer);
    if (session) {
      this.timer = setInterval(() => { void this.refresh(); }, refreshInterval);
      this.timer.unref();
    }
    void this.refresh();
  }

  async refresh() {
    const session = this.session;
    if (!session) return;
    if (session.model?.provider !== provider) {
      this.request?.abort(); this.request = undefined; this.lastReading = undefined;
      this.publish(['Subscription usage is available for Codex sessions.']);
      return;
    }
    if (this.request) return;
    const controller = new AbortController();
    this.request = controller;
    if (!this.lastReading) this.publish(['Loading usage…']);
    try {
      const auth = await session.modelRuntime.getAuth(provider);
      if (controller.signal.aborted || this.session !== session) return;
      const token = auth?.auth?.apiKey, id = token ? accountId(token) : undefined;
      if (!token || !id) {
        this.lastReading = undefined;
        this.publish(['Codex usage unavailable. Sign in through the Pi CLI.']);
        return;
      }
      const headers = {
        Authorization: `Bearer ${token}`, 'ChatGPT-Account-Id': id, Accept: 'application/json',
        'OpenAI-Beta': 'codex-1', originator: 'pi-canvas-usage',
      };
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      const [usage, resets] = await Promise.all([
        fetch(usageUrl, { headers, signal, cache: 'no-store' }).then(response => {
          if (!response.ok) throw new Error('Usage unavailable');
          return response.json() as Promise<unknown>;
        }),
        fetch(resetsUrl, { headers, signal, cache: 'no-store' }).then(response => response.ok ? response.json() as Promise<unknown> : undefined).catch(() => undefined),
      ]);
      if (controller.signal.aborted || this.session !== session) return;
      const lines = quotaLines(usage, resets);
      if (!lines) throw new Error('Usage unavailable');
      this.lastReading = lines;
      this.publish(lines);
    } catch {
      if (!controller.signal.aborted && this.session === session) this.publish(this.lastReading
        ? [...this.lastReading, 'Refresh failed · showing last reading']
        : ['Usage unavailable · retrying automatically.']);
    } finally {
      controller.abort();
      if (this.request === controller) this.request = undefined;
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined; this.session = undefined;
    this.request?.abort(); this.request = undefined;
  }
}
