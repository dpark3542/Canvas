import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('updater waits for drafts, locks typing, restores focus on rollback, and reloads on readiness', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  let phase = 'idle', revision = 'before';
  let report: { blocked: boolean; locked?: string } | undefined;
  try {
    const previous = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
    await page.route('**/api/update/status', route => {
      report = route.request().postDataJSON();
      return route.fulfill({ json: { phase, revision, generation: phase === 'idle' ? undefined : 'next' } });
    });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt' });
    const overlay = page.getByRole('dialog', { name: 'Updating Canvas' });
    await prompt.fill('unsent text');
    phase = 'prepare';
    await expect.poll(() => report?.blocked).toBe(true);
    await expect(overlay).toHaveCount(0);
    await prompt.clear();
    await expect(overlay).toBeFocused();
    await expect.poll(() => report?.locked).toBe('next');
    await expect(overlay).toHaveText('Updating Canvas');
    await expect(overlay).toHaveCSS('background-color', 'rgba(62, 62, 66, 0.81)');
    await expect(overlay.locator('.update-badge')).toHaveCSS('font-size', '13px');
    const bounds = await overlay.boundingBox();
    expect(bounds).toEqual({ x: 0, y: 0, ...page.viewportSize() });
    await page.keyboard.type('blocked');
    await page.keyboard.press('Tab');
    await expect(overlay).toBeFocused();
    expect(await page.locator('textarea[aria-label="Prompt"]').inputValue()).toBe('');
    expect(await page.locator('#root > .app').evaluate(element => element.hasAttribute('inert'))).toBe(true);

    phase = 'idle';
    await expect(overlay).toHaveCount(0);
    await expect(prompt).toBeFocused();
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const note = page.getByRole('textbox', { name: 'Private notes' });
    await note.fill('An unsubmitted note');
    await page.getByRole('button', { name: 'Close conversation details' }).click();
    phase = 'prepare';
    await expect.poll(() => report?.blocked).toBe(true);
    await expect(overlay).toHaveCount(0);
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    await expect(note).toHaveValue('An unsubmitted note');
    await note.clear();

    await expect(overlay).toBeVisible();
    await expect.poll(() => report?.locked).toBe('next');
    await app.agent.open({ cwd: fixture.cwd });
    expect(app.agent.view.state?.sessionId).not.toBe(previous);
    const reloaded = page.waitForEvent('load');
    phase = 'ready';
    revision = 'after';
    await reloaded;
    await expect(overlay).toHaveCount(0);
    await expect(prompt).toBeEditable();
    await expect.poll(() => app.agent.view.state?.sessionId).toBe(previous);
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('after an update reload Canvas reopens the previous chat once', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const previous = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
    await page.goto(`${app.url}/#${app.token}`);
    await expect(page.getByRole('textbox', { name: 'Prompt' })).toBeEditable();
    await page.evaluate(id => sessionStorage.setItem('canvas.update.resume', id), previous);
    await app.agent.open({ cwd: fixture.cwd });
    await page.reload();
    await expect.poll(() => app.agent.view.state?.sessionId).toBe(previous);
    expect(await page.evaluate(() => sessionStorage.getItem('canvas.update.resume'))).toBeNull();
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('a shutdown lock identifies the operation and restores focus if cancelled', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  let phase = 'idle';
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.route('**/api/update/status', route => route.fulfill({ json: {
      phase, revision: 'before', ...(phase === 'prepare' ? { generation: 'stop', shutdown: true } : {}),
    } }));
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt' });
    await prompt.focus();
    phase = 'prepare';
    await expect(page.getByRole('dialog', { name: 'Stopping Canvas' })).toBeFocused();
    phase = 'idle';
    await expect(prompt).toBeFocused();
  } finally { await app.close(); await fixture.close(); }
});
