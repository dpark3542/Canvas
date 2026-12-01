import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexUsageService, quotaLines } from '../server/usage.ts';
import { FakeCodex } from './fake-codex.ts';

const checkedAt = Date.UTC(2026, 10, 28, 12);

test('Codex rate-limit responses render separate primary and secondary resets', () => {
  const lines = quotaLines({ rateLimits: {
    primary: { usedPercent: 12.5, resetsAt: (checkedAt + 3_600_000) / 1000 },
    secondary: { usedPercent: 48.2, resetsAt: checkedAt + 3 * 86_400_000 },
  }, rateLimitResetCredits: { availableCount: 0, credits: [] } })!;
  assert.deepEqual(lines, [
    `5 hr 12.5% used · Reset ${new Date(checkedAt + 3_600_000).toLocaleString([], { hour: 'numeric', minute: '2-digit' })}`,
    `Week 48.2% used · Reset ${new Date(checkedAt + 3 * 86_400_000).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`,
    'Reset none',
  ]);
  assert.equal(quotaLines(null), undefined);
});

test('usage service reads through app-server authentication and publishes sanitized lines', async t => {
  const codex = new FakeCodex(); await codex.start();
  const updates: Array<string[] | undefined> = [];
  const service = new CodexUsageService(codex, lines => updates.push(lines));
  t.after(() => service.stop());
  service.setActive(true);
  for (let index = 0; index < 100 && !updates.at(-1)?.[0].startsWith('5 hr'); index++) await new Promise(done => setTimeout(done, 5));
  assert(updates.at(-1)?.[0].startsWith('5 hr 12.5% used'));
  assert(codex.requests.some(request => request.method === 'account/rateLimits/read'));
});
