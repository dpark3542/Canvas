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
    if (process.env.CANVAS_INTERRUPTION_SCREENSHOT) await page.screenshot({ path: process.env.CANVAS_INTERRUPTION_SCREENSHOT });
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

for (const withTool of [true, false]) test(`an accepted steer freezes the preceding work clock in the same native turn (${withTool ? 'tool activity' : 'no tools yet'})`, async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('no-tool-held');
    await prompt.press('Enter');
    const live = page.locator('.work-log[data-work-state="working"]');
    const worked = page.locator('.work-log[data-work-state="worked"]');
    await expect(live).toHaveText(/^Working for 1m \d+s…$/);
    const nativeStart = app.agent.snapshot().transcript.runStartedAt;
    if (withTool) {
      fixture.codex.addProgressCommand('echo before-steer');
      await expect(live).toContainText('echo before-steer');
    }

    await prompt.fill('steer without restarting the native turn');
    await page.getByRole('button', { name: 'Steer response' }).click();
    await expect(worked).toHaveText(/^Worked for 1m \d+s$/);
    await expect(live).toHaveText(/^Working(?: for (?:<1|[1-5])s)?…$/);
    const users = app.agent.snapshot().transcript.messages.filter(message => message.role === 'user');
    expect(users.at(-1)?.workSteered).toBe(true);
    const elapsed = Math.floor((users.at(-1)!.workStartedAtMs! - nativeStart!) / 1000);
    const frozen = `Worked for ${Math.floor(elapsed / 60)}m ${elapsed % 60}s`;
    await expect(worked).toHaveText(frozen);
    expect(app.agent.snapshot().transcript.runStartedAt).toBe(nativeStart);
    expect(fixture.requests.filter(request => request.method === 'turn/start')).toHaveLength(1);
    expect(fixture.requests.filter(request => request.method === 'turn/steer')).toHaveLength(1);
    await expect(page.locator('.work-log, .message.user')).toHaveText([
      'no-tool-held', frozen, /steer without restarting the native turn/, /^Working(?: for (?:<1|[1-5])s)?…$/,
    ]);
    await page.clock.install({ time: users.at(-1)!.workStartedAtMs! + 12_000 });
    await page.reload();
    await expect(worked).toHaveText(frozen);
    await expect(live).toHaveText(/^Working for 1[2-9]s…$/);
    fixture.codex.addProgressCommand('echo after-steer');
    await expect(live).toContainText('echo after-steer');
    await expect(live).toContainText(/^Working for 1[2-9]s…/);
    fixture.releaseTools();
    await expect(live).toHaveCount(0);
    await expect(worked.first()).toHaveText(frozen);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('Escape never interrupts a live conversation; Stop still works', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const working = page.locator('.work-log[data-work-state="working"]');
    await prompt.fill('no-tool-held');
    await prompt.press('Enter');
    await expect(working).toBeVisible();
    await prompt.press('Escape');
    await page.keyboard.press('Escape');
    await expect(working).toBeVisible();
    expect(fixture.requests.filter(r => r.method === 'turn/interrupt')).toHaveLength(0);
    await page.getByRole('button', { name: 'Interrupt generation' }).click();
    await expect(working).toHaveCount(0);
    expect(fixture.requests.filter(r => r.method === 'turn/interrupt')).toHaveLength(1);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
