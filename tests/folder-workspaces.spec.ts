import { expect, test } from '@playwright/test';
import { createTopLevelFolder, newUnsortedChat } from './browser-helpers.ts';
import { basename, join, sep } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('New chat starts at home; moving it keeps its directory and history', async ({ page }) => {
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
    // Prefix matches only directories; Enter immediately saves the highlighted candidate.
    await writeFile(join(fixture.root, 'other-file.txt'), '');
    await path.fill(join(fixture.root, 'other'));
    const list = actions.getByRole('listbox', { name: 'Matching directories' });
    await expect(list.getByRole('option')).toHaveText([basename(fixture.otherCwd)]);
    await path.press('ArrowDown');
    await expect(list.getByRole('option')).toHaveAttribute('aria-selected', 'true');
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
    await expect(project.locator('[data-session-path]')).toHaveCount(1);
    expect(app.agent.view.state?.sessionId).toBe(id);
    expect(fixture.requests.some(request => request.method === 'thread/settings/update')).toBe(false);

    const prompt = page.getByRole('textbox', { name: 'Prompt' });
    await prompt.fill('use-tool: Read from the original directory');
    await prompt.press('Enter');
    await expect(page.locator('.message.assistant')).toContainText('Read from the original directory');
    expect(fixture.requests.find(request => request.method === 'turn/start')?.params).toMatchObject({ threadId: id });
    expect(fixture.requests.find(request => request.method === 'turn/start')?.params).not.toHaveProperty('cwd');

    expect(Object.values(app.agent.view.transcript.tools)).toEqual(expect.arrayContaining([expect.objectContaining({ args: expect.objectContaining({ cwd: fixture.cwd }) })]));

    // A different Canvas process reuses the same stable native thread, cwd and history.
    await app.close();
    app = await createCanvasServer(options);
    await page.goto(`${app.url}/#${app.token}`);
    await project.locator(`[data-session-path="${id}"]`).click();
    await expect(page.locator('.message.assistant')).toContainText('Read from the original directory');
    expect(app.agent.view.state?.sessionId).toBe(id);
    expect(app.agent.view.cwd).toBe(fixture.cwd);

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

test('folder autocomplete immediately saves a home-relative choice by click', async ({ page }) => {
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
    await expect(directory).toHaveAttribute('title', project);
    await expect(path).toHaveCount(0);
    await directory.click();
    await path.fill('~/Projects with spaces/Tr');
    await choices.getByRole('option', { name: 'Trace', exact: true }).click();
    await expect(directory).toHaveAttribute('title', child);
    expect(app.metadata.get().groups.find(folder => folder.id === 'research')?.cwd?.split(sep).at(-1)).toBe('Trace');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('renaming an empty chat keeps it in the sidebar after creating another and restarting', async ({ page }) => {
  const fixture = await createFixture();
  fixture.codex.omitEmptyThreadsFromList = true;
  const options = { port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex };
  let app = await createCanvasServer(options);
  try {
    await page.goto(`${app.url}/#${app.token}`);
    await newUnsortedChat(page);
    await page.getByRole('button', { name: /^Rename session:/ }).click();
    const name = page.getByRole('textbox', { name: 'Session name' });
    await name.fill('First chat');
    await name.press('Enter');
    await expect(name).toHaveCount(0);
    const firstId = app.agent.view.state!.sessionId;
    const first = page.locator(`[data-session-path="${firstId}"]`);
    await newUnsortedChat(page);
    await expect.poll(() => app.agent.view.state?.sessionId).not.toBe(firstId);
    await expect(first).toHaveText(/First chat/);

    await app.close();
    app = await createCanvasServer(options);
    await page.goto(`${app.url}/#${app.token}`);
    await expect(first).toHaveText(/First chat/);
    await first.click();
    await expect.poll(() => app.agent.view.state?.sessionId).toBe(firstId);
    expect(fixture.requests.filter(request => request.method === 'turn/start')).toHaveLength(0);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('dragging a subtree under a parent inherits its directory, and later changes apply only to new chats', async ({ page }) => {
  const fixture = await createFixture();
  const changed = join(fixture.cwd, 'changed');
  await mkdir(changed);
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await app.metadata.update(m => ({ ...m, groups: [
      ...m.groups,
      { id: 'child', name: 'Child', collapsed: false, cwd: fixture.otherCwd },
      { id: 'grandchild', name: 'Grandchild', collapsed: false, parentId: 'child' },
      { id: 'parent', name: 'Parent', collapsed: false, cwd: fixture.cwd },
    ] }));
    const old = (await app.agent.open({ folderId: 'grandchild' })).state!.sessionId;
    await page.goto(`${app.url}/#${app.token}`);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const menu = page.getByRole('group', { name: 'Folder actions' });
    const cwdRow = menu.getByRole('button', { name: /^Edit Working directory:/ });
    await button('Child').dragTo(button('Parent'));
    await expect(page.locator('[data-folder-id="parent"] [data-folder-id="child"] [data-folder-id="grandchild"]')).toBeVisible();
    await expect.poll(() => app.metadata.get().groups.find(f => f.id === 'grandchild')?.cwd).toBe(fixture.cwd);
    expect(app.agent.view.cwd).toBe(fixture.otherCwd);
    await button('Grandchild').click({ button: 'right' });
    await expect(cwdRow).toHaveAttribute('title', fixture.cwd);
    await expect(cwdRow).toBeDisabled();
    await page.keyboard.press('Escape');

    await button('Parent').click({ button: 'right' });
    await cwdRow.click();
    const field = menu.getByRole('combobox', { name: 'Working directory' });
    await field.fill('~/changed');
    await field.press('Enter');
    await expect(cwdRow).toHaveAttribute('title', changed);
    await page.keyboard.press('Escape');
    await expect.poll(() => app.metadata.get().groups.filter(f => ['parent', 'child', 'grandchild'].includes(f.id)).map(f => f.cwd)).toEqual([changed, changed, changed]);
    expect(app.agent.view.cwd).toBe(fixture.otherCwd);

    await button('Grandchild').click({ button: 'right' });
    await expect(cwdRow).toHaveAttribute('title', changed);
    await menu.getByRole('button', { name: 'New chat' }).click();
    await expect.poll(() => app.agent.view.state?.sessionId).not.toBe(old);
    expect(app.agent.view.cwd).toBe(changed);
    await page.reload();
    await page.locator(`[data-session-path="${old}"]`).click();
    await expect.poll(() => app.agent.view.state?.sessionId).toBe(old);
    expect(app.agent.view.cwd).toBe(fixture.otherCwd);
  } finally { await app.close(); await fixture.close(); }
});
