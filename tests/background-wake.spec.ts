import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('registered background exit has its own status without blocking the composer', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('thinking-live');
    await prompt.press('Enter');
    await expect(page.locator('.work-log[data-work-state="working"]')).toBeVisible();
    const { sessionId } = app.agent.snapshot().state!;
    const thread = app.agent.activeNativeThreadId(sessionId)!;
    const turn = fixture.codex.startTerminal(thread, '91234', 'npm test');
    const badge = page.locator('.session-item.active').getByRole('img', { name: 'Background wake-up pending' });
    const label = page.getByRole('region', { name: 'Background work' });
    await expect(label).toHaveCount(0);
    expect(await fixture.codex.registerTerminal(thread, turn, 91234)).toMatchObject({ success: true });
    fixture.releaseThoughts();
    await expect(page.locator('.work-log[data-work-state="working"]')).toHaveCount(0);
    await expect(badge).toBeVisible();
    await expect(label).toBeVisible();
    await expect(label.getByRole('status')).toHaveText('Background');
    await expect(label).toHaveCSS('animation-name', 'surface-reveal');
    await expect(label).toContainText('npm test');
    const details = label.getByLabel('Background details');
    await details.click();
    await expect(label.locator('.composer-status-detail-panel')).toHaveText('npm test');
    await details.press('Escape');
    await prompt.focus();
    await expect(prompt).toBeEditable();
    await app.agent.command(sessionId, { type: 'goal', action: 'set', objective: 'Verify the build' });
    const statuses = page.locator('.composer-status');
    await expect(statuses.getByRole('region', { name: 'Goal', exact: true })).toContainText('Verify the build');
    await expect(statuses.getByRole('region', { name: 'Background work' })).toContainText('npm test');
    if (process.env.CANVAS_TEST_WAKE_SCREENSHOT) await page.locator('.composer-area').screenshot({ path: process.env.CANVAS_TEST_WAKE_SCREENSHOT });
    fixture.codex.finishTerminal('91234');
    await expect(label).toContainText('Waiting for goal');
    expect(fixture.requests.filter(request => request.method === 'thread/queue/add')).toHaveLength(0);
    await app.agent.command(sessionId, { type: 'goal', action: 'pause' });
    await expect(label).toHaveCount(0);
    await expect(badge).toHaveCount(0);
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('stop buttons terminate individual commands without stopping the agent', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('thinking-live');
    await prompt.press('Enter');
    await expect(page.locator('.work-log[data-work-state="working"]')).toBeVisible();
    const { sessionId } = app.agent.snapshot().state!;
    const thread = app.agent.activeNativeThreadId(sessionId)!;
    const turn = fixture.codex.startTerminal(thread, '91234', 'npm test');
    fixture.codex.startTerminal(thread, '12345', 'cargo test');
    for (const id of ['91234', '12345']) expect(await fixture.codex.registerTerminal(thread, turn, id)).toMatchObject({ success: true });
    const label = page.getByRole('region', { name: 'Background work' });
    await label.getByLabel('Background details').click();
    await label.getByRole('listitem').filter({ hasText: 'npm test' }).getByRole('button', { name: 'Stop background command' }).click();
    await expect(label).toContainText('cargo test');
    await expect(label).not.toContainText('npm test');
    await label.getByRole('button', { name: 'Stop background command' }).click();
    await expect(label).toHaveCount(0);
    await expect(page.locator('.work-log[data-work-state="working"]')).toBeVisible();
    expect(fixture.requests.filter(request => request.method === 'thread/backgroundTerminals/terminate').map(request => request.params)).toEqual([
      { threadId: thread, processId: '91234' }, { threadId: thread, processId: '12345' },
    ]);
    expect(fixture.requests.filter(request => request.method === 'turn/interrupt')).toHaveLength(0);
    fixture.releaseThoughts();
    await expect(page.locator('.work-log[data-work-state="working"]')).toHaveCount(0);
    expect(fixture.requests.filter(request => request.method === 'thread/queue/add')).toHaveLength(0);
  } finally {
    await app.close();
    await fixture.close();
  }
});
