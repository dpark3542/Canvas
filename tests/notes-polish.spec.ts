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
const optIn = (page: Page) => page.getByRole('switch', { name: 'Auto polish notes', exact: true });
const openSettings = (page: Page) => page.getByRole('button', { name: 'Settings', exact: true }).click();
async function setPolish(page: Page, enabled: boolean) {
  await openSettings(page);
  await optIn(page).click();
  await expect(optIn(page)).toBeChecked({ checked: enabled });
  await optIn(page).press('Escape');
}
const undo = (page: Page) => page.getByRole('button', { name: 'Undo polish' });
const saved = (page: Page) => page.getByRole('list', { name: 'Saved notes' });
const submit = (page: Page) => page.getByRole('button', { name: 'Add note' }).click();

test('only submitted notes are polished, with explicit opt-in and undo', async ({ page }) => {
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
    await submit(page);
    await expect(saved(page)).toContainText('an untouched local note');
    expect(requests).toEqual([]);
    await setPolish(page, true);
    await expect.poll(() => app.metadata.get().notePolishEnabled).toBe(true);
    await note(page).fill(original);
    await page.waitForTimeout(1050); // A draft must never auto-polish, even while enabled.
    expect(requests).toEqual([]);
    await submit(page);
    await expect(saved(page)).toContainText('Check the costs using');
    await expect(saved(page).locator('.katex')).toBeVisible();
    await expect.poll(() => page.evaluate(id => JSON.parse(localStorage.getItem(`canvas.notes.list.${id}`) ?? '[]').at(-1)?.text, first)).toBe(edited);
    await expect(note(page)).toHaveValue('');
    expect(requests).toEqual([{ text: original }]);
    expect(JSON.stringify(fixture.requests)).not.toContain(original);

    await app.agent.open({ cwd: fixture.cwd });
    await expect(saved(page)).toHaveCount(0);
    await app.agent.open({ path: first });
    await expect(saved(page)).toContainText('Check the costs using');
    await expect(saved(page).locator('.katex')).toBeVisible();
    await expect.poll(() => page.evaluate(id => JSON.parse(localStorage.getItem(`canvas.notes.list.${id}`) ?? '[]').at(-1)?.text, first)).toBe(edited);
    await page.reload();
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    await expect(saved(page)).toContainText('Check the costs using');
    await expect(saved(page).locator('.katex')).toBeVisible();
    await expect.poll(() => page.evaluate(id => JSON.parse(localStorage.getItem(`canvas.notes.list.${id}`) ?? '[]').at(-1)?.text, first)).toBe(edited);
    await undo(page).click();
    await expect(saved(page)).toContainText('check the costs using');
    await expect.poll(() => page.evaluate(id => JSON.parse(localStorage.getItem(`canvas.notes.list.${id}`) ?? '[]').at(-1)?.text, first)).toBe(original);
    expect(requests).toEqual([{ text: original }]); // Switching, reload, and undo do not start another request.
  });
});

