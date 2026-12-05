import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

let fixture: Awaited<ReturnType<typeof createFixture>>;
let app: Awaited<ReturnType<typeof createCanvasServer>>;
test.beforeAll(async () => {
  fixture = await createFixture();
  app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
});
test.afterAll(async () => { await app?.close(); await fixture?.close(); });

test('model controls and steered live prompt remain usable with Codex', async ({ page }) => {
  await page.goto(`${app.url}/#${app.token}`);
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.getByRole('textbox', { name: 'Working directory' }).fill(fixture.cwd);
  await page.getByRole('button', { name: 'Create chat' }).click();
  await expect(page.getByRole('combobox', { name: 'Model' })).toBeEnabled();
  await page.getByRole('combobox', { name: 'Model' }).selectOption({ label: 'Fixture text' });
  await expect.poll(() => app.agent.view.state?.model?.id).toBe('fixture-text');
  await page.getByRole('combobox', { name: 'Model' }).selectOption({ label: 'Fixture' });
  await expect.poll(() => app.agent.view.state?.model?.id).toBe('fixture');
  const prompt = page.getByRole('textbox', { name: 'Prompt' });
  await prompt.fill('thinking-live');
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeEnabled();
  await page.getByRole('button', { name: 'Send prompt' }).click();
  await expect.poll(() => app.agent.view.transcript.busy).toBe(true);
  await expect(prompt).toHaveValue('');
  await prompt.fill('Use this new direction.');
  await expect(page.getByRole('button', { name: 'Steer response' })).toBeEnabled();
  await page.getByRole('button', { name: 'Steer response' }).click();
  fixture.releaseThoughts();
  await expect(page.getByLabel('Conversation', { exact: true }).getByText('Use this new direction.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
});
