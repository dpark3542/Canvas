import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { newUnsortedChat } from './browser-helpers.ts';
import { createFixture } from './fixture.ts';

test('changing model and thinking while busy applies them when steering and to later turns', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    await newUnsortedChat(page);
    const prompt = page.getByRole('textbox', { name: 'Prompt' });
    const model = page.getByRole('combobox', { name: 'Model', exact: true });
    const effort = page.getByRole('combobox', { name: 'Thinking level', exact: true });
    await prompt.fill('thinking-live');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    await expect.poll(() => app.agent.view.transcript.busy).toBe(true);
    await expect(prompt).toHaveValue('');
    const id = app.agent.view.state!.sessionId;
    const native = () => fixture.codex.request<{ thread: { turns: { model: string; reasoningEffort: string }[] } }>('thread/read', { threadId: id });
    const settings = async () => (await native()).thread.turns.map(turn => [turn.model, turn.reasoningEffort]);
    const before = fixture.requests.filter(request => request.method === 'thread/settings/update').length;

    await expect(model).toBeEnabled();
    await model.selectOption({ label: 'Fixture text' });
    await expect(model).toHaveValue(JSON.stringify(['openai', 'fixture-text']));
    await effort.selectOption('low');
    await expect(effort).toHaveValue('low');
    expect(fixture.requests.filter(request => request.method === 'thread/settings/update')).toHaveLength(before);
    expect(await settings()).toEqual([['fixture', 'medium']]);

    await app.agent.command(id, { type: 'prompt', message: 'Native queued before the next manual turn', streamingBehavior: 'followUp' });
    await prompt.fill('Keep steering the running turn');
    await page.getByRole('button', { name: 'Steer response' }).click();
    await expect(page.getByText('Keep steering the running turn', { exact: true })).toBeVisible();
    expect(fixture.codex.steeredSettings.at(-1)).toEqual({ model: 'fixture-text', effort: 'low' });
    expect(fixture.requests.filter(request => request.method === 'thread/settings/update')).toHaveLength(before + 1);
    const steer = fixture.requests.find(request => request.method === 'turn/steer')!.params as Record<string, unknown>;
    expect(steer.model).toBeUndefined();
    expect(steer.effort).toBeUndefined();
    fixture.releaseThoughts();
    await expect(page.getByText('Fixture reply: Native queued before the next manual turn', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send prompt' })).toBeVisible();
    expect(await settings()).toEqual([['fixture', 'medium'], ['fixture-text', 'low']]);
    await expect(model).toHaveValue(JSON.stringify(['openai', 'fixture-text']));
    await expect(effort).toHaveValue('low');

    await prompt.fill('Start with my next-turn choices');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    await expect(page.getByText('Fixture reply: Start with my next-turn choices', { exact: true })).toBeVisible();
    expect(await settings()).toEqual([['fixture', 'medium'], ['fixture-text', 'low'], ['fixture-text', 'low']]);
    expect(fixture.requests.filter(request => request.method === 'thread/queue/add')).toHaveLength(1);
    expect(fixture.requests.filter(request => request.method === 'thread/queue/start')).toHaveLength(0);
  } finally { fixture.releaseThoughts(); await app.close(); await fixture.close(); }
});