test('a late polish preserves notes submitted in another tab or chat', async ({ page }) => {
  await withNotes(page, async (app, fixture, first) => {
    const requests: string[] = [];
    const releases = new Map<string, () => void>();
    await page.context().route('**/api/notes/polish', async route => {
      const { text } = route.request().postDataJSON();
      requests.push(text);
      if (text === 'earlier note' || text === 'first chat note') {
        await new Promise<void>(resolve => releases.set(text, resolve));
        await route.fulfill({ json: { text: text === 'earlier note' ? 'Earlier note.' : 'Stale result.' } }).catch(() => {});
      } else if (text === 'later note') {
        await route.fulfill({ status: 503, json: { error: 'Unavailable' } });
      } else throw new Error('Unexpected polish request');
    });

    await setPolish(page, true);
    await note(page).fill('earlier note');
    await submit(page);
    await expect.poll(() => releases.has('earlier note')).toBe(true);
    const second = await page.context().newPage();
    try {
      await second.goto(page.url());
      await second.getByRole('button', { name: 'Open conversation details' }).click();
      await note(second).fill('later note');
      await submit(second);
      await expect(second.getByText('Couldn’t polish your note.', { exact: true })).toBeVisible();
      await expect(saved(page).getByRole('listitem').nth(1)).toContainText('later note');
      releases.get('earlier note')?.();
      await expect(saved(second).getByRole('listitem').first()).toContainText('Earlier note.');
      await expect(saved(second).getByRole('listitem').nth(1)).toContainText('later note');
    } finally { await second.close(); }

    await note(page).fill('first chat note');
    await submit(page);
    await expect.poll(() => releases.has('first chat note')).toBe(true);
    await app.agent.open({ cwd: fixture.cwd });
    await expect(saved(page)).toHaveCount(0);
    await note(page).fill('Draft belongs to a different chat');
    releases.get('first chat note')?.();
    await expect(note(page)).toHaveValue('Draft belongs to a different chat');
    await app.agent.open({ path: first });
    await expect(saved(page).getByRole('listitem').last()).toContainText('first chat note');
    expect(requests).toEqual(['earlier note', 'later note', 'first chat note']);
  });
});

test('deleting a note during polish does not restore it', async ({ page }) => {
  await withNotes(page, async (_app, _fixture, first) => {
    let release: (() => void) | undefined;
    await page.route('**/api/notes/polish', async route => {
      await new Promise<void>(resolve => { release = resolve; });
      await route.fulfill({ json: { text: 'Stale polished note.' } }).catch(() => {});
    });
    await setPolish(page, true);
    await note(page).fill('note to delete');
    await submit(page);
    await expect.poll(() => Boolean(release)).toBe(true);
    try {
      await saved(page).getByRole('button', { name: 'Delete note' }).click();
      await expect(saved(page)).toHaveCount(0);
    } finally { release?.(); }
    expect(await page.evaluate(id => localStorage.getItem(`canvas.notes.list.${id}`), first)).toBe('[]');
  });
});

test('auto-polish saves note text rather than a nested JSON envelope or literal newline', async ({ page }) => {
  await withNotes(page, async (app, fixture, first) => {
    await setPolish(page, true);
    await expect.poll(() => app.metadata.get().notePolishEnabled).toBe(true);
    const original = '- one thought\n- another thought';
    const expected = '- One thought.\n- Another thought.';
    fixture.codex.backgroundTransform = () => ({ text: JSON.stringify({ notes: expected.replace('\n', '\\n') }) });
    await note(page).fill(original);
    await submit(page);
    await expect(undo(page)).toBeVisible();
    await expect(saved(page).locator('.private-note-text li')).toHaveText(['One thought.', 'Another thought.']);
    await expect.poll(() => page.evaluate(id => JSON.parse(localStorage.getItem('canvas.notes.list.' + id) ?? '[]')[0]?.text, first)).toBe(expected);
    await undo(page).click();
    await expect(saved(page).locator('.private-note-text li')).toHaveText(['one thought', 'another thought']);
  });
});

test('reopens previously polished wrapper text without rewriting manually entered JSON', async ({ page }) => {
  await withNotes(page, async (_app, _fixture, first) => {
    await page.evaluate(id => localStorage.setItem('canvas.notes.list.' + id, JSON.stringify([
      { id: 'bad-wrapper', text: '{"notes":"- First.\\n- Second."}', original: '- first\n- second' },
      { id: 'malformed-wrapper', text: '{“notes”:“My other note”.}', original: 'my other note' },
      { id: 'manual', text: '{"notes":"Example payload"}' },
    ])), first);
    await page.reload();
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    await expect(saved(page).locator('.private-note-text li')).toHaveText(['First.', 'Second.']);
    await expect(saved(page).locator('.private-note-text').nth(1)).toHaveText('my other note');
    await expect(saved(page).locator('.private-note-text').nth(2)).toContainText('{"notes":"Example payload"}');
  });
});
