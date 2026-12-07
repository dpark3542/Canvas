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


test('edits replace the chat in place and retain the selected model and thinking level', async ({ page }) => {
  await page.goto(`${app.url}/#${app.token}`);
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.getByRole('textbox', { name: 'Working directory' }).fill(fixture.cwd);
  await page.getByRole('button', { name: 'Create chat' }).click();
  const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
  const conversation = page.getByLabel('Conversation', { exact: true });
  const model = page.getByRole('combobox', { name: 'Model', exact: true });
  const effort = page.getByRole('combobox', { name: 'Thinking level', exact: true });
  const modelValue = JSON.stringify(['openai', 'fixture-text']);
  const send = page.getByRole('button', { name: 'Send prompt' });
  for (const body of ['A retained first turn', 'The original edit proof', 'A superseded later turn']) {
    await prompt.fill(body);
    await send.click();
    await expect(conversation.getByText(`Fixture reply: ${body}`, { exact: true })).toBeVisible();
  }
  const sourceId = app.agent.view.state!.sessionId;

  await model.selectOption(modelValue);
  await expect.poll(() => app.agent.view.state?.model?.id).toBe('fixture-text');
  await effort.selectOption('low');
  await expect.poll(() => app.agent.view.state?.thinkingLevel).toBe('low');

  const sidebar = page.getByRole('navigation', { name: 'Sessions' });
  const rows = sidebar.locator('.session-row');
  const original = sidebar.locator(`[data-session-path="${sourceId}"]`);
  await expect(original).toBeVisible();
  const count = await rows.count();
  await prompt.fill('Keep my unsent draft');

  async function edit(from: string, to: string) {
    const sent = conversation.getByRole('article', { name: 'You message' }).filter({ hasText: from });
    await sent.hover();
    await sent.getByRole('button', { name: 'Rewrite message' }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit your message' });
    await dialog.getByRole('textbox', { name: 'Replacement text' }).fill(to);
    await dialog.getByRole('button', { name: 'Save and send' }).click();
    return dialog;
  }

  const rejected = await edit('The original edit proof', 'fixture-reject-edit');
  await expect(rejected.getByRole('alert')).toHaveText('Fixture rejected the replacement.');
  await rejected.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(rows).toHaveCount(count);
  await expect(conversation.getByText('Fixture reply: A superseded later turn', { exact: true })).toBeVisible();

  for (const [from, to] of [['The original edit proof', 'The edited proof'], ['The edited proof', 'The final edit proof']]) {
    await edit(from, to);
    await expect(conversation.getByText(`Fixture reply: ${to}`, { exact: true })).toBeVisible();
    await expect(conversation.getByText('Fixture reply: A retained first turn', { exact: true })).toBeVisible();
    await expect(conversation.getByText('Fixture reply: A superseded later turn', { exact: true })).toHaveCount(0);
    await expect(conversation.getByText('Edited by you · branched copy', { exact: true })).toHaveCount(0);
    await expect(original).toHaveAttribute('aria-current', 'page');
    await expect(original).toContainText('A retained first turn');
    await expect(rows).toHaveCount(count);
    await expect(model).toHaveValue(modelValue);
    await expect(effort).toHaveValue('low');
    await expect(prompt).toHaveValue('Keep my unsent draft');
    expect(app.agent.view.state!.sessionId).toBe(sourceId);
  }
  const chain = app.metadata.get().sessionVersions?.[sourceId];
  expect(chain).toHaveLength(3);
  const { thread } = await fixture.codex.request<{ thread: { turns: unknown[] } }>('thread/read', { threadId: chain!.at(-1)! });
  expect(thread.turns.at(-1)).toMatchObject({ model: 'fixture-text', reasoningEffort: 'low' });
  const prior = await fixture.codex.request<{ thread: { turns: unknown[] } }>('thread/read', { threadId: sourceId });
  expect(prior.thread.turns).toHaveLength(3);

  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.getByRole('button', { name: 'Create chat', exact: true }).click();
  await page.reload();
  await original.click();
  await expect(conversation.getByText('Fixture reply: The final edit proof', { exact: true })).toBeVisible();
  await expect(model).toHaveValue(modelValue);
  await expect(effort).toHaveValue('low');
  await expect(prompt).toHaveValue('Keep my unsent draft');
});
