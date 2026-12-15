import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('session rename updates the header and sidebar before Codex chat discovery completes', async ({ page }) => {
  const fixture = await createFixture();
  const first = fixture.codex.seedHistory(fixture.cwd, 1);
  const second = fixture.codex.seedHistory(fixture.cwd, 1);
  let blockDiscovery = false;
  let releaseDiscovery: () => void = () => {};
  const gate = new Promise<void>(resolve => { releaseDiscovery = resolve; });
  const native = fixture.codex.request.bind(fixture.codex);
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    const result = await native<T>(method, params);
    if (blockDiscovery && method === 'thread/list') await gate;
    return result;
  };
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const active = page.locator(`[data-session-path="${first.id}"]`);
    const inactive = page.locator(`[data-session-path="${second.id}"]`);
    await active.click();
    await page.getByRole('button', { name: /^Rename session:/ }).click();
    const title = page.getByRole('textbox', { name: 'Session name' });
    await title.fill('Renamed active chat');
    blockDiscovery = true;
    await title.press('Enter');
    await expect(page.getByRole('button', { name: 'Rename session: Renamed active chat' })).toBeVisible();
    await expect(active).toContainText('Renamed active chat');

    await inactive.click({ button: 'right' });
    await page.getByRole('group', { name: 'Chat actions' }).getByRole('button', { name: 'Rename', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Rename chat' });
    await dialog.getByRole('textbox', { name: 'Name', exact: true }).fill('Renamed inactive chat');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(inactive).toContainText('Renamed inactive chat');

    // Release the stale response. Discovery retries rather than overwriting a newer name.
    blockDiscovery = false;
    releaseDiscovery();
    await page.reload();
    await expect(active).toContainText('Renamed active chat');
    await expect(inactive).toContainText('Renamed inactive chat');
  } finally {
    releaseDiscovery();
    await page.close();
    await app.close();
    await fixture.close();
  }
});
