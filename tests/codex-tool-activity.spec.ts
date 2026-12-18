import { test, expect, type Locator, type Page } from '@playwright/test';
import { newUnsortedChat } from './browser-helpers.ts';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

async function withFixture(page: Page, action: (fixture: Awaited<ReturnType<typeof createFixture>>) => Promise<void>) {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    await action(fixture);
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
}
async function submit(page: Page, text: string) {
  await page.getByRole('textbox', { name: 'Prompt', exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send prompt' }).click();
}

async function expectUniformRows(rows: Locator, count: number) {
  await expect(rows).toHaveCount(count);
  await expect.poll(async () => rows.evaluateAll(elements => {
    const rects = elements.map(element => element.getBoundingClientRect());
    return {
      heights: rects.map(rect => Math.round(rect.height)),
      gaps: rects.slice(1).map((rect, i) => Math.round(rect.top - rects[i].bottom)),
    };
  })).toEqual({ heights: Array(count).fill(28), gaps: Array(count - 1).fill(6) });
}

async function expectFlatShellRows(details: Locator) {
  await expect(details.getByText(/^(Explored|Exploring|Exploration not completed)$/)).toHaveCount(0);
  await expect(details.locator(':scope > .activity-item .tool-block > summary')).toHaveText([
    /Ran.*cat README\.md/, /Ran.*rg Setup README\.md/, /Ran.*npm test/,
  ]);
  await expect(details.locator(':scope > .tool-cluster')).toHaveCount(1);
  await expectUniformRows(details.locator(':scope > *'), 5);
}

test('lists every shell call directly and still groups consecutive MCP calls', async ({ page }) => {
  await withFixture(page, async () => {
    await submit(page, 'codex-tool-activity');
    await expect(page.getByText('All fixture tools completed.', { exact: true })).toBeVisible();
    const header = page.getByTitle('Show activity');
    await expect(header.locator('..')).toHaveText(/^Worked(?: for .+)?$/);
    await expect(page.getByText('Fixture shell output', { exact: true })).toHaveCount(0);
    await page.getByTitle('Show activity').click();
    const details = page.locator('.work-log-details');
    await expectFlatShellRows(details);
    const shell = details.locator(':scope > .activity-item').filter({ hasText: 'npm test' });
    await expect(shell.locator('summary [data-tool-duration]').first()).toHaveText(/s$/);
    await shell.locator('summary').first().click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    await expect(overlay.getByText('Fixture shell output', { exact: true })).toBeVisible();
    await overlay.getByRole('button', { name: 'Close expanded view' }).click();
    await expect(overlay).toHaveCount(0);
    await details.locator('.tool-cluster > summary').filter({ hasText: 'Used OpenAI Developer Docs' }).click();
    const integration = details.locator('.tool-cluster').filter({ hasText: 'Used OpenAI Developer Docs' });
    await expect(integration.locator('.tool-block > summary')).toHaveCount(2);
    await expect(integration.locator('.tool-block > summary [data-tool-duration]')).toHaveCount(2);
    await expect(integration.locator('.tool-block > summary').first()).toBeVisible();
  });
});

test('keeps mixed activity rows evenly spaced while working on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 820 });
  await withFixture(page, async fixture => {
    fixture.codex.mcpServerStatuses = [{ name: 'openai_developer_docs', tools: { fetch: { title: 'Read Documentation' } } }];
    await submit(page, 'codex-tool-activity-live');
    const header = page.getByTitle('Show activity');
    await expect(header).toHaveText(/^Working/);
    await expect(page.locator('.live-work-preview')).toContainText('Read Documentation');
    await header.click();
    const details = page.locator('.work-log-details');
    await expectFlatShellRows(details);
  });
});

test('skips empty thinking entries and keeps a real summary when completion omits it', async ({ page }) => {
  await withFixture(page, async () => {
    await submit(page, 'missing-thinking');
    await expect(page.getByText('Fixture answer after reasoning.', { exact: true })).toBeVisible();
    await page.getByTitle('Show activity').click();
    const reasoning = page.getByRole('group', { name: 'Reasoning', exact: true });
    await expect(reasoning).toHaveCount(2);
    await expect(reasoning.nth(0)).toHaveText('A real streamed summary.');
    await expect(reasoning.nth(1)).toHaveText('A retained summary.');
    await expect(page.getByText('Thinking is not available for this response.')).toHaveCount(0);

    await newUnsortedChat(page);
    await page.getByRole('button', { name: /^missing-thinking Finished/ }).click();
    await page.getByTitle('Show activity').click();
    await expect(reasoning).toHaveCount(1);
    await expect(reasoning).toHaveText('A retained summary.');
  });
});


test('one work header survives blank streamed prose and settling with the same row gaps', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 820 });
  await withFixture(page, async fixture => {
    await submit(page, 'work-header-boundaries');
    const logs = page.locator('.work-log');
    await expect(logs).toHaveCount(1);
    const live = logs.locator('.live-work-preview');
    await expect(live).toHaveText('Second work item.');
    await expectUniformRows(logs.locator(':scope > *'), 2);
    await logs.getByRole('button', { name: /^Working/ }).click();
    const details = logs.locator('.work-log-details');
    await expect(details.getByRole('group', { name: 'Reasoning' })).toHaveText(['First work item.', 'Second work item.']);
    await expectUniformRows(details.locator(':scope > *'), 2);
    await expect.poll(() => logs.evaluate(log => {
      const header = log.querySelector('.work-log-toggle')!.getBoundingClientRect();
      const list = log.querySelector('.work-log-details')!.getBoundingClientRect();
      return Math.round(list.top - header.bottom);
    })).toBe(6);
    fixture.releaseThoughts();
    await expect(logs).toHaveCount(1);
    await expect(logs.getByRole('button', { name: /^Worked/ })).toBeVisible();
    await expectUniformRows(details.locator(':scope > *'), 2);
  });
});


