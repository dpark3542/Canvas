import { expect, test } from '@playwright/test';
import { createTopLevelFolder, newUnsortedChat } from './browser-helpers.ts';
import { basename, join, sep } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('New chat starts at home; moving it changes future turns without replacing the chat', async ({ page }) => {
  const fixture = await createFixture();
  const options = { port: 0, cwd: fixture.otherCwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex };
  let app = await createCanvasServer(options);
  try {
    await page.goto(`${app.url}/#${app.token}`);
    await createTopLevelFolder(page);
    const folder = page.getByRole('button', { name: 'New folder', exact: true }).last();
    await folder.click({ button: 'right' });
    const actions = page.getByRole('group', { name: 'Folder actions' });
    const directory = actions.getByRole('button', { name: /^Edit Working directory:/ });
    await expect(directory.locator('svg[aria-hidden=true]')).toBeVisible();
    await directory.click();
    const path = actions.getByRole('combobox', { name: 'Working directory' });
    await expect(path).toBeFocused();
    await expect(actions.locator('label svg[aria-hidden=true]')).toBeVisible();
    await expect(path).toHaveValue(fixture.cwd);
    await path.fill(join(fixture.root, 'missing'));
    await path.press('Enter');
    await expect(actions.getByRole('alert')).toContainText('does not exist');
    // Prefix matches only directories; arrows select a candidate without saving.
    await writeFile(join(fixture.root, 'other-file.txt'), '');
    await path.fill(join(fixture.root, 'other'));
    const list = actions.getByRole('listbox', { name: 'Matching directories' });
    await expect(list.getByRole('option')).toHaveText([basename(fixture.otherCwd)]);
    await path.press('ArrowDown');
    await expect(list.getByRole('option')).toHaveAttribute('aria-selected', 'true');
    await path.press('Enter');
    await expect(path).toHaveValue(fixture.otherCwd);
    await expect(path).toBeFocused();
    await expect(directory).toHaveCount(0);
    await path.press('Enter');
    await expect(path).toHaveCount(0);
    await expect(directory).toHaveAttribute('title', fixture.otherCwd);
    await expect(directory).toBeFocused();
    await directory.press('Escape');

    await expect(page.getByRole('complementary').getByRole('button', { name: 'New chat', exact: true })).toHaveCount(0);
    await newUnsortedChat(page);
    await expect.poll(() => app.agent.view.state?.sessionId).toBeTruthy();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const id = app.agent.view.state!.sessionId;
    expect(app.agent.view.cwd).toBe(fixture.cwd);
    await expect.poll(() => app.metadata.get().sessionGroups[id]).toBe('canvas.unsorted');

    const unsorted = page.getByRole('region', { name: 'Folder Unsorted' });
    const project = page.getByRole('region', { name: 'Folder New folder', exact: true });
    await unsorted.locator('[data-session-path]').dragTo(project.getByRole('button', { name: 'New folder', exact: true }));
    await expect.poll(() => app.agent.view.cwd).toBe(fixture.otherCwd);
    await expect(project.locator('[data-session-path]')).toHaveCount(1);
    expect(app.agent.view.state?.sessionId).toBe(id);
    expect(fixture.requests.find(request => request.method === 'thread/settings/update')?.params).toEqual({ threadId: id, cwd: fixture.otherCwd });

    const prompt = page.getByRole('textbox', { name: 'Prompt' });
    await prompt.fill('use-tool: Read from the new directory');
    await prompt.press('Enter');
    await expect(page.locator('.message.assistant')).toContainText('Read from the new directory');
    expect(fixture.requests.find(request => request.method === 'turn/start')?.params).toMatchObject({ threadId: id, cwd: fixture.otherCwd });

    expect(Object.values(app.agent.view.transcript.tools)).toEqual(expect.arrayContaining([expect.objectContaining({ args: expect.objectContaining({ cwd: fixture.otherCwd }) })]));

    // A different Canvas process reuses the same stable native thread, cwd and history.
    await app.close();
    app = await createCanvasServer(options);
    await page.goto(`${app.url}/#${app.token}`);
    await project.locator(`[data-session-path="${id}"]`).click();
    await expect(page.locator('.message.assistant')).toContainText('Read from the new directory');
    expect(app.agent.view.state?.sessionId).toBe(id);
    expect(app.agent.view.cwd).toBe(fixture.otherCwd);

    await project.locator('[data-session-path]').dragTo(unsorted.getByRole('button', { name: 'Unsorted', exact: true }));
    await expect.poll(() => app.agent.view.cwd).toBe(fixture.cwd);
    await expect(unsorted.locator('[data-session-path]')).toHaveCount(1);
    expect(app.agent.view.state?.sessionId).toBe(id);
    expect(fixture.requests.filter(request => request.method === 'thread/start')).toHaveLength(1);
  } finally { await app.close(); await fixture.close(); }
});

