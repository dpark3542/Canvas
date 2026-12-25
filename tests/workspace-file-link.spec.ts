import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';
import { newUnsortedChat } from './browser-helpers.ts';

test('assistant file references can open at the correct line in VS Code without accepting arbitrary schemes', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'file-link-ui'), dev: true, codex: fixture.codex });
  try {
    const session = fixture.codex.seedHistory(fixture.cwd, 1);
    await page.goto(`${app.url}/#${app.token}`);
    await page.locator(`[data-session-path="${session.id}"]`).click();
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill([
      '[Relative file](./hello.txt:6:3)',
      `[Absolute file](<${fixture.cwd.replaceAll('\\', '/')}/hello.txt:4>)`,
      '[Outside workspace](../other-workspace/hello.txt)',
      `[Outside folder](<${fixture.otherCwd.replaceAll('\\', '/')}/>)`,
      '[Parent folder](../)',
      `[codeforces-to-trace.user.js](${fixture.cwd.startsWith('/') ? '' : 'D:'}/Users/davinpark/codeforces-to-trace.user.js)`,
      '`[Literal code link](/not-a-link)`',
      '[Untrusted editor command](vscode://command/untrusted)',
      '[Web](https://example.com/file.ts)',
    ].join('\n\n'));
    await page.getByRole('button', { name: 'Send prompt' }).click();
    const assistant = page.getByRole('article', { name: 'Codex message' }).last();
    const base = `vscode://file${fixture.cwd.startsWith('/') ? '' : '/'}${fixture.cwd.replaceAll('\\', '/')}/hello.txt`;
    await expect(assistant.getByRole('link', { name: 'Relative file' })).toHaveAttribute('href', base + ':6:3');
    await expect(assistant.getByRole('link', { name: 'Absolute file' })).toHaveAttribute('href', base + ':4');
    await expect(assistant.getByRole('link', { name: 'Web' })).toHaveAttribute('href', 'https://example.com/file.ts');
    const outsideBase = `vscode://file${fixture.otherCwd.startsWith('/') ? '' : '/'}${fixture.otherCwd.replaceAll('\\', '/')}`;
    await expect(assistant.getByRole('link', { name: 'Outside workspace' })).toHaveAttribute('href', outsideBase + '/hello.txt');
    await expect(assistant.getByRole('link', { name: 'Outside folder' })).toHaveAttribute('href', outsideBase + '/');
    await expect(assistant.getByRole('link', { name: 'Parent folder' })).toHaveAttribute('href', outsideBase.slice(0, outsideBase.lastIndexOf('/') + 1));
    for (const message of [assistant, page.getByRole('article', { name: 'You message' }).last()]) {
      await expect(message.getByRole('link', { name: 'codeforces-to-trace.user.js', exact: true })).toHaveAttribute('href',
        `vscode://file${fixture.cwd.startsWith('/') ? '' : '/D:'}/Users/davinpark/codeforces-to-trace.user.js`);
      await expect(message.getByText('[Literal code link](/not-a-link)', { exact: true })).toBeVisible();
      await expect(message.getByRole('link', { name: /Literal code link|Untrusted editor command/ })).toHaveCount(0);
    }
    await page.reload();
    await expect(assistant.getByRole('link', { name: 'Outside workspace' })).toHaveAttribute('href', outsideBase + '/hello.txt');
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('work-log prose inherits the same local file link scope without embedding images', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, homeDirectory: fixture.cwd, dataDir: join(fixture.root, 'work-log-links'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    await newUnsortedChat(page);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('single-tool-live');
    await prompt.press('Enter');
    const work = page.locator('.work-log[data-work-state="working"]');
    await expect(work.locator('.live-work-preview')).toBeVisible();
    fixture.codex.addPlanProse('See [External plan file](../other-workspace/hello.txt). ![Plan illustration](../other-workspace/example.png)');
    fixture.releaseThoughts();
    await expect(work).toHaveCount(0);
    await page.getByRole('button', { name: /^Worked/ }).last().click();
    const log = page.locator('.work-log[data-work-state="worked"]').last();
    const outsideBase = `vscode://file${fixture.otherCwd.startsWith('/') ? '' : '/'}${fixture.otherCwd.replaceAll('\\', '/')}`;
    await expect(log.getByRole('link', { name: 'External plan file' })).toHaveAttribute('href', outsideBase + '/hello.txt');
    await expect(log.getByText('Plan illustration', { exact: false })).toBeVisible();
    await expect(log.locator('img')).toHaveCount(0);
  } finally {
    fixture.releaseThoughts();
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('the SSH alias is opt-in, updates existing links, and persists only in the browser', async ({ page, browser }, info) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'file-link-ui'), dev: true, codex: fixture.codex, supervisor: {
    token: 'a'.repeat(64), launchToken: 'b'.repeat(64), shutdown: () => {},
  } });
  try {
    const session = fixture.codex.seedHistory(fixture.cwd, 0);
    await app.agent.open({ path: session.path });
    await app.agent.rename(session.path, 'Parser cleanup');
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('Where does parsing begin?');
    await prompt.press('Enter');
    await expect(page.getByRole('article', { name: 'Codex message' })).toContainText('Where does parsing begin?');
    await prompt.fill('Parsing starts in [src/parser.ts](./src/parser.ts:42) at line 42. See [Source folder](./src/) and [Workspace](./). [External file](../external.ts:42) [External folder](../other-workspace/).');
    await prompt.press('Enter');
    const link = page.getByRole('article', { name: 'Codex message' }).last().getByRole('link', { name: 'src/parser.ts' });
    await expect(link).toHaveAttribute('href', /^vscode:\/\/file\//);
    const folder = page.getByRole('article', { name: 'Codex message' }).last().getByRole('link', { name: 'Source folder' });
    const workspace = page.getByRole('article', { name: 'Codex message' }).last().getByRole('link', { name: 'Workspace' });
    await expect(folder).toHaveAttribute('href', /^vscode:\/\/file\/.+\/src\/$/);
    await expect(workspace).toHaveAttribute('href', /^vscode:\/\/file\/.+\/$/);

    const gear = page.getByRole('button', { name: 'Settings', exact: true });
    await gear.click();
    const panel = page.getByRole('tabpanel', { name: 'General' });
    const field = panel.getByRole('textbox', { name: 'VS Code SSH host' });
    const row = panel.getByRole('button', { name: /^Edit VS Code SSH host:/ });
    await expect(row).toHaveText('VS Code SSH hostLocal');
    await expect(field).toHaveCount(0);
    await row.click();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('');
    await field.fill('ssh://devbox');
    await field.press('Enter');
    await expect(panel.getByRole('alert')).toContainText('Enter an SSH host alias');
    await expect(link).toHaveAttribute('href', /^vscode:\/\/file\//);
    await field.fill('devbox');
    await page.getByRole('dialog', { name: 'Settings' }).screenshot({ path: info.outputPath('canvas-vscode-ssh.png'), animations: 'disabled' });
    await field.press('Enter');
    await expect(row).toBeFocused();
    await expect(row).toHaveText('VS Code SSH hostdevbox');
    await expect(folder).toHaveAttribute('href', /^vscode:\/\/vscode-remote\/ssh-remote\+devbox\/.+\/src\/$/);
    await expect(workspace).toHaveAttribute('href', /^vscode:\/\/vscode-remote\/ssh-remote\+devbox\/.+\/$/);
    const externalFile = page.getByRole('article', { name: 'Codex message' }).last().getByRole('link', { name: 'External file' });
    const externalFolder = page.getByRole('article', { name: 'Codex message' }).last().getByRole('link', { name: 'External folder' });
    await expect(externalFile).toHaveAttribute('href', /^vscode:\/\/vscode-remote\/ssh-remote\+devbox\/.+\/external\.ts:42$/);
    await expect(externalFolder).toHaveAttribute('href', /^vscode:\/\/vscode-remote\/ssh-remote\+devbox\/.+\/other-workspace\/$/);

    await row.click();
    await expect(field).toBeFocused();
    await expect.poll(() => field.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, 6]);
    await field.fill('discard-this');
    await field.press('Escape');
    await expect(row).toBeFocused();
    await expect(row).toHaveText('VS Code SSH hostdevbox');
    await expect(link).toHaveAttribute('href', /^vscode:\/\/vscode-remote\/ssh-remote\+devbox\/.+\/src\/parser\.ts:42$/);
    await expect(page.getByRole('article', { name: 'You message' }).last().getByRole('link', { name: 'src/parser.ts' })).toHaveAttribute('href', /^vscode:\/\/vscode-remote\/ssh-remote\+devbox\//);

    await page.reload();
    await gear.click();
    await expect(row).toHaveText('VS Code SSH hostdevbox');
    await expect(link).toHaveAttribute('href', /^vscode:\/\/vscode-remote\/ssh-remote\+devbox\//);
    const other = await browser.newPage();
    try {
      await other.goto(`${app.url}/#${app.token}`);
      await other.getByRole('button', { name: 'Settings', exact: true }).click();
      await expect(other.getByRole('button', { name: 'Edit VS Code SSH host: Local' })).toBeVisible();
      await expect(other.getByRole('article', { name: 'Codex message' }).last().getByRole('link', { name: 'src/parser.ts' })).toHaveAttribute('href', /^vscode:\/\/file\//);
    } finally { await other.close(); }
    await row.click();
    await field.fill('discard-on-blur');
    await panel.getByRole('switch', { name: 'Auto polish notes', exact: true }).focus();
    await expect(row).toHaveText('VS Code SSH hostdevbox');
    await row.click();
    await field.fill('');
    await field.press('Enter');
    await expect(link).toHaveAttribute('href', /^vscode:\/\/file\//);
    await page.reload();
    await gear.click();
    await expect(row).toHaveText('VS Code SSH hostLocal');
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
