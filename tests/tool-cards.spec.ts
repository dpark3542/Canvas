import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';
import { mixedQuotedSearch, decodedSearch, searchPattern } from './shell-quoting-fixture.ts';
import { pythonHeredocCommand, partialPythonHeredocCommand } from './fake-codex.ts';

test('Rust, C++ and Java icons load at the native tool size in single and split calls', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'compiler-icons'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('compiler-tool-icons');
    await prompt.press('Enter');
    await expect(page.getByText('Fixture compiler commands complete.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const rust = page.locator('.codex-tool-row > summary [data-tool-icon="rust"] img');
    const cpp = page.locator('.codex-tool-row > summary [data-tool-icon="cpp"] img');
    const java = page.locator('.codex-tool-row > summary [data-tool-icon="java"] img');
    for (const icons of [rust, cpp, java]) {
      await expect(icons).toHaveCount(2);
      await expect.poll(() => icons.evaluateAll(nodes => nodes.every(node => {
        const image = node as HTMLImageElement;
        const { width, height } = image.getBoundingClientRect();
        return image.complete && image.naturalWidth > 0 && width === 16 && height === 16;
      }))).toBe(true);
    }
    const javaRows = page.locator('.codex-tool-row > summary').filter({ has: page.locator('[data-tool-icon="java"]') });
    await expect(javaRows.locator('.tool-headline')).toHaveText(['Compiled Main.java', 'Ran Main']);
    await javaRows.nth(1).click();
    const javaOverlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    await expect(javaOverlay.locator('.tool-arguments')).toHaveText('java -cp out Main');
    await expect(javaOverlay.getByRole('region', { name: 'Command output' })).toHaveText('Hello');
    await page.keyboard.press('Escape');
    const group = page.locator('.codex-tool-row.tool-block-grouped > summary');
    await expect(group.locator('.tool-group-row .tool-headline')).toHaveText(['Ran Rust tests', 'Compiled main.cpp', 'Searched for TODO']);
    expect(await group.locator('.tool-group-row [data-tool-icon]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-tool-icon')))).toEqual(['rust', 'cpp', 'search']);
    await group.locator('.tool-group-brace').click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    await expect(overlay.locator('.tool-command-step')).toHaveCount(3);
    await expect(overlay.locator('.tool-command-step .tool-arguments')).toHaveText(['cargo test | tail', 'clang++ main.cpp | head', 'rg TODO src | head']);
    await overlay.getByRole('button', { name: 'Raw', exact: true }).click();
    await expect(overlay.locator('.tool-arguments')).toHaveText('cargo test | tail; clang++ main.cpp | head; rg TODO src | head');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('inline Python is recognized in native escaped shell commands and within split calls', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'inline-python'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('python-inline-tool-overlay');
    await prompt.press('Enter');
    await expect(page.getByText('Fixture inline Python complete.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const single = page.locator('.codex-tool-row:not(.tool-block-grouped) > summary').filter({ has: page.locator('[data-tool-icon="python"]') });
    await expect(single).toHaveCount(1);
    await expect(single.locator('.tool-headline')).toHaveText('Ran Python');
    await single.click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    await expect(overlay.locator('pre[data-language="python"]')).toHaveJSProperty('textContent', 'print("hi")');
    await overlay.getByRole('button', { name: 'Raw', exact: true }).click();
    await expect(overlay.locator('.tool-arguments')).toHaveJSProperty('textContent', "/bin/zsh -lc 'python -c '\"'\"'print(\"hi\")'\"'\"''");
    await page.keyboard.press('Escape');
    const group = page.locator('.codex-tool-row.tool-block-grouped > summary');
    await expect(group.locator('.tool-group-row [data-tool-icon]')).toHaveCount(3);
    expect(await group.locator('.tool-group-row [data-tool-icon]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-tool-icon')))).toEqual(['file', 'python', 'search']);
    await group.locator('.tool-group-row').nth(1).click();
    await expect(overlay.locator('pre[data-language="python"]')).toHaveJSProperty('textContent', 'x = 2\nprint(x)');
    await expect(overlay.getByRole('region', { name: 'Command output' })).toHaveJSProperty('textContent', 'readme\n2\nsrc/app.ts:TODO\n');
    await expect(overlay.locator('pre[data-language="python"] code span[style]')).not.toHaveCount(0);
    await overlay.getByRole('button', { name: 'Raw', exact: true }).click();
    await expect(overlay.locator('.tool-arguments')).toHaveJSProperty('textContent', "cat README.md; python -c 'x=2;print(x)'; rg TODO src | head -n 4");
    await overlay.getByRole('button', { name: 'Formatted', exact: true }).click();
    await expect(overlay.locator('pre[data-language="python"]')).toHaveJSProperty('textContent', 'x = 2\nprint(x)');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('native Python heredocs always show a Python headline, but format only available literal source', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'heredoc-python'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('python-heredoc-tool-overlay');
    await prompt.press('Enter');
    await expect(page.getByText('Fixture Python heredocs complete.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const rows = page.locator('.codex-tool-row > summary').filter({ has: page.locator('[data-tool-icon="python"]') });
    await expect(rows.locator('.tool-headline')).toHaveText(['Ran Python', 'Ran Python']);
    await rows.first().click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    await expect(overlay.locator('pre[data-language="python"]')).toHaveJSProperty('textContent', "import json, urllib.request, sqlite3, datetime\n\nbase = 'https://codeforces.com/api/'\n\n\ndef get(q):\n    with urllib.request.urlopen(base + q) as response:\n        return json.load(response)");
    await overlay.getByRole('button', { name: 'Raw', exact: true }).click();
    await expect(overlay.locator('.tool-arguments')).toHaveJSProperty('textContent', pythonHeredocCommand);
    await page.keyboard.press('Escape');
    await rows.nth(1).click();
    await expect(overlay.locator('pre[data-language="python"]')).toHaveCount(0);
    await expect(overlay.locator('.tool-arguments')).toHaveJSProperty('textContent', partialPythonHeredocCommand);
    await overlay.getByRole('button', { name: 'Raw', exact: true }).click();
    await expect(overlay.locator('.tool-arguments')).toHaveJSProperty('textContent', partialPythonHeredocCommand);
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('an unavailable Python formatter preserves input and retries on the next formatted view', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'python-fallback'), dev: true, codex: fixture.codex });
  try {
    let wasmRequests = 0;
    await page.route('**/ruff_wasm_bg.wasm*', async route => {
      if (new URL(route.request().url()).searchParams.has('url')) return route.continue();
      ++wasmRequests;
      await route.abort();
    });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('python-inline-tool-overlay');
    await prompt.press('Enter');
    await expect(page.getByText('Fixture inline Python complete.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    expect(wasmRequests).toBe(0);
    await page.locator('.codex-tool-row.tool-block-grouped > summary').click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    await expect.poll(() => wasmRequests).toBe(1);
    await expect(overlay.locator('pre[data-language="python"]')).toHaveJSProperty('textContent', 'x=2;print(x)');
    await overlay.getByRole('button', { name: 'Raw', exact: true }).click();
    await expect(overlay.locator('.tool-arguments')).toHaveJSProperty('textContent', "cat README.md; python -c 'x=2;print(x)'; rg TODO src | head -n 4");
    await page.unroute('**/ruff_wasm_bg.wasm*');
    await overlay.getByRole('button', { name: 'Formatted', exact: true }).click();
    await expect(overlay.locator('pre[data-language="python"]')).toHaveJSProperty('textContent', 'x = 2\nprint(x)');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('a shell tool discloses its command, output, and copy controls without a status badge', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'tool-cards'), dev: true, codex: fixture.codex });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText(text: string) { document.body.dataset.copiedToolText = text; return Promise.resolve(); }
      } });
    });
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('use-tool');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    await expect(page.getByText('Fixture reply: use-tool')).toBeVisible();
    await page.getByTitle('Show activity').click();

    const row = page.locator('details.codex-tool-row').filter({ hasText: 'read hello.txt' });
    const shell = row.locator('.tool-detail-card');
    await expect(shell).toBeHidden();
    await row.locator(':scope > summary').focus();
    await page.keyboard.press('Enter');
    await expect(shell).toBeVisible();
    await expect(shell.locator('.tool-arguments')).toHaveText('read hello.txt');
    await expect(shell.getByRole('region', { name: 'Command output' })).toHaveText('fixture tool output');
    await expect(shell.getByText('Success', { exact: true })).toHaveCount(0);

    await shell.getByRole('button', { name: 'Copy command', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-tool-text', 'read hello.txt');
    await shell.getByRole('button', { name: 'Copy command output' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-tool-text', 'fixture tool output\n');
    await page.getByRole('button', { name: 'Close expanded view' }).click();
    await expect(shell).toBeHidden();
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});

test('expanded shell output wraps long tokens without widening the card', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 780 });
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'tool-wrap'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill('long-shell-output');
    await page.getByRole('button', { name: 'Send prompt' }).click();
    await expect(page.getByText('Fixture reply: long-shell-output')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const row = page.locator('details.codex-tool-row').filter({ hasText: 'print long log' });
    await row.locator(':scope > summary').click();
    const output = row.getByRole('region', { name: 'Command output' });
    await expect(output.locator('pre')).toHaveCSS('white-space', 'pre-wrap');
    expect(await output.textContent()).toBe('first line\n    indented: TOKEN' + 'x'.repeat(1400) + '\nlast line\n');
    const size = await output.evaluate(node => ({
      viewportWidth: node.clientWidth, textWidth: node.scrollWidth,
      viewportHeight: node.clientHeight, textHeight: node.scrollHeight,
    }));
    expect(size.textWidth).toBeLessThanOrEqual(size.viewportWidth + 1);
    expect(size.textHeight).toBeLessThanOrEqual(size.viewportHeight + 1);
  } finally {
    await app.close();
    await fixture.close();
  }
});

