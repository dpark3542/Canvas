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
    await expect(draftChips).toHaveText(['/imagegen']);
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
    await expect(draftChips).toHaveText(['/imagegen', 'Fixture Docs']);
    await prompt.press('Enter');

    const message = page.locator('.message.user').filter({ hasText: 'test inline capabilities' });
    await expect(message.locator('.capability-chip')).toHaveText(['/imagegen', 'Fixture Docs']);
    await expect(message).toHaveCSS('background-color', 'rgb(0, 0, 0)');
    await expect(message).toContainText('Hi ✨');
    await expect(page.getByText('Native skill and plugin inputs received.', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await page.getByRole('button', { name: 'Create chat', exact: true }).click();
    await page.getByRole('button', { name: 'Expand sidebar' }).click();
    await page.getByRole('button', { name: /test inline capabilities Finished/ }).click();
    await expect(message.locator('.capability-chip')).toHaveText(['/imagegen', 'Fixture Docs']);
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
    await expect(page.locator('.draft-skill-chip')).toHaveText('/imagegen');
    await prompt.press('Enter');
    await expect(page.getByText('Native typed skill received.', { exact: true })).toBeVisible();
    await expect(page.locator('.message.user .capability-chip')).toHaveText('/imagegen');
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

test('skill arguments follow the caret and stay in one box after sending and reloading', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('Use /imagegen');
    await expect(page.locator('.draft-skill-chip')).toHaveText('/imagegen');
    await prompt.pressSequentially(' a black cat');
    const argument = page.locator('.draft-skill-argument-box .capability-argument');
    await expect(argument).toHaveText('a black cat');
    await prompt.press('ArrowRight');
    await prompt.press('ArrowLeft');
    await prompt.pressSequentially(' on white');
    await expect(argument).toHaveText('a black cat on white');
    await prompt.press('ArrowRight');
    await prompt.pressSequentially('and explain it.');
    await expect(argument).toHaveText('a black cat on white');
    await expect(prompt).toHaveValue('Use /imagegen a black cat on white and explain it.');
    await prompt.press('Enter');
    const message = page.locator('.message.user').filter({ hasText: 'and explain it.' });
    const chip = message.locator('.capability-chip');
    await expect(chip).toHaveText('/imagegen a black cat on white');
    await expect(chip.locator('svg')).toHaveCount(0);
    for (const property of ['font-family', 'font-size', 'font-weight', 'color']) {
      await expect(chip).toHaveCSS(property, await chip.evaluate((el, property) => getComputedStyle(el.parentElement!).getPropertyValue(property), property));
    }
    await expect.poll(() => app.agent.view.state?.sessionId).toBeTruthy();
    const sessionId = app.agent.view.state!.sessionId;
    await page.evaluate(id => sessionStorage.setItem('canvas.update.resume', id), sessionId);
    await page.reload();
    await expect(chip).toHaveText('/imagegen a black cat on white');
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('clicking past a skill box returns to normal message text', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('/ima');
    await page.getByRole('option', { name: /Image Gen/ }).click();
    await prompt.pressSequentially('moon');
    const argument = page.locator('.draft-skill-argument-box .capability-argument');
    await expect(argument).toHaveText('moon');
    await prompt.click({ position: { x: 400, y: 10 } });
    await prompt.pressSequentially('also save it');
    await expect(argument).toHaveText('moon');
    await expect(prompt).toHaveValue('/imagegen moon also save it');
    const bounds = await argument.boundingBox();
    await page.mouse.click(bounds!.x + 4, bounds!.y + bounds!.height / 2);
    await prompt.pressSequentially('blue ');
    await expect(argument).toHaveText('blue moon');
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('re-enters an empty skill box from later text without changing the skill name', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('/imagegen');
    const box = page.locator('.draft-skill-argument-box');
    await expect(box).toHaveText('/imagegen');
    await prompt.press('ArrowRight');
    await prompt.pressSequentially('outside');
    for (let i = 0; i < ' outside'.length; i++) await prompt.press('ArrowLeft');
    await prompt.pressSequentially('moon');
    await expect(box).toHaveText('/imagegen moon');
    await expect(prompt).toHaveValue('/imagegen moon outside');
    const label = await box.locator('.draft-skill-chip').boundingBox();
    await page.mouse.click(label!.x + 10, label!.y + label!.height / 2);
    await prompt.pressSequentially('blue ');
    await expect(box).toHaveText('/imagegen blue moon');
    await expect(prompt).toHaveValue('/imagegen blue moon outside');
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
