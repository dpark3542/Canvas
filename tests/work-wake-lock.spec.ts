import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('screen wake lock follows work across chat switches and tab visibility', async ({ page }) => {
  const fixture = await createFixture();
  const first = fixture.codex.seedHistory(fixture.cwd, 1);
  const second = fixture.codex.seedHistory(fixture.otherCwd, 2);
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.addInitScript(() => {
      let visibilityState = 'visible';
      const calls: string[] = [];
      Object.assign(window, {
        workWakeCalls: calls,
        workWakeVisibility(state: string) {
          visibilityState = state;
          document.dispatchEvent(new Event('visibilitychange'));
        },
      });
      Object.defineProperty(document, 'visibilityState', { get: () => visibilityState });
      Object.defineProperty(navigator, 'wakeLock', { value: {
        async request(type: string) {
          calls.push(type);
          return { released: false, async release() { this.released = true; calls.push('release'); } };
        },
      } });
    });
    const calls = () => page.evaluate(() => Reflect.get(window, 'workWakeCalls') as string[]);
    const visibility = (state: string) => page.evaluate(value => Reflect.get(window, 'workWakeVisibility')(value), state);
    await page.goto(`${app.url}/#${app.token}`);
    await page.locator(`[data-session-path="${first.id}"]`).click();
    await expect(page.getByText('History reply 0', { exact: true })).toBeVisible();
    expect(await calls()).toEqual([]);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('no-tool-held');
    await prompt.press('Enter');
    await expect.poll(calls).toEqual(['screen']);
    await page.locator(`[data-session-path="${second.id}"]`).click();
    await expect(page.getByText('History reply 1', { exact: true })).toBeVisible();
    expect(await calls()).toEqual(['screen']);
    await visibility('hidden');
    await expect.poll(calls).toEqual(['screen', 'release']);
    await visibility('visible');
    await expect.poll(calls).toEqual(['screen', 'release', 'screen']);
    fixture.releaseTools();
    await expect.poll(calls).toEqual(['screen', 'release', 'screen', 'release']);
    await visibility('hidden');
    await visibility('visible');
    expect(await calls()).toEqual(['screen', 'release', 'screen', 'release']);
  } finally {
    await app.close();
    await fixture.close();
  }
});
