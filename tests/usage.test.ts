import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import codexUsage, { quotaLines } from '../extensions/codex-usage.ts';
import { USAGE_WIDGET } from '../shared.ts';

const checkedAt = Date.UTC(2026, 10, 28, 12);
function payload(now = checkedAt) {
  return { rate_limit: {
    primary_window: { used_percent: 12.5, reset_at: (now + 3600_000) / 1000 },
    secondary_window: { used_percent: 48.2, reset_at: now + 3 * 86400_000 },
  }, private_field: 'must-not-be-published' };
}
function resets(now = checkedAt) {
  return { rate_limit_reset_credits: { credits: [
    { status: 'used', expires_at: now / 1000 },
    { status: 'available', expires_at: (now + 3 * 86400_000) / 1000, title: 'private-title', id: 'private-id' },
    { status: 'available', expires_at: now + 2 * 86400_000 },
    { status: 'available', expires_at: new Date(now + 86400_000).toISOString() },
    { status: 'available', expires_at: 'invalid' },
  ] } };
}
const expiryText = (time: number) => new Date(time).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

test('5 hr/week keep their own resets; a third Reset row matches the Pi manual-reset expiry', () => {
  const lines = quotaLines(payload(), resets())!;
  assert.deepEqual(lines, [
    `5 hr 12.5% used · Reset ${new Date(checkedAt + 3600_000).toLocaleString([], { hour: 'numeric', minute: '2-digit' })}`,
    `Week 48.2% used · Reset ${new Date(checkedAt + 3 * 86400_000).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`,
    `Reset ${expiryText(checkedAt + 86400_000)}`,
  ]);
  assert.equal(quotaLines(payload(), resets().rate_limit_reset_credits)![2], lines[2]);
  assert(!lines.join('\n').match(/Next|Weekly reset|credits|Updated|must-not-be-published|private-title|private-id/));
});
test('manual reset distinguishes none, unavailable and unknown expiry without displaying a count', () => {
  assert.equal(quotaLines(payload(), { credits: [] })![2], 'Reset none');
  assert.equal(quotaLines(payload(), { credits: [{ status: 'used' }, { status: 'expired' }] })![2], 'Reset none');
  assert.equal(quotaLines(payload())![2], 'Reset unavailable');
  assert.equal(quotaLines(payload(), { credits: null })![2], 'Reset unavailable');
  assert.equal(quotaLines(payload(), { credits: [{ status: 'available', expires_at: 'invalid' }] })![2], 'Reset expiry unknown');
});
test('unavailable data is never rendered as zero; numeric values are bounded', () => {
  assert.equal(quotaLines(null), undefined);
  assert.equal(quotaLines({ rate_limit: { primary_window: { used_percent: NaN } } }), undefined);
  assert.deepEqual(quotaLines({ rate_limit: {
    primary_window: { used_percent: 500, reset_at: 'invalid' }, secondary_window: { used_percent: -5 },
  } }), ['5 hr 100.0% used · Reset unavailable', 'Week 0.0% used · Reset unavailable', 'Reset unavailable']);
  assert.deepEqual(quotaLines({ rate_limit: { secondary_window: { used_percent: 25 } } }), [
    '5 hr unavailable · Reset unavailable', 'Week 25.0% used · Reset unavailable', 'Reset unavailable',
  ]);
});

function harness(t: TestContext, token = `header.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'local-test-account' } })).toString('base64url')}.signature`) {
  const handlers = new Map<string, (event: unknown, ctx: ExtensionContext) => unknown>();
  const widgets: string[][] = [];
  const authCalls: string[] = [];
  const context = {
    mode: 'rpc', model: { provider: 'openai-codex' },
    modelRegistry: { getProviderAuth: async (provider: string) => { authCalls.push(provider); return { auth: { apiKey: token } }; } },
    ui: { setWidget: (key: string, lines: string[]) => { assert.equal(key, USAGE_WIDGET); widgets.push(lines); } },
  } as unknown as ExtensionContext;
  codexUsage({ on: (name: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) => { handlers.set(name, handler); } } as unknown as ExtensionAPI);
  const emit = (name: string, ctx = context) => handlers.get(name)!({}, ctx);
  t.after(() => { emit('session_shutdown'); });
  return { widgets, context, emit, authCalls, token };
}
async function until(predicate: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise(done => setTimeout(done, 5));
  }
  assert.fail('Usage update did not arrive');
}
const response = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });

