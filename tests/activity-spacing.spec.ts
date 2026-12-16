import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';
import type { Message } from '../shared.ts';

test('status-only transcript rows share the Working and Worked height and outer spacing', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const now = Date.now();
    const messages: Message[] = [
      { role: 'assistant', timestamp: now, stopReason: 'toolUse', content: [
        { type: 'thinking', source: 'reasoning', thinking: '**Checking the build.**', startedAtMs: now - 2300, completedAtMs: now - 200 },
      ] },
      { role: 'compactionSummary', timestamp: now + 1, summary: 'Context compacted by Codex.' },
      { role: 'compactionSummary', timestamp: now + 2, summary: 'Another consecutive compaction.' },
      { role: 'branchSummary', timestamp: now + 3, summary: 'Forked from an earlier turn.' },
      { role: 'compactionSummary', timestamp: now + 4, summary: 'A separate compaction.' },
      { role: 'bashExecution', timestamp: now + 5, command: 'npm test', output: 'Passed' },
      { role: 'assistant', timestamp: now + 6, stopReason: 'aborted', content: [] },
      { role: 'assistant', timestamp: now + 7, stopReason: 'error', content: [] },
    ];
    const snapshot = app.agent.snapshot.bind(app.agent);
    app.agent.snapshot = () => {
      const current = snapshot();
      return { ...current, transcript: { ...current.transcript, messages, busy: true } };
    };
    await page.goto(`${app.url}/#${app.token}`);
    const headers = page.locator('.conversation-inner .activity-row');
    await expect(headers).toHaveText([
      /^Worked for /, 'Context compacted', 'Branch summary', 'Context compacted', 'Ran npm test',
      'Interrupted', 'Codex could not complete this response.', /^Working for /,
    ]);
    await expect(page.getByRole('status').filter({ hasText: /^Context compacted$/ })).toHaveCount(2);
    await expect(page.locator('summary').filter({ hasText: 'Context compacted' })).toHaveCount(0);
    await expect(page.locator('summary').filter({ hasText: 'Branch summary' })).toBeVisible();
    await expect.poll(() => headers.evaluateAll(elements => {
      const rects = elements.map(element => element.getBoundingClientRect());
      return {
        heights: rects.map(rect => Math.round(rect.height)),
        styles: new Set(elements.map(element => {
          const css = getComputedStyle(element);
          return [css.fontSize, css.lineHeight, css.color].join('|');
        })).size,
        gaps: rects.slice(1).map((rect, index) => Math.round(rect.top - rects[index].bottom)),
      };
    })).toEqual({ heights: Array(8).fill(28), styles: 1, gaps: Array(7).fill(6) });
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('copy stays under the reply text rather than following trailing activity', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const now = Date.now();
    const messages: Message[] = [
      { role: 'assistant', timestamp: now, stopReason: 'toolUse', content: [
        { type: 'text', text: 'Here is the result.' },
        { type: 'thinking', source: 'reasoning', thinking: 'Checks ran after the reply.' },
      ] },
      { role: 'compactionSummary', timestamp: now + 1, summary: 'Context compacted by Codex.' },
    ];
    const snapshot = app.agent.snapshot.bind(app.agent);
    app.agent.snapshot = () => {
      const current = snapshot();
      return { ...current, transcript: { ...current.transcript, messages, busy: false } };
    };
    await page.goto(`${app.url}/#${app.token}`);
    const reply = page.getByText('Here is the result.', { exact: true });
    const copy = page.getByRole('button', { name: 'Copy message' });
    const worked = page.getByRole('status').filter({ hasText: /^Worked$/ });
    const compacted = page.getByText('Context compacted', { exact: true });
    await expect(worked).toBeVisible();
    await reply.hover();
    await expect(copy.locator('..')).toHaveCSS('opacity', '1');
    const box = (await copy.boundingBox())!;
    const text = (await reply.boundingBox())!;
    const work = (await worked.boundingBox())!;
    const status = (await compacted.boundingBox())!;
    expect(Math.abs(box.y - (text.y + text.height))).toBeLessThanOrEqual(2);
    expect(box.y + box.height).toBeLessThanOrEqual(work.y);
    expect(status.y).toBeGreaterThan(work.y);
    await compacted.hover();
    await expect(copy.locator('..')).toHaveCSS('opacity', '0');
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
