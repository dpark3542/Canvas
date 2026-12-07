import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('creates and controls a native Codex goal from the composer', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port:0, cwd:fixture.cwd, dataDir:join(fixture.root, 'ui'), codex:fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name:'Prompt', exact:true });
    await prompt.fill('/goal Finish the build with passing tests');
    await expect(page.getByRole('button', { name:'Send prompt' })).toBeEnabled();
    await prompt.press('Enter');
    const card = page.getByRole('region', { name:'Goal', exact:true });
    await expect(card).toContainText('Finish the build with passing tests');
    await expect(card.getByRole('status')).toHaveText('Active');
    await expect(prompt).toHaveValue('');

    await card.getByLabel('Goal options').click();
    await card.getByRole('button', { name:'Pause goal' }).click();
    await expect(card.getByRole('status')).toHaveText('Paused');
    await page.reload();
    await expect(card.getByRole('status')).toHaveText('Paused');

    await card.getByLabel('Goal options').click();
    await card.getByRole('button', { name:'Edit goal' }).click();
    await page.getByRole('textbox', { name:'Objective' }).fill('Verify the build');
    await page.getByRole('button', { name:'Save', exact:true }).click();
    await expect(card).toContainText('Verify the build');
    await expect(card.getByRole('status')).toHaveText('Paused');

    await prompt.fill('/goal resume');
    await prompt.press('Enter');
    await expect(card.getByRole('status')).toHaveText('Active');
    await expect(prompt).toHaveValue('');
    await card.getByLabel('Goal options').click();
    await card.getByRole('button', { name:'Clear goal' }).click();
    await expect(card).toHaveCount(0);
    expect(fixture.requests.filter(r => r.method === 'turn/start')).toHaveLength(0);
  } finally {
    await app.close();
    await fixture.close();
  }
});
