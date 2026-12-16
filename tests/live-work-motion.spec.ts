import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('live tools keep their icon through completion while arrivals respect reduced motion', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const motions = async () => page.evaluate(() => {
      return (window as Window & { canvasWorkMotions?: string[] }).canvasWorkMotions ?? [];
    });
    await page.addInitScript(() => {
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        if (this.matches('.live-work-preview, .tool-activity')) {
          const browser = window as Window & { canvasWorkMotions?: string[] };
          (browser.canvasWorkMotions ??= []).push('arrival');
        }
        return animate.apply(this, args);
      };
    });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('long-progress-checklist');
    await prompt.press('Enter');
    const live = page.locator('.work-log[data-work-state="working"]');
    const checklist = live.getByRole('list', { name: 'Progress checklist' });
    await expect(checklist).toBeVisible();
    fixture.codex.updateProgress([
      { step: 'Run tests', status: 'inProgress' },
      { step: 'Review output', status: 'pending' },
    ]);
    await expect(checklist.getByText('Run tests')).toBeVisible();
    const session = app.agent.snapshot().state!.sessionId;
    const thread = app.agent.activeNativeThreadId(session)!;
    const countBefore = (await motions()).filter(motion => motion === 'arrival').length;
    fixture.codex.startTerminal(thread, '8101', 'npm test');
    const preview = live.locator('.live-work-preview').filter({ hasText: 'npm test' });
    await expect(preview.locator('.live-tool')).toHaveAttribute('data-tool-state', 'running');
    const icon = preview.locator('.tool-symbol svg path');
    await expect(icon).toHaveCount(1);
    const terminal = await icon.getAttribute('d');
    expect(terminal).toMatch(/^M3 4h18v16/);
    await expect(preview.locator('[data-tool-duration]')).toHaveCount(0);
    await expect.poll(async () => (await motions()).filter(motion => motion === 'arrival').length).toBe(countBefore + 1);
    fixture.codex.finishTerminal('8101');
    await expect(preview.locator('.live-tool')).toHaveAttribute('data-tool-state', 'complete');
    await expect(preview.locator('[data-tool-duration]')).toHaveText(/s$/);
    await expect(icon).toHaveAttribute('d', terminal!);
    expect((await motions()).filter(motion => motion === 'arrival')).toHaveLength(countBefore + 1);

    const seen = (await motions()).length;

    await page.emulateMedia({ reducedMotion: 'reduce' });
    fixture.codex.startTerminal(thread, '8102', 'npm run build ' + 'x'.repeat(1500));
    await expect(live.locator('.live-work-preview')).toContainText('npm run build');
    await expect(live.locator('.live-work-preview .tool-symbol svg')).toHaveCSS('animation-name', 'none');
    fixture.codex.finishTerminal('8102', false, 1);
    await expect(live.locator('.live-work-preview .live-tool')).toHaveAttribute('data-tool-state', 'error');
    await expect(live.locator('.live-work-preview .tool-symbol svg path')).toHaveAttribute('d', terminal!);
    const failedPreview = live.locator('.live-work-preview .live-action');
    const failedDuration = failedPreview.locator('[data-tool-duration]');
    await expect(failedDuration).toHaveText(/s$/);
    const [previewBounds, durationBounds] = await Promise.all([failedPreview.boundingBox(), failedDuration.boundingBox()]);
    expect(durationBounds!.x + durationBounds!.width).toBeLessThanOrEqual(previewBounds!.x + previewBounds!.width + 1);
    expect((await motions()).length).toBe(seen);
  } finally {
    await app.close();
    await fixture.close();
  }
});
