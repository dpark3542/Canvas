import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

async function withNotes(page: Page, body: (
  app: Awaited<ReturnType<typeof createCanvasServer>>,
  fixture: Awaited<ReturnType<typeof createFixture>>,
  first: string,
) => Promise<void>) {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const first = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    await body(app, fixture, first);
  } finally {
    await app.close();
    await fixture.close();
  }
}

const note = (page: Page) => page.getByRole('textbox', { name: 'Private notes' });
const optIn = (page: Page) => page.getByRole('switch', { name: 'Auto-polish notes', exact: true });
const openSettings = (page: Page) => page.getByRole('button', { name: 'Settings', exact: true }).click();
async function setPolish(page: Page, enabled: boolean) {
  await openSettings(page);
  await optIn(page).click();
  await expect(optIn(page)).toBeChecked({ checked: enabled });
  await optIn(page).press('Escape');
}
const undo = (page: Page) => page.getByRole('button', { name: 'Undo polish' });

test('note polishing is off by default, sends only the note, and supports undo', async ({ page }) => {
  await withNotes(page, async (app, fixture, first) => {
    const requests: unknown[] = [];
    const original = 'check the costs using `cost()` and $n^2$';
    const edited = 'Check the costs using `cost()` and $n^2$.';
    await page.route('**/api/notes/polish', async route => {
      requests.push(route.request().postDataJSON());
      await route.fulfill({ json: { text: edited } });
    });

    await openSettings(page);
    await expect(optIn(page)).not.toBeChecked();
    await optIn(page).press('Escape');
    await note(page).fill('an untouched local note');
    await page.waitForTimeout(1050); // Pass the debounce with no opt-in.
    expect(requests).toEqual([]);
    await setPolish(page, true);
    await expect.poll(() => app.metadata.get().notePolishEnabled).toBe(true);
    await note(page).fill(original);
    await expect(note(page)).toHaveValue(edited);
    expect(requests).toEqual([{ text: original }]);
    expect(JSON.stringify(fixture.requests)).not.toContain(original);
    await undo(page).click();
    await expect(note(page)).toHaveValue(original);

    await app.agent.open({ cwd: fixture.cwd });
    await expect(note(page)).toHaveValue('');
    await openSettings(page);
    await expect(optIn(page)).toBeChecked();
    await optIn(page).press('Escape');
    await app.agent.open({ path: first });
    await expect(note(page)).toHaveValue(original);

    await page.reload();
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    await expect(note(page)).toHaveValue(original);
    await openSettings(page);
    await expect(optIn(page)).toBeChecked();
    await optIn(page).press('Escape');
    await page.waitForTimeout(1050); // Neither undo nor reload requests a new polish.
    expect(requests).toEqual([{ text: original }]);
  });
});

test('stale or failed polish requests do not overwrite local notes', async ({ page }) => {
  await withNotes(page, async (app, fixture) => {
    const requests: unknown[] = [];
    let releaseOld: (() => void) | undefined;
    let releaseSwitch: (() => void) | undefined;
    await page.route('**/api/notes/polish', async route => {
      const { text } = route.request().postDataJSON();
      requests.push(text);
      if (text === 'old text' || text === 'first chat text') {
        await new Promise<void>(resolve => {
          if (text === 'old text') releaseOld = resolve;
          else releaseSwitch = resolve;
        });
        await route.fulfill({ json: { text: 'Stale result.' } }).catch(() => {});
      } else if (text === 'new text') {
        await route.fulfill({ status: 503, json: { error: 'Unavailable' } });
      } else throw new Error('Unexpected polish request');
    });

    await setPolish(page, true);
    await note(page).fill('old text');
    await expect.poll(() => requests).toEqual(['old text']);
    await note(page).fill('new text');
    releaseOld?.();
    await expect(page.getByText('Couldn’t polish your note. Your original text is unchanged.')).toBeVisible();
    await expect(note(page)).toHaveValue('new text');
    await expect(undo(page)).toHaveCount(0);

    await note(page).fill('first chat text');
    await expect.poll(() => requests).toEqual(['old text', 'new text', 'first chat text']);
    await app.agent.open({ cwd: fixture.cwd });
    await expect(note(page)).toHaveValue('');
    await setPolish(page, false);
    await note(page).fill('This belongs to a different chat');
    releaseSwitch?.();
    await expect(note(page)).toHaveValue('This belongs to a different chat');
    await expect.poll(() => app.metadata.get().notePolishEnabled).toBe(false);
  });
});