test('RPC usage resolves authentication through Pi and publishes only display text', async t => {
  const h = harness(t);
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls.push(url);
    const headers = options.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bearer ${h.token}`);
    assert.equal(headers['ChatGPT-Account-Id'], 'local-test-account');
    assert(options.signal);
    if (url === 'https://chatgpt.com/backend-api/wham/rate-limit-reset-credits') return response(resets(Date.now()));
    assert.equal(url, 'https://chatgpt.com/backend-api/wham/usage');
    return response(payload(Date.now()));
  });
  h.emit('session_start');
  await until(() => h.widgets.at(-1)?.[0].startsWith('5 hr 12.5% used') ?? false);
  assert.equal(calls.length, 2);
  assert.equal(h.widgets.at(-1)?.length, 3);
  assert(h.widgets.at(-1)?.[2].startsWith('Reset '));
  assert(!h.widgets.at(-1)?.[2].includes('unavailable'));
  assert.deepEqual(h.authCalls, ['openai-codex']);
  assert(!JSON.stringify(h.widgets).includes(h.token));
  assert(!JSON.stringify(h.widgets).includes('local-test-account'));
  h.emit('agent_settled');
  await until(() => calls.length === 4);
});
test('manual-reset lookup failure keeps the quota rows and reports unavailable, not none', async t => {
  const h = harness(t);
  t.mock.method(globalThis, 'fetch', async (url: string) => url.endsWith('/usage')
    ? response(payload(Date.now())) : new Response('unavailable', { status: 503 }));
  h.emit('session_start');
  await until(() => h.widgets.at(-1)?.[0].startsWith('5 hr 12.5% used') ?? false);
  assert.equal(h.widgets.at(-1)?.[2], 'Reset unavailable');
});
test('missing authentication and non-Codex/TUI sessions do not make usage requests', async t => {
  const h = harness(t, 'not-a-jwt');
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => { requests++; throw new Error('Must not fetch'); });
  h.emit('session_start');
  await until(() => h.widgets.at(-1)?.[0].includes('Sign in') ?? false);
  h.emit('model_select', { ...h.context, model: { provider: 'another-provider' } } as ExtensionContext);
  assert(h.widgets.at(-1)?.[0].includes('available for Codex'));
  h.emit('session_start', { ...h.context, mode: 'tui' });
  assert.equal(requests, 0);
});
test('failed refreshes are explicitly stale, rather than silently displaying an old quota as current', async t => {
  const h = harness(t);
  let fail = false;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (fail) throw new Error('secret diagnostic that must not reach the widget');
    return response(url.endsWith('/usage') ? payload(Date.now()) : resets(Date.now()));
  });
  h.emit('session_start');
  await until(() => h.widgets.at(-1)?.[0].startsWith('5 hr 12.5% used') ?? false);
  fail = true; h.emit('agent_settled');
  await until(() => h.widgets.at(-1)?.some(line => line.includes('Refresh failed')) ?? false);
  assert(h.widgets.at(-1)?.[0].startsWith('5 hr 12.5% used'));
  assert(h.widgets.at(-1)?.[2].startsWith('Reset '));
  assert.equal(h.widgets.at(-1)?.length, 4);
  assert(!JSON.stringify(h.widgets).includes('secret diagnostic'));
});
test('model switches and shutdown abort requests; late responses cannot overwrite the new state', async t => {
  const h = harness(t);
  const requests: { signal: AbortSignal; resolve: (response: Response) => void }[] = [];
  t.mock.method(globalThis, 'fetch', (_url: string, options: RequestInit) => new Promise<Response>(resolve => requests.push({ signal: options.signal!, resolve })));
  h.emit('session_start');
  await until(() => requests.length === 2);
  h.emit('model_select', { ...h.context, model: { provider: 'another-provider' } } as ExtensionContext);
  assert(requests.every(request => request.signal.aborted));
  for (const request of requests) request.resolve(response(payload(Date.now())));
  await new Promise(done => setTimeout(done, 0));
  assert(h.widgets.at(-1)?.[0].includes('available for Codex'));
  h.emit('model_select');
  await until(() => requests.length === 4);
  h.emit('session_shutdown');
  const count = h.widgets.length;
  for (const request of requests.slice(2)) { assert(request.signal.aborted); request.resolve(response(payload(Date.now()))); }
  await new Promise(done => setTimeout(done, 0));
  assert.equal(h.widgets.length, count);
});
