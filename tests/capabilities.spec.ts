import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('selects installed Codex capabilities, sends native inputs, and reopens inline chips', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.setViewportSize({ width: 440, height: 840 });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('✨ /ima');
    const picker = page.getByRole('listbox', { name: 'Skills and plugins' });
    await expect(picker.getByRole('option')).toHaveCount(1);
    await expect(picker.getByRole('option', { name: /Image Gen/ })).toBeVisible();
    await prompt.press('Enter');
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue('✨ /imagegen ');
    const draftChips = page.locator('.draft-skill-chip');
    await expect(draftChips).toHaveText(['Image Gen']);
    await expect(draftChips.first()).toBeVisible();
    await expect(picker).toHaveCount(0);
    await prompt.press('Home');
    await prompt.pressSequentially('Hi ');
    await prompt.press('End');
    await prompt.pressSequentially('/fixture');
    await expect(picker.getByRole('option')).toHaveCount(1);
    await picker.getByRole('option', { name: /Fixture Docs/ }).click();
    await expect(prompt).toBeFocused();
    await prompt.pressSequentially('test inline capabilities');
    await expect(prompt).toHaveValue('Hi ✨ /imagegen /fixture-docs test inline capabilities');
    await expect(draftChips).toHaveText(['Image Gen', 'Fixture Docs']);
    await prompt.press('Enter');

    const message = page.locator('.message.user').filter({ hasText: 'test inline capabilities' });
    await expect(message.locator('.capability-chip')).toHaveText(['Image Gen', 'Fixture Docs']);
    await expect(message).toHaveCSS('background-color', 'rgb(0, 0, 0)');
    await expect(message).toContainText('Hi ✨');
    await expect(page.getByText('Native skill and plugin inputs received.', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.getByRole('button', { name: 'Create chat', exact: true }).click();
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await page.getByRole('button', { name: /test inline capabilities Finished/ }).click();
    await expect(message.locator('.capability-chip')).toHaveText(['Image Gen', 'Fixture Docs']);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('closing the capability picker does not send or remove the draft', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('/');
    const picker = page.getByRole('listbox', { name: 'Skills and plugins' });
    await expect(picker.getByRole('option')).toHaveCount(3);
    await prompt.press('Escape');
    await expect(picker).toHaveCount(0);
    await expect(prompt).toHaveValue('/');
    await expect(prompt).toBeFocused();
    await expect(page.locator('.message.user')).toHaveCount(0);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('an exact skill name works without picking a suggestion', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('/imagegen test typed skill');
    await expect(page.locator('.draft-skill-chip')).toHaveText('Image Gen');
    await prompt.press('Enter');
    await expect(page.getByText('Native typed skill received.', { exact: true })).toBeVisible();
    await expect(page.locator('.message.user .capability-chip')).toHaveText('Image Gen');
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('the slash picker offers Goal without treating it as a capability', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const picker = page.getByRole('listbox', { name: 'Skills and plugins' });
    await prompt.fill('/g');
    await picker.getByRole('option', { name: /Goal.*\/goal/ }).click();
    await expect(prompt).toHaveValue('/goal ');
    await expect(page.locator('.draft-skill-chip')).toHaveCount(0);
    await expect(picker).toHaveCount(0);
    await prompt.pressSequentially('Verify the first build');
    await prompt.press('Enter');
    await expect(page.getByText('Verify the first build', { exact: true })).toBeVisible();
    expect(fixture.requests.some(request => request.method === 'thread/goal/set')).toBe(true);
    expect(fixture.requests.some(request => request.method === 'turn/start')).toBe(false);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('exact slash plugins need no selection and dollar math stays literal', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const picker = page.getByRole('listbox', { name: 'Skills and plugins' });
    await prompt.fill('$imagegen');
    await expect(picker).toHaveCount(0);
    await expect(page.locator('.draft-skill-chip')).toHaveCount(0);
    await prompt.fill('$x /imagegen$ and /fixture-docs');
    await expect(page.locator('.draft-skill-chip')).toHaveText(['Fixture Docs']);
    await expect(picker).toHaveCount(0);
    await prompt.press('Enter');
    await expect(page.locator('.message.user .capability-chip')).toHaveText(['Fixture Docs']);
    const sent = fixture.requests.find(request => request.method === 'turn/start')?.params as { input: { type: string; name?: string; path?: string }[] };
    expect(sent.input.filter(item => item.type === 'skill' || item.type === 'mention')).toEqual([{ type: 'mention', name: 'fixture-docs', path: 'plugin://fixture-docs@fixture' }]);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
