import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('Escape dismisses fullscreen first, then collapses only one work log', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex, dev: true });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const input = page.getByRole('textbox', { name:'Prompt', exact:true });
    for (const text of ['use-tool one','use-tool two']) {
      await input.fill(text);
      await input.press('Enter');
      await expect(page.getByText(`Fixture reply: ${text}`)).toBeVisible();
    }
    const logs = page.locator('.work-log-toggle');
    await expect(logs).toHaveCount(2);
    await logs.first().click();
    await logs.last().click();
    const call = page.locator('.work-log').last().locator('details.codex-tool-row > summary');
    await call.click();
    const fullscreen = page.getByRole('dialog', { name:'Expanded tool call' });
    await expect(fullscreen).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(fullscreen).toBeHidden();
    await expect(logs.first()).toHaveAttribute('aria-expanded','true');
    await expect(logs.last()).toHaveAttribute('aria-expanded','true');
    await page.keyboard.press('Escape');
    await expect(logs.last()).toHaveAttribute('aria-expanded','false');
    await expect(logs.first()).toHaveAttribute('aria-expanded','true');
    await page.keyboard.press('Escape');
    await expect(logs.first()).toHaveAttribute('aria-expanded','false');
    await expect(page.getByRole('button', { name:'Send prompt', exact:true })).toBeVisible();
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('Escape collapses Working without interrupting the native turn', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex, dev: true });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const input = page.getByRole('textbox', { name:'Prompt', exact:true });
    await input.fill('thinking-live');
    await input.press('Enter');
    await expect(page.getByText('streaming', { exact:true })).toBeVisible();
    const session = app.agent.view.state!.sessionId;
    fixture.codex.startTerminal(app.agent.activeNativeThreadId(session)!, 'escape-work-call', 'fixture long-running command');
    const control = page.locator('.work-log[data-work-state="working"] .work-log-toggle');
    await expect(control).toBeVisible();
    await control.click();
    await expect(control).toHaveAttribute('aria-expanded','true');
    await page.keyboard.press('Escape');
    await expect(control).toHaveAttribute('aria-expanded','false');
    expect(app.agent.view.transcript.busy).toBe(true);
    expect(fixture.requests.filter(request => request.method === 'turn/interrupt')).toHaveLength(0);
    fixture.codex.finishTerminal('escape-work-call');
    fixture.releaseThoughts();
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
