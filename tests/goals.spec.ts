import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('creates and controls a native Codex goal from the composer', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port:0, cwd:fixture.cwd, dataDir:join(fixture.root, 'ui'), dev:true, codex:fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name:'Prompt', exact:true });
    await prompt.fill('/goal Finish the build with passing tests');
    await expect(page.getByRole('button', { name:'Send prompt' })).toBeEnabled();
    await prompt.press('Enter');
    const card = page.getByRole('region', { name:'Goal', exact:true });
    await expect(card).toContainText('Finish the build with passing tests');
    await expect(card.getByRole('status')).toHaveText('Pursuing goal');
    await expect(card.getByTitle('Time spent on goal')).toHaveText('0s');
    await expect(card.getByRole('status')).toHaveClass('sr-only');
    await expect(card.locator('.composer-status-icon')).toHaveAttribute('title', 'Pursuing goal');
    await expect(card.locator('.status-badge.indicator-working')).toBeVisible();
    await expect(prompt).toHaveValue('');
    const composer = page.locator('.composer');
    const stripBox = (await card.boundingBox())!;
    const composerBox = (await composer.boundingBox())!;
    expect(stripBox.width).toBeLessThan(composerBox.width);
    expect(stripBox.y + stripBox.height).toBeGreaterThanOrEqual(composerBox.y);
    expect(stripBox.y).toBeLessThan(composerBox.y);
    await prompt.fill('/goal');
    await prompt.press('Enter');
    const details = card.getByLabel('Goal details');
    await expect(details).toBeFocused();
    await expect(card.locator('.composer-status-detail-panel')).toContainText('Finish the build with passing tests');
    await expect(card.locator('.goal-details-metrics')).toHaveText('0s');
    await page.keyboard.press('Escape');
    await expect(card.locator('.composer-status-detail-panel')).toBeHidden();

    await card.getByRole('button', { name:'Pause goal' }).click();
    await expect(card.getByRole('status')).toHaveText('Paused goal');
    await expect(card.locator('.composer-status-icon')).toHaveAttribute('title', 'Paused goal');
    await expect(card.locator('.status-badge.indicator-paused')).toBeVisible();
    await page.reload();
    await expect(card.getByRole('status')).toHaveText('Paused goal');

    await card.getByRole('button', { name:'Edit goal' }).click();
    const objective = page.getByRole('textbox', { name:'Objective' });
    await objective.fill('Verify the build');
    await objective.press('Shift+Enter');
    await expect(objective).toHaveValue('Verify the build\n');
    await expect(page.getByRole('button', { name:'Save goal' })).toHaveClass('send');
    await objective.press('Enter');
    await expect(card).toContainText('Verify the build');
    await expect(card.getByRole('status')).toHaveText('Paused goal');

    await page.setViewportSize({ width: 375, height: 720 });
    await card.getByRole('button', { name:'Resume goal' }).click();
    await expect(card.getByRole('status')).toHaveText('Pursuing goal');
    await expect(card.locator('.status-badge.indicator-working')).toBeVisible();
    await expect(prompt).toHaveValue('');
    const { threadId } = fixture.requests.find(r => r.method === 'thread/goal/set')!.params as { threadId: string };
    await fixture.codex.request('thread/goal/set', { threadId, origin: 'user', status: 'complete' });
    await expect(card.getByRole('status')).toHaveText('Goal achieved');
    await expect(card.locator('.status-badge.indicator-read')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Resume goal' })).toHaveCount(0);
    const retry = card.getByRole('button', { name:'Retry goal' });
    await expect(retry).toBeInViewport();
    await retry.click();
    await expect(card.getByRole('status')).toHaveText('Pursuing goal');
    await expect(card).toContainText('Verify the build');
    await expect(retry).toHaveCount(0);
    await expect(card.getByRole('button', { name:'Pause goal' })).toBeVisible();
    await expect(prompt).toHaveValue('');
    await page.reload();
    await expect(card.getByRole('status')).toHaveText('Pursuing goal');
    await fixture.codex.request('thread/goal/set', { threadId, origin:'user', status:'complete' });
    await expect(retry).toBeVisible();
    await prompt.fill('/goal retry');
    await prompt.press('Enter');
    await expect(card.getByRole('status')).toHaveText('Pursuing goal');
    await expect(prompt).toHaveValue('');
    const clear = card.getByRole('button', { name:'Clear goal' });
    await expect(clear).toBeInViewport();
    await clear.click();
    await expect(card).toHaveCount(0);
    expect(fixture.requests.filter(r => r.method === 'turn/start')).toHaveLength(0);
  } finally {
    await app.close();
    await fixture.close();
  }
});