test('shell, search, and MCP share one tool detail layout without losing payloads', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'tool-parity'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('tool-card-parity');
    await prompt.press('Enter');
    await expect(page.getByText('All fixture tools completed.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const rows = page.locator('.work-log-details');
    await expect(rows.locator('.tool-cluster')).toHaveCount(0);
    await expect(rows.locator(':scope > .activity-item')).toHaveCount(3);
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    for (const [name, input, expectedOutput] of [
      ['Checked Git status', 'Command', 'Shell result'],
      ['Example search', 'Arguments', 'Search result'],
      ['Lookup', 'Arguments', 'MCP result'],
    ]) {
      const row = page.locator('.codex-tool-row > summary').filter({ hasText: name });
      await row.click();
      const card = overlay.locator('.tool-detail-card');
      await expect(card.locator('.tool-section-label')).toHaveText([input, 'Output']);
      await expect(card.getByRole('region')).toContainText(expectedOutput);
      await expect(card.getByText('Result details', { exact: true })).toHaveCount(0);
      await expect(card.getByText('Success', { exact: true })).toHaveCount(0);
      await expect(overlay.locator(':scope > summary > .tool-symbol')).toHaveCount(1);
      await expect(overlay.getByRole('button', { name: 'Formatted' })).toHaveAttribute('aria-pressed', 'true');
      if (name === 'Lookup') {
        await expect(card.getByRole('button', { name: 'Copy arguments' })).toBeVisible();
        await expect(card.getByRole('button', { name: 'Copy output' })).toBeVisible();
        await overlay.getByRole('button', { name: 'Raw', exact: true }).click();
        const rawResult = await card.getByRole('region', { name: 'Tool output' }).textContent();
        expect(JSON.parse(rawResult!)).toEqual({ content: [{ type: 'text', text: 'MCP result' }] });
      }
      await overlay.getByRole('button', { name: 'Close expanded view' }).click();
      await expect(overlay).toHaveCount(0);
    }
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('native file edits show a unified diff per file without duplicating the raw record', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'file-diff'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('file-diff-card');
    await prompt.press('Enter');
    await expect(page.getByText('Fixture edits complete.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    await page.locator('.codex-tool-row > summary').filter({ hasText: 'Edited' }).click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    const diff = overlay.getByRole('region', { name: 'File changes' });
    await expect(diff.locator('.tool-file-path')).toHaveText(['src/diagram.ts', 'docs/new.md', 'docs/old.md']);
    await expect(diff.locator('[data-diff-line="added"]')).toHaveText(['+export const radius = 8;', '+# New document']);
    await expect(diff.locator('[data-diff-line="removed"]')).toHaveText(['-export const radius = 6;', '-# Old document']);
    await expect(diff.locator('[data-diff-line="meta"]')).toHaveText('@@ -1,2 +1,2 @@');
    await expect(diff.locator('pre').first()).toHaveCSS('overflow-y', 'visible');
    await expect(overlay.getByText('Arguments', { exact: true })).toHaveCount(0);
    await expect(overlay.getByText('Result details', { exact: true })).toHaveCount(0);
    await expect(diff.getByRole('button', { name: 'Copy diff for src/diagram.ts' })).toBeVisible();
    await overlay.getByRole('button', { name: 'Raw', exact: true }).click();
    await expect(diff).toHaveCount(0);
    await expect(overlay.locator('.tool-arguments')).toContainText('src/diagram.ts');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('compound shell input has one focus target and timer, and Raw copies native input and output', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'tool-group'), dev: true, codex: fixture.codex });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText(text: string) { document.body.dataset.copiedToolText = text; return Promise.resolve(); },
      } });
    });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('grouped-shell-card');
    await prompt.press('Enter');
    await expect(page.getByText('Fixture shell group complete.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const group = page.locator('.codex-tool-row > summary').filter({ has: page.locator('.tool-group-stack') });
    const steps = group.locator('.tool-group-row');
    await expect(group).toHaveCount(1);
    await expect(steps.locator('.tool-headline')).toHaveText(['Searched for TODO', 'Read README.md', 'Read package.json']);
    await expect(group.locator('[data-tool-duration]:visible')).toHaveCount(1);
    await expect(steps.locator('[data-tool-duration]')).toHaveCount(0);
    await expect(group.locator('.tool-group-brace')).toBeVisible();
    const timing = await group.locator('.tool-group-layout').evaluate(node => {
      const rect = (selector: string) => node.querySelector(selector)!.getBoundingClientRect();
      const stack = rect('.tool-group-stack'), bracket = rect('.tool-group-brace'), duration = rect('[data-tool-duration]');
      return { right: bracket.left >= stack.right, center: Math.abs(bracket.top + bracket.height / 2 - duration.top - duration.height / 2) };
    });
    expect(timing.right).toBe(true);
    expect(timing.center).toBeLessThan(1);
    await expect(group).toHaveCSS('border-top-width', '0px');
    await expect(group).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const regular = page.locator('.codex-tool-row > summary').filter({ hasText: 'config.ts' });
    const geometry = async () => {
      const bounds = await steps.evaluateAll(nodes => nodes.map(node => {
        const { x, y, height } = node.getBoundingClientRect();
        return { x, y, height };
      }));
      const single = await regular.boundingBox();
      return !!single && bounds.every((rect, index) => {
        const nextY = bounds[index + 1]?.y ?? single.y;
        return Math.abs(rect.x - single.x) < 1 && Math.abs(rect.height - single.height) < 1 &&
          Math.abs(nextY - rect.y - rect.height - 6) < 1;
      });
    };
    await expect.poll(geometry).toBe(true);
    await expect(steps.nth(1)).toHaveCSS('border-top-width', '0px');
    await expect(group.getByRole('button', { name: 'Raw' })).toBeHidden();
    await group.locator('.tool-group-brace').click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    const formatted = overlay.getByRole('button', { name: 'Formatted' });
    const raw = overlay.getByRole('button', { name: 'Raw', exact: true });
    await expect(formatted).toHaveAttribute('aria-pressed', 'true');
    await expect(overlay.locator('.tool-command-step')).toHaveCount(3);
    await expect(overlay.getByText('Combined output', { exact: true })).toBeVisible();
    await overlay.getByRole('button', { name: 'Copy command 2' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-tool-text', 'tail -n 2 README.md');
    const output = 'src/app.ts:4:// TODO\nsetup\nrun\n{\n  "name": "fixture"\n}\n';
    await expect(overlay.getByRole('region', { name: 'Command output' })).toHaveJSProperty('textContent', output);
    await raw.click();
    await expect(raw).toHaveAttribute('aria-pressed', 'true');
    await expect(overlay.locator('.tool-command-step')).toHaveCount(0);
    const command = "/bin/zsh -lc \"rg -n TODO src | head -n 2 &&\ntail -n 2 README.md &&\nsed -n '1,3p' package.json\"";
    await expect(overlay.locator('.tool-arguments')).toHaveJSProperty('textContent', command);
    await overlay.getByRole('button', { name: 'Copy command', exact: true }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-tool-text', command);
    await overlay.getByRole('button', { name: 'Copy command output' }).click();
    await expect(page.locator('body')).toHaveAttribute('data-copied-tool-text', output);
    await page.keyboard.press('Escape');
    await expect(overlay).toHaveCount(0);
    for (const i of [0, 2]) {
      await steps.nth(i).click();
      await expect(formatted).toHaveAttribute('aria-pressed', 'true');
      await expect(overlay.locator('.tool-command-step')).toHaveCount(3);
      await overlay.getByRole('button', { name: 'Close expanded view' }).click();
      await expect(overlay).toHaveCount(0);
      await expect.poll(geometry).toBe(true);
    }
    await regular.click();
    await expect(overlay.locator('[data-numbered-lines]')).toBeVisible();
    await raw.click();
    await expect(overlay.locator('[data-numbered-lines]')).toHaveCount(0);
    await expect(overlay.getByRole('region', { name: 'Command output' })).toHaveJSProperty('textContent', '     1\texport const count = 40;\n');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('recognized command logs color actual status words without changing raw output', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'command-logs'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('colored-tool-logs');
    await prompt.press('Enter');
    await expect(page.getByText('Fixture command logs complete.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const rows = page.locator('.codex-tool-row > summary');
    await expect(rows).toHaveCount(7);
    for (const [index, tones] of [
      [0, ['progress','success','error']], [1, ['progress','warning','success']],
      [2, ['error']], [3, ['warning','note']], [4, ['success']], [5, []]
    ] as const) {
      await rows.nth(index).click();
      const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
      const output = overlay.getByRole('region', { name: 'Command output' });
      await expect(output).toBeVisible();
      const formatted = await output.textContent();
      for (const tone of tones) await expect(output.locator(`[data-log-tone="${tone}"]`).first()).toBeVisible();
      if (!tones.length) await expect(output.locator('[data-log-tone]')).toHaveCount(0);
      await overlay.getByRole('button', { name: 'Raw' }).click();
      await expect(output.locator('[data-log-tone]')).toHaveCount(0);
      expect(await output.textContent()).toBe(formatted);
      await page.keyboard.press('Escape');
      await expect(overlay).toBeHidden();
    }
    await rows.nth(6).click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    const output = overlay.getByRole('region', { name: 'Command output' });
    await expect(output.getByText('Compiling')).toHaveCSS('color', 'rgb(12, 34, 56)');
    await expect(output.locator('[data-log-tone]')).toHaveCount(0);
    expect(await output.textContent()).toBe('Compiling sample');
    await overlay.getByRole('button', { name: 'Raw' }).click();
    expect(await output.textContent()).toBe('\x1b[38;2;12;34;56mCompiling\x1b[0m sample');
  } finally { await app.close(); await fixture.close(); }
});

test('mixed zsh argv quotes preserve one search call, exact decoded input and raw command', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'mixed-quoted-rg'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('mixed-quoted-rg');
    await prompt.press('Enter');
    await expect(page.getByText('Fixture mixed-quoted search complete.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const row = page.locator('.codex-tool-row > summary').filter({ has: page.locator('[data-tool-icon="search"]') });
    await expect(row).toHaveCount(1);
    await expect(row.locator('.tool-headline')).toHaveText('Searched for ' + searchPattern);
    await row.click();
    const overlay = page.getByRole('dialog', {name:'Expanded tool call'});
    await expect(overlay.locator('.tool-arguments')).toHaveJSProperty('textContent', decodedSearch);
    await overlay.getByRole('button', {name:'Raw', exact:true}).click();
    await expect(overlay.locator('.tool-arguments')).toHaveJSProperty('textContent', mixedQuotedSearch);
    await expect(overlay.getByRole('region', {name:'Command output'})).toHaveJSProperty('textContent', 'src/demo.ts:12:strength\n');
  } finally { await page.close(); await app.close(); await fixture.close(); }
});

test('partial launchers preserve known tool identity and SQLite has its own normalized mark', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({port:0,cwd:fixture.cwd,dataDir:join(fixture.root,'partial-shell'),dev:true,codex:fixture.codex});
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox',{name:'Prompt',exact:true});
    await prompt.fill('partial-shell-and-sqlite'); await prompt.press('Enter');
    await expect(page.getByText('Fixture partial shell and SQLite complete.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const rows = page.locator('.codex-tool-row > summary');
    await expect(rows.locator('.tool-headline')).toHaveText(['Ran Python','Ran Node.js','Ran SQLite on stats.sqlite','Ran SQLite']);
    expect(await rows.locator('[data-tool-icon]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-tool-icon')))).toEqual(['python','node','sqlite','sqlite']);
    const marks = rows.locator('[data-tool-icon="sqlite"] img');
    await expect.poll(() => marks.evaluateAll(nodes=>nodes.length === 2 && nodes.every(el=>{const i=el as HTMLImageElement;const r=i.getBoundingClientRect();return i.complete && i.naturalWidth>0 && r.width===16 && r.height===16;}))).toBe(true);
    await rows.first().click();
    const overlay = page.getByRole('dialog',{name:'Expanded tool call'});
    await expect(overlay.locator('pre[data-language="python"]')).toHaveCount(0);
    await overlay.getByRole('button',{name:'Raw',exact:true}).click();
    await expect(overlay.locator('.tool-arguments')).toHaveJSProperty('textContent', "/bin/zsh -lc \"python3 -c 'from itertools import product,combinations,permutations\nfor k in range(1,10):");
  } finally {await page.close();await app.close();await fixture.close();}
});