test('each work list has an independent timer and retains its own duration on reopen', async ({ page }) => {
  await withFixture(page, async fixture => {
    await submit(page, 'activity-clock-split');
    const rows = page.locator('.work-log-toggle');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toHaveText('Worked for 8s');
    // The current list began two seconds ago; not at the first segment or turn start.
    await expect(rows.last()).toHaveText(/^Working for (?:[2-9]|1[0-5])s…$/);
    fixture.releaseThoughts();
    await expect(rows.first()).toHaveText('Worked for 8s');
    await expect(rows.last()).toHaveText(/^Worked for (?:[2-9]|1[0-5])s$/);
    const settled = await rows.allTextContents();
    await newUnsortedChat(page);
    await page.getByRole('button', { name: /^activity-clock-split Finished/ }).click();
    await expect(rows).toHaveText(settled);
  });
});

test('truncates long tool rows without losing the full call on expansion', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 820 });
  await withFixture(page, async () => {
    await submit(page, 'long-tool-activity');
    await page.getByTitle('Show activity').click();
    const log = page.locator('.work-log');
    const command = log.locator('.tool-block > summary').filter({ hasText: 'printf %s' });
    const operation = log.locator('.tool-block > summary').filter({ hasText: 'Operation' });
    const fits = async (locator: Locator) => locator.evaluate(element => {
      const viewport = element.closest('.conversation')!.getBoundingClientRect();
      const row = element.getBoundingClientRect();
      return element.scrollWidth <= element.clientWidth + 1 && row.right <= viewport.right + 1;
    });
    await expect.poll(() => fits(log)).toBe(true);
    for (const summary of [command, operation]) {
      await expect(summary).toBeVisible();
      await expect.poll(() => fits(summary)).toBe(true);
    }
    await expect(command.locator('.disclosure-chevron, .canvas-box-expand')).toHaveCount(0);
    for (const label of [command.locator('.tool-hint'), operation.locator('.tool-hint')]) {
      await expect.poll(() => label.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis')).toBe(true);
    }
    const verbUnclipped = (row: Locator) => row.locator('.tool-label').evaluate(el => {
      const text = document.createRange();
      text.selectNodeContents(el);
      return el.getBoundingClientRect().width + 0.5 >= text.getBoundingClientRect().width;
    });
    await expect(command.locator('.tool-label')).toHaveText('Ran');
    await expect.poll(() => verbUnclipped(command), { timeout: 2000 }).toBe(true);
    await command.click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    await expect.poll(() => verbUnclipped(overlay.locator(':scope > summary')), { timeout: 2000 }).toBe(true);
    await expect(overlay.locator(':scope > summary > .tool-symbol')).toHaveCount(1);
    await expect(overlay.getByText('Shell', { exact: true })).toHaveCount(0);
    await expect(overlay.locator('.tool-arguments')).toHaveText('printf %s ' + 'x'.repeat(1800) + '-command-end');
    await overlay.getByRole('button', { name: 'Close expanded view' }).click();
    await expect(overlay).toHaveCount(0);
    await expect(operation).toBeVisible();
    await expect.poll(() => fits(operation)).toBe(true);
    await operation.click();
    await expect(overlay.locator(':scope > summary .tool-name-full')).toContainText('tool end');
    await expect.poll(() => fits(log)).toBe(true);
  });
});

test('formats known shell outputs and preserves exact raw output on demand', async ({ page }) => {
  await withFixture(page, async () => {
    await submit(page, 'tool-rendering-output');
    await expect(page.getByText('Fixture formatted outputs.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    for (const [command, raw, check] of [
      ['nl -ba script.py', '     4\tdef work():\n     5\t    return 42\n', async (dialog: Locator) => {
        await expect(dialog.locator('pre[data-language="python"] [data-source-line="4"]')).toContainText('def work():');
        await expect(dialog.locator('pre[data-language="python"] [data-source-line="5"]')).toContainText('return 42');
      }],
      ['rg -n needle src', 'src/main.ts:11:const needle = 42;\nsrc/other.ts:8:needle()\n', async (dialog: Locator) => {
        await expect(dialog.locator('.tool-search-path')).toHaveText(['src/main.ts', 'src/other.ts']);
        await expect(dialog.locator('mark')).toHaveText(['needle', 'needle']);
        const match = dialog.locator('.tool-search-results pre[data-language="typescript"]').first();
        await expect(match).toHaveText('const needle = 42;');
        await expect(match.locator('code span[style*="color"]').first()).toBeVisible();
      }],
      ['jq . data.json', '{"big":9007199254740993,"ok":true}', async (dialog: Locator) => {
        await expect(dialog.locator('pre[data-language="json"]')).toContainText('9007199254740993');
        await expect.poll(() => dialog.locator('pre[data-language="json"]').textContent()).toBe('{\n  "big": 9007199254740993,\n  "ok": true\n}');
      }],
    ] as const) {
      await page.locator('.work-log-details .tool-block > summary').filter({ hasText: command }).click();
      const dialog = page.getByRole('dialog', { name: 'Expanded tool call' });
      await check(dialog);
      await dialog.getByRole('button', { name: 'Raw', exact: true }).click();
      await expect.poll(() => dialog.locator('.tool-card-output pre').textContent()).toBe(raw);
      await dialog.getByRole('button', { name: 'Formatted', exact: true }).click();
      await check(dialog);
      await dialog.getByRole('button', { name: 'Close expanded view' }).click();
      await expect(dialog).toHaveCount(0);
    }
  });
});
