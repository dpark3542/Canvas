import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('Canvas exposes a cold discovery failure and reloads chats without a browser refresh', async ({ page }) => {
  const fixture = await createFixture();
  const first = fixture.codex.seedHistory(fixture.cwd, 2);
  const second = fixture.codex.seedHistory(fixture.cwd, 2);
  let fail = true;
  const native = fixture.codex.request.bind(fixture.codex);
  fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
    if (method === 'thread/list' && fail) throw new Error('private fixture error');
    return native<T>(method, params);
  };
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const status = page.getByRole('status').filter({ hasText: 'Chat list unavailable' });
    await expect(status).toBeVisible();
    await expect(page.locator('[data-session-path]')).toHaveCount(0);
    await expect(page.getByText('private fixture error')).toHaveCount(0);
    fail = false;
    await expect(page.locator(`[data-session-path="${first.id}"]`)).toBeVisible();
    await expect(page.locator(`[data-session-path="${second.id}"]`)).toBeVisible();
    await expect(status).toHaveCount(0);

    fail = true;
    await page.evaluate(() => fetch('/api/sessions'));
    await expect(status).toBeVisible();
    await expect(page.locator('[data-session-path]')).toHaveCount(2);
    fail = false;
    await expect(status).toHaveCount(0);
    expect(fixture.requests.some(request => request.method === 'thread/delete' || request.method === 'thread/archive')).toBe(false);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