for (const status of ['active', 'paused'] as const) {
  test(`restores a ${status} goal after a Canvas restart and ordinary browser refresh`, async ({ page }) => {
    const fixture = await createFixture();
    const supervisor = { token:randomBytes(32).toString('hex'), launchToken:randomBytes(32).toString('hex'), updates:false, shutdown:() => {} };
    const options = { port:0, cwd:fixture.cwd, dataDir:join(fixture.root, 'ui'), dev:true, codex:fixture.codex, supervisor };
    let app = await createCanvasServer(options);
    try {
      const id = (await app.agent.open({ cwd:fixture.cwd })).state!.sessionId;
      await app.agent.command(id, { type:'goal', action:'set', objective:'Retain the original goal' });
      if (status === 'paused') await app.agent.command(id, { type:'goal', action:'pause' });
      const original = app.agent.snapshot().goal;
      const label = status === 'paused' ? 'Paused goal' : 'Pursuing goal';
      const card = page.getByRole('region', { name:'Goal', exact:true });
      await page.goto(`${app.url}/#${app.token}`);
      await expect(card.getByRole('status')).toHaveText(label);
      const port = Number(new URL(app.url).port);
      await app.close();
      app = await createCanvasServer({ ...options, port });
      expect(app.agent.snapshot().state).toBeNull();
      expect(await page.evaluate(() => sessionStorage.getItem('canvas.update.resume'))).toBeNull();
      await page.reload();
      await expect(card.getByRole('status')).toHaveText(label);
      await expect(card).toContainText('Retain the original goal');
      expect(app.agent.snapshot().state?.sessionId).toBe(id);
      expect(app.agent.snapshot().goal).toEqual(original);
      expect(fixture.requests.filter(r => r.method === 'thread/goal/set')).toHaveLength(status === 'paused' ? 2 : 1);
      expect(fixture.requests.filter(r => r.method === 'turn/start')).toHaveLength(0);
    } finally {
      await app.close();
      await fixture.close();
    }
  });
}

test('shows an unavailable goal and restores its original paused state when the native read recovers', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port:0, cwd:fixture.cwd, dataDir:join(fixture.root, 'ui'), dev:true, codex:fixture.codex });
  try {
    const id = (await app.agent.open({ cwd:fixture.cwd })).state!.sessionId;
    await app.agent.command(id, { type:'goal', action:'set', objective:'Existing goal' });
    await app.agent.command(id, { type:'goal', action:'pause' });
    await app.agent.open({ cwd:fixture.otherCwd });
    const request = fixture.codex.request.bind(fixture.codex);
    let unavailable = true;
    fixture.codex.request = async <T,>(method: string, params?: unknown): Promise<T> => {
      if (unavailable && method === 'thread/goal/get' && (params as { threadId: string }).threadId === id) throw new Error('Temporary native failure');
      return request<T>(method, params);
    };
    await page.goto(`${app.url}/#${app.token}`);
    await app.agent.open({ path:id });
    const card = page.getByRole('region', { name:'Goal', exact:true });
    await expect(card.getByRole('status')).toHaveText('Goal unavailable');
    await page.reload();
    await expect(card.getByRole('status')).toHaveText('Goal unavailable');
    await expect(card.getByRole('button', { name:'Resume goal' })).toHaveCount(0);
    unavailable = false;
    await expect(card.getByRole('status')).toHaveText('Paused goal');
    await expect(card).toContainText('Existing goal');
    await expect(card.getByRole('button', { name:'Resume goal' })).toBeEnabled();
  } finally {
    await app.close();
    await fixture.close();
  }
});
