import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory } from './fixture.ts';

test('mouse side buttons traverse visited chats without losing drafts or leaving Canvas', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const chats = new Map(['Alpha', 'Beta', 'Gamma', 'Delta'].map(name => [name, seedHistory(fixture.codex, fixture.cwd, 1).path]));
    for (const [name, path] of chats) await app.agent.rename(path, name);
    await page.goto('data:text/html,Previous%20browser%20page');
    await page.goto(`${app.url}/#${app.token}`);
    const row = (name: string) => page.locator(`[data-session-path="${chats.get(name)}"]`);
    const current = async (name: string) => {
      await expect(row(name)).toHaveAttribute('aria-current', 'page');
      await expect(row(name)).toBeEnabled();
    };
    const open = async (name: string) => { await row(name).click(); await current(name); };
    const cdp = await page.context().newCDPSession(page);
    async function mouse(button: 'back' | 'forward') {
      const x = 700, y = 100;
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', button, buttons: button === 'back' ? 8 : 16, x, y, clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button, buttons: 0, x, y, clickCount: 1 });
    }
    await open('Alpha');
    const prompt = page.getByRole('textbox', { name: 'Prompt' });
    await prompt.fill('A draft stays here');
    await open('Beta');
    await open('Gamma');
    await page.reload(); // Auto-updates also reload the same tab.
    await current('Gamma');
    await page.goBack(); await current('Beta'); // Browser-handled mouse buttons never send mousedown.
    await mouse('back'); await current('Alpha');
    await expect(prompt).toHaveValue('A draft stays here');
    await page.goForward(); await current('Beta');
    await open('Delta');
    await mouse('forward'); await current('Delta'); // Gamma is no longer ahead.
    await row('Beta').click({ button: 'right' });
    await page.getByRole('button', { name: 'Archive chat', exact: true }).click();
    await expect(row('Beta')).toHaveCount(0);
    await current('Delta');
    await page.goBack(); await current('Alpha'); // Skip archived Beta even through native history.
    await mouse('back'); await current('Alpha');
    await mouse('forward'); await current('Delta');
    await open('Gamma');
    await open('Alpha');
    await row('Gamma').click({ button: 'right' });
    await page.getByRole('button', { name: 'Delete chat', exact: true }).click();
    await expect(row('Gamma')).toHaveCount(0);
    await current('Alpha');
    await mouse('back'); await current('Delta'); // Skip deleted Gamma.
    expect(page.url()).toBe(`${app.url}/`);
  } finally {
    await app.close();
    await fixture.close();
  }
});
