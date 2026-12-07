import { test, expect } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory } from './fixture.ts';

test('shows the Usage panel only while the Codex auth file exists', async ({ page }) => {
  const fixture = await createFixture();
  const originalHome = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(fixture.root, 'codex-home');
  await mkdir(process.env.CODEX_HOME);
  const auth = join(process.env.CODEX_HOME, 'auth.json');

  try {
    const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
    try {
      const chat = seedHistory(fixture.codex, fixture.cwd, 1).path;
      await app.agent.open({ path: chat });
      await page.goto(`${app.url}/#${app.token}`);
      const usage = page.getByRole('status', { name: 'Usage', exact: true });
      await expect(page.getByRole('navigation', { name: 'Sessions' })).toBeVisible();
      await expect(usage).toHaveCount(0);

      await writeFile(auth, 'not real credentials');
      await expect(usage).toContainText('5 hr 12.5% used');

      await rm(auth);
      await expect(usage).toHaveCount(0);
    } finally {
      await page.close();
      await app.close();
    }
  } finally {
    if (originalHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalHome;
    await fixture.close();
  }
});
