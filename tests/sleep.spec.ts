import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('native and shell sleeps have the exact emoji, requested delay and native elapsed duration', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('native-sleep-held');
    await prompt.press('Enter');
    const preview = page.locator('.live-work-preview');
    await expect(preview.locator('[data-tool-icon="sleep"]')).toHaveText('💤');
    await expect(preview).toContainText('Sleeping for');
    await expect(preview).toContainText(/(?:29|30)s/);
    await expect(preview).toContainText('28s');
    await page.reload();
    await expect(preview).toContainText(/(?:26|27|28)s/);
    fixture.codex.finishNativeSleep();
    await expect(preview.locator('[data-tool-icon="sleep"]')).toHaveText('💤');
    await expect(preview).toContainText(/(?:2|3)s/);
    fixture.releaseThoughts();
    await page.getByRole('button', { name: /^Worked/ }).click();
    const rows = page.locator('.codex-tool-row');
    await expect(rows.locator('[data-tool-icon="sleep"]')).toHaveText(['💤', '💤']);
    await expect(rows.first()).toContainText('30s');
    await expect(rows.first().locator('[data-tool-duration]')).toHaveText('1s');
    await expect(rows.last().locator('[data-tool-duration]')).toHaveText('0s');
    const sleep = Object.values(app.agent.snapshot().transcript.tools).find(item => item.toolName === 'sleep');
    expect(sleep?.durationMs).toBeUndefined();
    expect(sleep?.completedAtMs! - sleep?.startedAtMs!).toBe(1200);
  } finally {
    await app.close();
    await fixture.close();
  }
});
