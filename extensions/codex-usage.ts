import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { USAGE_WIDGET } from '../shared.ts';

// RPC counterpart of openai-codex-usage-footer.ts, which only renders in the TUI.
// These are the same best-effort private endpoints, not a public OpenAI API contract.
const provider = 'openai-codex';
const usageUrl = 'https://chatgpt.com/backend-api/wham/usage';
const resetsUrl = 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits';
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
  const data = record(value), used = data?.used_percent;
  return typeof used === 'number' && Number.isFinite(used) ? { used: Math.max(0, Math.min(100, used)), resetAt: timestamp(data?.reset_at) } : undefined;
}
function quotaLine(label: string, window: Window | undefined, includeDay = false): string {
  const reset = window?.resetAt === undefined ? 'unavailable' : new Date(window.resetAt).toLocaleString([], {
    weekday: includeDay ? 'short' : undefined, hour: 'numeric', minute: '2-digit',
  });
  return `${label} ${window ? `${window.used.toFixed(1)}% used` : 'unavailable'} · Reset ${reset}`;
}
// Match the Pi footer's manual reset summary: earliest available expiry, not a count.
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

export default function codexUsage(pi: ExtensionAPI) {
  let context: ExtensionContext | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let request: AbortController | undefined;
  let lastReading: string[] | undefined;

  async function refresh(ctx: ExtensionContext) {
    if (ctx.mode !== 'rpc') return;
    context = ctx;
    if (ctx.model?.provider !== provider) {
      request?.abort(); request = undefined; lastReading = undefined;
      ctx.ui.setWidget(USAGE_WIDGET, ['Subscription usage is available for Codex sessions.']);
      return;
    }
    if (request) return;
    const controller = new AbortController();
    request = controller;
    if (!lastReading) ctx.ui.setWidget(USAGE_WIDGET, ['Loading usage…']);
    try {
      // Pi resolves and refreshes OAuth credentials; Canvas never reads auth.json itself.
      const auth = await ctx.modelRegistry.getProviderAuth(provider);
      if (controller.signal.aborted) return;
      const token = auth?.auth.apiKey, id = token ? accountId(token) : undefined;
      if (!token || !id) {
        lastReading = undefined;
        ctx.ui.setWidget(USAGE_WIDGET, ['Codex usage unavailable. Sign in through the Pi CLI.']);
        return;
      }
      const headers = {
        Authorization: `Bearer ${token}`, 'ChatGPT-Account-Id': id, Accept: 'application/json',
        'OpenAI-Beta': 'codex-1', originator: 'pi-openai-codex-usage-footer',
      };
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      const [usage, resets] = await Promise.all([
        fetch(usageUrl, { headers, signal, cache: 'no-store' }).then(response => {
          if (!response.ok) throw new Error('Usage unavailable');
          return response.json() as Promise<unknown>;
        }),
        fetch(resetsUrl, { headers, signal, cache: 'no-store' }).then(response => response.ok ? response.json() as Promise<unknown> : undefined).catch(() => undefined),
      ]);
      if (controller.signal.aborted) return;
      const lines = quotaLines(usage, resets);
      if (!lines) throw new Error('Usage unavailable');
      lastReading = lines;
      ctx.ui.setWidget(USAGE_WIDGET, lines);
    } catch {
      if (!controller.signal.aborted) ctx.ui.setWidget(USAGE_WIDGET, lastReading
        ? [...lastReading, 'Refresh failed · showing last reading']
        : ['Usage unavailable · retrying automatically.']);
    } finally {
      controller.abort(); // Stop the other request if one failed before it completed.
      if (request === controller) request = undefined;
    }
  }

  pi.on('session_start', (_event, ctx) => {
    if (timer) clearInterval(timer);
    if (ctx.mode !== 'rpc') return;
    void refresh(ctx);
    timer = setInterval(() => { if (context) void refresh(context); }, refreshInterval);
    timer.unref();
  });
  pi.on('agent_settled', (_event, ctx) => { void refresh(ctx); });
  pi.on('model_select', (_event, ctx) => { void refresh(ctx); });
  pi.on('session_shutdown', () => {
    if (timer) clearInterval(timer);
    timer = undefined; context = undefined;
    request?.abort(); request = undefined;
  });
}
