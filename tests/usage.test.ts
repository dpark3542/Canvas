import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { CodexUsageService, quotaLines, type UsageSession } from '../server/usage.ts';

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
    { status: 'available', expires_at: now + 2 * 86400_000 },
    { status: 'available', expires_at: new Date(now + 86400_000).toISOString() },
  ] } };
}
const response = (value: unknown) => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
async function until(predicate: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise(done => setTimeout(done, 5));
  }
  assert.fail('Usage update did not arrive');
}
function harness(t: TestContext, token = `header.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'local-test-account' } })).toString('base64url')}.signature`) {
  const updates: Array<string[] | undefined> = [];
  const session: UsageSession = {
    model: { provider: 'openai-codex' },
    modelRuntime: { getAuth: async () => ({ auth: { apiKey: token } }) },
  };
  const service = new CodexUsageService(lines => updates.push(lines));
  t.after(() => service.stop());
  return { updates, session, service, token };
}

test('5 hr/week keep their own resets; a third Reset row matches the Pi manual-reset expiry', () => {
  const lines = quotaLines(payload(), resets())!;
  assert.deepEqual(lines, [
    `5 hr 12.5% used · Reset ${new Date(checkedAt + 3600_000).toLocaleString([], { hour: 'numeric', minute: '2-digit' })}`,
    `Week 48.2% used · Reset ${new Date(checkedAt + 3 * 86400_000).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`,
    `Reset ${new Date(checkedAt + 86400_000).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`,
  ]);
  assert(!lines.join('\n').match(/Next|Weekly reset|credits|Updated|must-not-be-published/));
});
test('unavailable data is never rendered as zero; numeric values are bounded', () => {
  assert.equal(quotaLines(null), undefined);
  assert.deepEqual(quotaLines({ rate_limit: {
    primary_window: { used_percent: 500, reset_at: 'invalid' }, secondary_window: { used_percent: -5 },
  } }), ['5 hr 100.0% used · Reset unavailable', 'Week 0.0% used · Reset unavailable', 'Reset unavailable']);
  assert.equal(quotaLines(payload(), { credits: [] })![2], 'Reset none');
});
test('the Canvas service resolves auth through Pi and publishes only display text', async t => {
  const h = harness(t); const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls.push(url);
    const headers = options.headers as Record<string, string>;
    assert.equal(headers.Authorization, `Bearer ${h.token}`);
    assert.equal(headers['ChatGPT-Account-Id'], 'local-test-account');
    return response(url.endsWith('/usage') ? payload(Date.now()) : resets(Date.now()));
  });
  h.service.setSession(h.session);
  await until(() => h.updates.at(-1)?.[0].startsWith('5 hr 12.5% used') ?? false);
  assert.equal(calls.length, 2);
  assert.equal(h.updates.at(-1)?.length, 3);
  assert(!JSON.stringify(h.updates).includes(h.token));
  assert(!JSON.stringify(h.updates).includes('local-test-account'));
});
test('provider changes and failed refreshes never present stale data as current', async t => {
  const h = harness(t); let fail = false;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (fail) throw new Error('secret diagnostic');
    return response(url.endsWith('/usage') ? payload(Date.now()) : resets(Date.now()));
  });
  h.service.setSession(h.session);
  await until(() => h.updates.at(-1)?.[0].startsWith('5 hr 12.5% used') ?? false);
  fail = true; await h.service.refresh();
  assert(h.updates.at(-1)?.some(line => line.includes('Refresh failed')));
  (h.session.model as { provider: string }).provider = 'another-provider';
  await h.service.refresh();
  assert.equal(h.updates.at(-1)?.[0], 'Subscription usage is available for Codex sessions.');
});
