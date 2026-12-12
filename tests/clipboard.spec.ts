import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('copy context reports failure and waits for a successful retry', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
    const contextText = 'Do not edit files.';
    await app.sessions.metadata.update(metadata => ({
      ...metadata, contextEnabled: true,
      sessionContexts: { ...metadata.sessionContexts, [id]: [{ id: 'clipboard-test', kind: 'guardrail', text: contextText, updated: 100 }] },
    }));
    await page.addInitScript(() => {
      let attempts = 0;
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: (text: string) => {
          if (++attempts === 1) return Promise.reject(new DOMException('Clipboard permission denied', 'NotAllowedError'));
          return new Promise<void>(resolve => {
            window.addEventListener('test:resolve-context-copy', () => {
              document.body.dataset.copiedText = text;
              resolve();
            }, { once: true });
          });
        },
      } });
    });

    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const pane = page.getByRole('complementary', { name: 'Conversation details' });
    await page.locator('.right-pane summary').filter({ hasText: /^Context/ }).click();
    await pane.getByRole('button', { name: 'Copy context' }).click();
    await expect(pane.getByRole('alert')).toHaveText('Couldn’t copy context.');
    await expect(pane.getByRole('button', { name: 'Copied', exact: true })).toHaveCount(0);

    await pane.getByRole('button', { name: 'Retry copy' }).click();
    await expect(pane.getByRole('button', { name: 'Copying…' })).toBeDisabled();
    await expect(pane.getByRole('button', { name: 'Copied', exact: true })).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('test:resolve-context-copy')));
    await expect(pane.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
    await expect(pane.getByRole('alert')).toHaveCount(0);
    await expect(page.locator('body')).toHaveAttribute('data-copied-text', contextText);
  } finally {
    await app.close();
    await fixture.close();
  }
});