test('the first folder menu action starts a chat in that folder’s working directory', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.metadata.update(value => ({
      ...value, groups: [...value.groups, { id: 'project', name: 'Project', collapsed: true, cwd: fixture.otherCwd }],
    }));
    await page.goto(`${app.url}/#${app.token}`);
    const project = page.getByRole('button', { name: 'Project', exact: true });
    const actions = page.getByRole('group', { name: 'Folder actions' });
    await project.click({ button: 'right' });
    const first = actions.getByRole('button').first();
    await expect(first).toHaveAccessibleName('New chat');
    await expect(first).toBeFocused();
    await first.press('Enter');
    const folder = page.getByRole('region', { name: 'Folder Project' });
    await expect(folder.locator('[data-session-path]')).toHaveCount(1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(project).toHaveAttribute('aria-expanded', 'true');
    const sid = app.agent.view.state!.sessionId;
    expect(app.metadata.get().sessionGroups[sid]).toBe('project');
    expect(fixture.requests.find(request => request.method === 'thread/start')?.params).toMatchObject({ cwd: fixture.otherCwd });

    await page.getByRole('button', { name: 'Unsorted', exact: true }).click({ button: 'right' });
    await expect(actions.getByRole('button').first()).toHaveAccessibleName('New chat');
    await expect(actions.getByRole('button', { name: /^Edit Working directory:/ })).toHaveCount(0);
    await actions.getByRole('button').first().click();
    await expect.poll(() => app.agent.view.state?.sessionId).not.toBe(sid);
    expect(app.agent.view.cwd).toBe(fixture.cwd);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('folder autocomplete drills down and saves a home-relative choice by click', async ({ page }) => {
  const fixture = await createFixture();
  const project = join(fixture.cwd, 'Projects with spaces');
  const child = join(project, 'Trace');
  await mkdir(child, { recursive: true });
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.metadata.update(value => ({
      ...value, groups: [...value.groups, { id: 'research', name: 'Research', collapsed: false }],
    }));
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('button', { name: 'Research', exact: true }).click({ button: 'right' });
    const actions = page.getByRole('group', { name: 'Folder actions' });
    const directory = actions.getByRole('button', { name: /^Edit Working directory:/ });
    await directory.click();
    const path = actions.getByRole('combobox', { name: 'Working directory' });
    const choices = actions.getByRole('listbox', { name: 'Matching directories' });
    await path.fill('~/pro');
    await choices.getByRole('option', { name: 'Projects with spaces' }).click();
    await expect(path).toHaveValue('~/Projects with spaces');
    await path.press('End');
    await path.pressSequentially('/Tr');
    await choices.getByRole('option', { name: 'Trace', exact: true }).click();
    await expect(path).toHaveValue('~/Projects with spaces/Trace');
    await path.press('Enter');
    await expect(directory).toHaveAttribute('title', child);
    expect(app.metadata.get().groups.find(folder => folder.id === 'research')?.cwd?.split(sep).at(-1)).toBe('Trace');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});
