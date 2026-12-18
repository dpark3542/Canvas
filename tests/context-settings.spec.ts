import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('sidebar gear pauses Context without losing entries, and edits retain rule identity', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
    const guardrail = { id: 'guardrail-1', kind: 'guardrail' as const, text: 'Do not execute commands.' };
    await app.metadata.update(metadata => ({ ...metadata, sessionContexts: { ...metadata.sessionContexts, [id]: [guardrail] } }));
    await page.goto(`${app.url}/#${app.token}`);
    const gear = page.getByRole('button', { name: 'Settings', exact: true });
    const toggle = page.getByRole('switch', { name: 'Context', exact: true });
    await expect(gear).toBeVisible();
    await gear.click();
    const polish = page.getByRole('switch', { name: 'Auto polish notes', exact: true });
    await expect(toggle).not.toBeChecked();
    await expect(polish).not.toBeChecked();
    await toggle.press('Escape');
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Assume I keep Context off.');
    await page.getByRole('button', { name: 'Send prompt', exact: true }).click();
    await expect(page.getByText('Fixture reply: Assume I keep Context off.', { exact: true })).toBeVisible();
    expect(fixture.codex.backgroundRequests).toEqual([]);
    expect(fixture.codex.contextInjections).toEqual([]);
    await gear.click();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect.poll(() => app.metadata.get().contextEnabled).toBe(true);
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect.poll(() => app.metadata.get().contextEnabled).toBe(false);
    await toggle.press('Escape');
    await expect(toggle).toBeHidden();
    await expect(gear).toBeFocused();

    await page.reload();
    await gear.click();
    await expect(toggle).not.toBeChecked();
    await toggle.press('Escape');
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const pane = page.getByRole('complementary', { name: 'Conversation details' });
    const section = pane.locator('[data-detail-kind="context"]');
    await expect(section).toHaveCount(0);
    await expect(pane.getByText('Notes', { exact: true })).toBeVisible();
    await expect(pane.getByText('Bookmarks', { exact: true })).toBeVisible();
    expect(app.metadata.get().sessionContexts[id]).toEqual([guardrail]);

    await gear.click();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect.poll(() => app.metadata.get().contextEnabled).toBe(true);
    await toggle.press('Escape');
    await expect(section).toHaveJSProperty('open', false);
    await section.locator('summary').click();
    await expect(pane.getByText(guardrail.text, { exact: true })).toBeVisible();
    await pane.getByRole('button', { name: `Edit context: ${guardrail.text}`, exact: true }).click();
    const editor = pane.getByRole('textbox', { name: 'Context text' });
    await expect(editor).toBeFocused();
    const replacement = 'Do not execute commands.Asio.';
    await editor.fill(replacement);
    await editor.press('Enter');
    await expect(pane.getByText(replacement, { exact: true })).toBeVisible();
    expect(app.metadata.get().sessionContexts[id]).toEqual([{ ...guardrail, text: replacement }]);
    await pane.getByRole('button', { name: `Remove context: ${replacement}`, exact: true }).click();
    await expect(pane.getByText(replacement, { exact: true })).toHaveCount(0);
    expect(app.metadata.get().sessionContexts[id]).toEqual([]);
  } finally {
    await app.close();
    await fixture.close();
  }
});
