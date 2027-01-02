import { exitTool } from '../server/exit-notifications.ts';
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('new chats display actual Codex defaults before creating a thread and use picker changes on the first turn', async ({ page }) => {
  const fixture = await createFixture();
  fixture.codex.config = { model: 'fixture-text', model_reasoning_effort: 'low' };
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const model = page.getByRole('combobox', { name: 'Model', exact: true });
    const thinking = page.getByRole('combobox', { name: 'Thinking level', exact: true });
    const value = (id: string) => JSON.stringify(['openai', id]);
    await expect(model).toHaveValue(value('fixture-text'));
    await expect(thinking).toHaveValue('low');
    await expect(page.getByText('Codex defaults', { exact: true })).toHaveCount(0);
    expect(fixture.requests.some(r => r.method === 'thread/start')).toBe(false);

    await model.selectOption(value('fixture'));
    await expect(thinking).toHaveValue('medium');
    await thinking.selectOption('high');
    await expect.poll(() => fixture.requests.some(r => r.method === 'thread/start')).toBe(false);
    const prompt = page.getByRole('textbox', { name: 'Prompt' });
    await prompt.fill('Use the choice on my first turn');
    await prompt.press('Enter');
    await expect(page.locator('.message.user')).toHaveText(/Use the choice on my first turn/);
    const start = fixture.requests.find(r => r.method === 'thread/start');
    expect(start?.params).toEqual({ cwd: fixture.cwd, developerInstructions: expect.stringContaining('Session guidance.'), dynamicTools: [exitTool], model: 'fixture', modelProvider: 'openai', config: { 'tools.update_plan.enabled': true, model_reasoning_summary: 'auto', 'features.concurrent_reasoning_summaries': false, 'features.step_model_switching': true, model_reasoning_effort: 'high' } });
    await expect(model).toHaveValue(value('fixture'));
    await expect(thinking).toHaveValue('high');
  } finally { await app.close(); await fixture.close(); }
});

test('an untouched first draft leaves model and thinking defaults to Codex', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    await expect(page.getByRole('combobox', { name: 'Model', exact: true })).toHaveValue(JSON.stringify(['openai', 'fixture']));
    await expect(page.getByRole('combobox', { name: 'Thinking level', exact: true })).toHaveValue('medium');
    const prompt = page.getByRole('textbox', { name: 'Prompt' });
    await prompt.fill('Use defaults');
    await prompt.press('Enter');
    await expect(page.locator('.message.user')).toHaveText(/Use defaults/);
    expect(fixture.requests.find(r => r.method === 'thread/start')?.params).toEqual({ cwd: fixture.cwd, developerInstructions: expect.stringContaining('Session guidance.'), dynamicTools: [exitTool], config: { 'tools.update_plan.enabled': true, model_reasoning_summary: 'auto', 'features.concurrent_reasoning_summaries': false, 'features.step_model_switching': true } });
  } finally { await app.close(); await fixture.close(); }
});

test('first prompt clears before the chat is created, preserving typing across the session handoff', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await expect(page.getByRole('button', { name: 'Send prompt' })).toBeDisabled();
    await prompt.fill('First prompt');
    await expect(page.getByRole('button', { name: 'Send prompt' })).toBeEnabled();
    const request = page.waitForRequest('**/api/new');
    await page.route('**/api/new', async route => { await gate; await route.continue(); });
    await prompt.press('Enter');
    await request;
    await expect(prompt).toHaveValue('');
    await prompt.fill('Second draft');
    release();
    await expect(page.locator('.message.user')).toHaveText(/First prompt/);
    await expect(prompt).toHaveValue('Second draft');
    expect(fixture.requests.filter(r => r.method === 'turn/start')).toHaveLength(1);
    await page.reload();
    await expect(prompt).toHaveValue('Second draft');
  } finally {
    release();
    await app.close();
    await fixture.close();
  }
});
