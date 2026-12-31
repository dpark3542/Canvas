import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test.use({ viewport: { width: 390, height: 844 }, contextOptions: { reducedMotion: 'reduce' } });

let fixture: Awaited<ReturnType<typeof createFixture>>;
let app: Awaited<ReturnType<typeof createCanvasServer>>;
test.beforeEach(async () => {
  fixture = await createFixture();
  app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
});
test.afterEach(async () => { await app?.close(); await fixture?.close(); });

test('selecting a chat dismisses the narrow sidebar without changing desktop preferences', async ({ page }) => {
  const first = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
  await app.agent.rename(first, 'First chat');
  const second = (await app.agent.open({ cwd: fixture.otherCwd })).state!.sessionId;
  await app.agent.rename(second, 'Second chat');

  await page.goto(`${app.url}/#${app.token}`);
  const open = page.getByRole('button', { name: 'Expand sidebar', exact: true });
  await expect(open).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('textbox', { name: 'Prompt' })).toBeEditable();

  for (let i = 0; i < 2; i++) {
    await open.click();
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeFocused();
    await page.getByRole('button', { name: /^First chat/ }).click();
    await expect(page.getByRole('button', { name: 'Rename session: First chat', exact: true })).toHaveText('First chat');
    await expect(open).toBeFocused();
    await expect(page.getByRole('textbox', { name: 'Prompt' })).toBeEditable();
  }
  expect(app.metadata.get().sidebarCollapsed).toBe(false);
  await page.setViewportSize({ width: 1360, height: 900 });
  await expect(page.getByRole('navigation', { name: 'Sessions' })).toBeVisible();
});

test('narrow Details opens fullscreen outputs without jumping to the conversation', async ({ page }) => {
  await app.agent.open({ cwd: fixture.cwd });
  await page.goto(`${app.url}/#${app.token}`);
  await page.getByRole('textbox', { name: 'Prompt' }).fill('Example:\n\n```js\nconsole.log(42);\n```');
  await page.getByRole('button', { name: 'Send prompt' }).click();
  const response = page.getByRole('article', { name: 'Codex message' });
  await expect(response.locator('[data-streamdown=code-block-body]')).toContainText('console.log(42);');

  const open = page.getByRole('button', { name: 'Open conversation details' });
  await open.click();
  const details = page.getByRole('complementary', { name: 'Conversation details' });
  await expect(details).toBeVisible();
  await expect(details.getByRole('button', { name: 'Close conversation details' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await expect(open).toBeFocused();

  await open.click();
  await details.locator('.output-row').click();
  await expect(details).toBeHidden();
  const expanded = page.getByRole('dialog', { name: 'Expanded code block' });
  await expect(expanded).toBeVisible();
  await expanded.getByRole('button', { name: 'Close expanded view' }).click();
  await expect(expanded).toHaveCount(0);
  await expect(open).toBeFocused();
  await expect(response.locator('[data-streamdown=code-block-body]')).toContainText('console.log(42);');
  await expect(page.getByRole('alert')).toHaveCount(0);
});
