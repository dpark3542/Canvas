import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';
import { testPng } from './image.ts';

test('updater preserves saved prompt drafts while locking typing and reloading the same chat', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  let phase = 'idle', revision = 'before';
  let report: { blocked: boolean; shutdownBlocked?: boolean; locked?: string } | undefined;
  try {
    const inactive = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
    const previous = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
    await page.route('**/api/update/status', route => {
      report = route.request().postDataJSON();
      return route.fulfill({ json: { phase, revision, generation: phase === 'idle' ? undefined : 'next' } });
    });
    await page.goto(`${app.url}/#${app.token}`);
    await page.evaluate(id => localStorage.setItem('canvas.draft.' + id, JSON.stringify({ text: 'Draft in another chat', annotations: [] })), inactive);
    const prompt = page.getByRole('textbox', { name: 'Prompt' });
    const overlay = page.getByRole('dialog', { name: 'Updating Canvas' });
    await prompt.fill('unsent text');
    await expect.poll(() => [report?.blocked, report?.shutdownBlocked]).toEqual([false, true]);
    phase = 'prepare';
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
    expect(await page.locator('textarea[aria-label="Prompt"]').inputValue()).toBe('unsent text');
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
    await expect(prompt).toHaveValue('unsent text');
    await app.agent.open({ path: inactive });
    await expect(prompt).toHaveValue('Draft in another chat');
    expect(fixture.requests.filter(request => request.method === 'turn/start')).toHaveLength(0);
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
    await prompt.fill('Keep this draft before shutdown.');
    phase = 'prepare';
    const overlay = page.getByRole('dialog', { name: 'Stopping Canvas' });
    await expect(overlay).toHaveCount(0);
    await expect(prompt).toHaveValue('Keep this draft before shutdown.');
    await prompt.clear();
    await expect(overlay).toBeFocused();
    phase = 'idle';
    await expect(prompt).toBeFocused();
  } finally { await app.close(); await fixture.close(); }
});

test('update waits for an unsavable message or a pending image', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  let report: { blocked: boolean; locked?: string } | undefined;
  let phase = 'idle';
  try {
    await app.agent.open({ cwd: fixture.cwd });
    await page.addInitScript(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key.startsWith('canvas.draft.')) throw new DOMException('Test quota', 'QuotaExceededError');
        return original.call(this, key, value);
      };
    });
    await page.route('**/api/update/status', route => {
      report = route.request().postDataJSON();
      return route.fulfill({ json: { phase, revision: 'before', ...(phase === 'prepare' ? { generation: 'next' } : {}) } });
    });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt' });
    await expect.poll(() => report?.blocked).toBe(false);
    await prompt.fill('Cannot save this text.');
    phase = 'prepare';
    await expect.poll(() => report?.blocked).toBe(true);
    await expect(page.getByRole('dialog', { name: 'Updating Canvas' })).toHaveCount(0);
    phase = 'idle';
    await prompt.clear();
    await expect.poll(() => report?.blocked).toBe(false);
    await page.locator('input[type=file]').setInputFiles({ name: 'draft.png', mimeType: 'image/png', buffer: Buffer.from(testPng, 'base64') });
    await expect(page.getByRole('button', { name: 'Remove image draft.png' })).toBeVisible();
    phase = 'prepare';
    await expect.poll(() => report?.blocked).toBe(true);
    await expect(page.getByRole('dialog', { name: 'Updating Canvas' })).toHaveCount(0);
  } finally {
    await app.close();
    await fixture.close();
  }
});
