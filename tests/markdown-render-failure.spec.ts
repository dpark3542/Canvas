import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('a missing optimized code chunk leaves the chat and composer usable', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, dev: true, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    let denied = 0;
    await page.route(/\/node_modules\/\.vite\/deps\/highlighted-body-[^/]+\.js(?:\?|$)/, route => {
      denied++;
      return route.fulfill({ status: 404, body: 'Optimized chunk missing' });
    });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const send = page.getByRole('button', { name: 'Send prompt', exact: true });
    const replies = page.getByRole('article', { name: 'Codex message' });
    await prompt.fill('Earlier message');
    await send.click();
    await expect(replies.last()).toHaveText(/Fixture reply: Earlier message/);
    const code = ['Code follows:', '\x60\x60\x60javascript', 'const answer = 42;', '\x60\x60\x60'].join('\n');
    await prompt.fill(code);
    await send.click();
    const diagnostic = replies.last().getByText('Couldn’t render this message', { exact: true });
    await expect(diagnostic).toBeVisible();
    expect(denied).toBeGreaterThan(0);
    await diagnostic.click();
    await expect(replies.last().locator('details code')).toContainText(/highlighted-body|dynamically imported module/i);
    await expect(replies.last()).toContainText('const answer = 42;');
    await expect(replies.first()).toContainText('Fixture reply: Earlier message');
    await prompt.fill('Still here');
    await send.click();
    await expect(replies.last()).toHaveText(/Fixture reply: Still here/);
  } finally {
    await page.close(); await app.close(); await fixture.close();
  }
});
