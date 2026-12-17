import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createFixture } from './fixture.ts';
import { createCanvasServer } from '../server/index.ts';

test('tool-free Working uses the native start across refresh and recovers an external interruption', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const working = page.locator('.work-log[data-work-state="working"]');
    await prompt.fill('no-tool-held');
    await prompt.press('Enter');
    await expect(working).toHaveText(/^Working for 1m \d+s…$/);
    const start = app.agent.snapshot().transcript.runStartedAt!;
    expect(Date.now() - start).toBeGreaterThan(60_000);
    await page.reload();
    await expect(working).toHaveText(/^Working for 1m \d+s…$/);
    expect(app.agent.snapshot().transcript.runStartedAt).toBe(start);
    expect(Object.keys(app.agent.snapshot().transcript.tools)).toHaveLength(0);
    // No user abort or Escape. A native idle event is the only notification.
    fixture.codex.interruptWithoutCompletionEvent();
    await expect(working).toHaveCount(0);
    await expect(page.getByText('Interrupted', { exact: true })).toBeVisible();
    expect(fixture.requests.filter(r => r.method === 'turn/interrupt')).toHaveLength(0);
    await prompt.fill('next message works');
    await prompt.press('Enter');
    await expect(page.getByText('Fixture reply: next message works', { exact: true })).toBeVisible();
    await expect(working).toHaveCount(0);
    // Completion-only compaction must never reopen a settled turn.
    fixture.codex.compact(app.agent.snapshot().state!.sessionId);
    await expect(working).toHaveCount(0);
    expect(app.agent.snapshot().transcript.busy).toBe(false);
    await prompt.fill('no-tool-held');
    await prompt.press('Enter');
    await expect(working).toHaveText(/^Working for 1m \d+s…$/);
    fixture.codex.addProgressCommand('echo first actual tool');
    await expect(page.getByText('echo first actual tool', { exact: false })).toBeVisible();
    await expect(working).toContainText(/^Working for 1m \d+s…/);
    fixture.releaseTools();
    await expect(working).toHaveCount(0);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('a paginated terminal turn clears Working despite a stale active thread flag', async ({ page }) => {
  const fixture = await createFixture();
  fixture.codex.rejectFullThreadRead = true;
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const working = page.locator('.work-log[data-work-state="working"]');
    await prompt.fill('no-tool-held');
    await prompt.press('Enter');
    await expect(working).toHaveText(/^Working for 1m \d+s…$/);
    fixture.codex.retryNativeTurn();
    await expect(working.getByText('Retrying (2/5)', { exact: true })).toBeVisible();
    // No native completion or idle notification; the stored turn disagrees
    // with the native thread's live status.
    fixture.codex.interruptWithoutCompletionEvent(true, true);
    await expect(working).toHaveCount(0, { timeout: 12_000 });
    await expect(page.getByText('Interrupted', { exact: true })).toBeVisible();
    expect(fixture.requests.filter(request => request.method === 'turn/interrupt')).toHaveLength(0);
    await prompt.fill('new message after native interruption');
    await prompt.press('Enter');
    await expect(page.getByText('Fixture reply: new message after native interruption', { exact: true })).toBeVisible();
    await expect(working).toHaveCount(0);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('a new message is accepted without steering the dead native turn when the browser still says Working', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const working = page.locator('.work-log[data-work-state="working"]');
    await prompt.fill('no-tool-held');
    await prompt.press('Enter');
    await expect(working).toBeVisible();
    fixture.codex.interruptWithoutCompletionEvent(true, true, true);
    // Do not wait for the periodic reconciliation before sending again.
    await expect(working).toBeVisible();
    await prompt.fill('new prompt while Canvas has stale status');
    await prompt.press('Enter');
    await expect(page.getByText('Fixture reply: new prompt while Canvas has stale status', { exact: true })).toBeVisible();
    await expect(working).toHaveCount(0);
    expect(fixture.requests.filter(request => request.method === 'turn/interrupt')).toHaveLength(0);
    expect(fixture.requests.filter(request => request.method === 'turn/steer')).toHaveLength(0);
    expect(fixture.requests.filter(request => request.method === 'turn/start')).toHaveLength(2);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
