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
    /Read.*README\.md/, /Searched for.*Setup/, /Ran.*npm test/,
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
      ['rg -n needle src | head', 'src/main.ts:11:const needle = 42;\nsrc/other.ts:8:needle()\n', async (dialog: Locator) => {
        await expect(dialog.locator('.tool-search-path')).toHaveText(['src/main.ts', 'src/other.ts']);
        await expect(dialog.locator('mark')).toHaveText(['needle', 'needle']);
        const match = dialog.locator('.tool-search-results pre[data-language="typescript"]').first();
        await expect(match).toHaveText('const needle = 42;');
        await expect(match.locator('code span[style*="color"]').first()).toBeVisible();
      }],
      ['jq . data.json | head', '{"big":9007199254740993,"ok":true}', async (dialog: Locator) => {
        await expect(dialog.locator('pre[data-language="json"]')).toContainText('9007199254740993');
        await expect.poll(() => dialog.locator('pre[data-language="json"]').textContent()).toBe('{\n  "big": 9007199254740993,\n  "ok": true\n}');
      }],
    ] as const) {
      await page.locator('.work-log-details .tool-block > summary').filter({ hasText: command.startsWith('nl ') ? /Read\s*script\.py/ : command.startsWith('rg ') ? /Searched for\s*needle/ : command }).click();
      const dialog = page.getByRole('dialog', { name: 'Expanded tool call' });
      await check(dialog);
      await dialog.getByRole('button', { name: 'Raw', exact: true }).click();
      await expect.poll(() => dialog.locator('.tool-card-output pre').textContent()).toBe(raw);
      await expect(dialog.locator('.tool-arguments')).toHaveJSProperty('textContent', command);
      await dialog.getByRole('button', { name: 'Formatted', exact: true }).click();
      await check(dialog);
      await dialog.getByRole('button', { name: 'Close expanded view' }).click();
      await expect(dialog).toHaveCount(0);
    }
  });
});

test('literal file reads share the read icon in live and completed activity without hiding original commands', async ({ page }) => {
  await withFixture(page, async fixture => {
    await submit(page, 'no-tool-held');
    await expect(page.locator('.work-log[data-work-state="working"]')).toBeVisible();
    const preview = page.locator('.live-work-preview');
    const commands = ['cat src/main.ts', "sed -n '5,20p' src/other.ts", "nl -ba src/example.py | sed -n '1,80p'", "sed -n '/### Access your submission source/,/### Run the website/p' README.md", 'cat src/one.ts; cat src/two.py'];
    for (const [command, file] of commands.map((command, index) => [command, ['main.ts', 'other.ts', 'example.py', 'README.md', '2 commands'][index]])) {
      fixture.codex.addProgressCommand(command);
      await expect(preview).toContainText(file === '2 commands' ? /Ran\s*2 commands/ : new RegExp('Read\\s*' + file.replace('.', '\\.' )));
      await expect(preview.locator(`[data-tool-icon="${file === '2 commands' ? 'terminal' : 'file'}"]`)).toHaveCount(1);
    }
    fixture.codex.addProgressCommand("sed -i 's/a/b/' file");
    await expect(preview).toContainText(/Edited\s*file/);
    await expect(preview.locator('[data-tool-icon="edit"]')).toHaveCount(1);
    fixture.releaseTools();
    await page.getByTitle('Show activity').click();
    const rows = page.locator('.work-log-details .tool-block > summary');
    await expect(rows.locator('[data-tool-icon="file"]')).toHaveCount(6);
    const sedRow = rows.filter({hasText: 'README.md'});
    await expect(sedRow.locator('.tool-headline')).toHaveText('Read README.md');
    await sedRow.click();
    const sedDialog = page.getByRole('dialog', { name: 'Expanded tool call' });
    // The prettier label never replaces the exact native invocation.
    const raw = sedDialog.getByRole('button', { name: 'Raw', exact: true });
    if (await raw.count()) await raw.click();
    await expect(sedDialog.locator('.tool-arguments')).toHaveText(commands[3]);
    await sedDialog.getByRole('button', { name: 'Close expanded view' }).click();
    const group = rows.filter({ has: page.locator('.tool-group-stack') });
    await expect(group.locator('.tool-group-row > .tool-headline')).toHaveText(['Read one.ts', 'Read two.py']);
    await group.click();
    const dialog = page.getByRole('dialog', { name: 'Expanded tool call' });
    await expect(dialog.locator('.tool-arguments')).toHaveText(['cat src/one.ts', 'cat src/two.py']);
    await dialog.getByRole('button', { name: 'Raw', exact: true }).click();
    await expect(dialog.locator('.tool-arguments')).toHaveText(commands[4]);
    await expect(dialog.getByRole('region', { name: 'Command output' })).toContainText('Checked.');
  });
});

test('literal shell edits show edit activity and retain their command without fabricating a diff', async ({ page }) => {
  await withFixture(page, async fixture => {
    await submit(page, 'no-tool-held');
    await expect(page.locator('.work-log[data-work-state="working"]')).toBeVisible();
    const preview = page.locator('.live-work-preview');
    const edits = [["sed -i 's/a/b/g' src/main.ts", 'main.ts'], ["echo 'hello' >> notes.txt", 'notes.txt'], ["Set-Content -LiteralPath 'C:/project/settings.txt' -Value 'new'", 'settings.txt']];
    for (const [command, file] of edits) {
      fixture.codex.addProgressCommand(command);
      await expect(preview).toContainText(new RegExp('Edited\\s*' + file.replace('.', '\\.')));
      await expect(preview.locator('[data-tool-icon="edit"]')).toHaveCount(1);
    }
    fixture.releaseTools();
    await page.getByTitle('Show activity').click();
    const rows = page.locator('.work-log-details .tool-block > summary');
    await expect(rows.locator('[data-tool-icon="edit"]')).toHaveCount(3);
    await rows.filter({ hasText: 'main.ts' }).click();
    const dialog = page.getByRole('dialog', { name: 'Expanded tool call' });
    await expect(dialog.locator('.tool-arguments')).toHaveText(edits[0][0]);
    await expect(dialog.getByRole('region', { name: 'Command output' })).toContainText('Checked.');
    await expect(dialog.locator('.tool-file-diffs')).toHaveCount(0);
  });
});

test('formats Git status and native diff output while retaining the raw text', async ({ page }) => {
  await withFixture(page, async () => {
    await submit(page, 'git-activity-views');
    await expect(page.getByText('Fixture Git views ready.')).toBeVisible();
    await page.getByTitle('Show activity').click();
    const rows = page.locator('.work-log-details .tool-block > summary');
    await expect(rows.filter({ hasText: /Listed\s*src/ }).locator('[data-tool-icon="folder"]')).toBeVisible();
    await expect(rows.filter({ hasText: /Searched for\s*needle/ }).locator('[data-tool-icon="search"]')).toBeVisible();
    const status = rows.filter({ hasText: 'Checked Git status' });
    await expect(status.locator('[data-tool-icon="git"]')).toBeVisible();
    await status.click();
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    for (const value of ['Staged', 'Unstaged', 'Untracked', 'M stage.ts', 'M work.ts', 'new.ts']) await expect(overlay.getByText(value, { exact: true })).toBeVisible();
    await overlay.getByRole('button', { name: 'Raw', exact: true }).click();
    await expect(overlay.locator('.tool-card-output pre')).toHaveJSProperty('textContent', 'M  stage.ts\n M work.ts\n?? new.ts\n');
    await overlay.getByRole('button', { name: 'Close expanded view' }).click();
    await rows.filter({ hasText: 'Viewed diff' }).click();
    await expect(overlay.locator('[data-diff-line="removed"]')).toContainText('before');
    await expect(overlay.locator('[data-diff-line="added"]')).toContainText('after');
    await overlay.getByRole('button', { name: 'Raw', exact: true }).click();
    await expect(overlay.locator('.tool-card-output pre')).toContainText('diff --git a/main.ts b/main.ts');
  });
});

test('arbitrary Git subcommands inherit the Git icon in live and historical activity', async ({ page }) => {
  await withFixture(page, async fixture => {
    await submit(page, 'no-tool-held');
    await expect(page.locator('.work-log[data-work-state="working"]')).toBeVisible();
    const preview = page.locator('.live-work-preview');
    const commands = ['git show HEAD', 'git show --format="%h %s" HEAD | head -n 5', 'git log --oneline', 'git future-subcommand --flag'];
    const completed = ['Viewed Git object HEAD','Viewed Git object --format=%h %s HEAD','Viewed Git history --oneline','Ran git future-subcommand --flag'];
    for (const [index, command] of commands.entries()) {
      fixture.codex.addProgressCommand(command);
      await expect(preview).toContainText(completed[index]);
      await expect(preview.locator('[data-tool-icon="git"]')).toHaveCount(1);
    }
    const compound = 'git show HEAD; git ls-files; npm test';
    fixture.codex.addProgressCommand(compound);
    await expect(preview).toContainText('3 commands');
    fixture.releaseTools();
    await page.getByTitle('Show activity').click();
    const rows = page.locator('.work-log-details .tool-block > summary');
    for (const headline of completed) {
      const row = rows.filter({has: page.locator('.tool-headline', {hasText: headline})});
      // The shorter "git show HEAD" is also in the compound group.
      const single = row.filter({hasNot:page.locator('.tool-group-stack')});
      await expect(single.locator('[data-tool-icon="git"]')).toHaveCount(1);
    }
    const group = rows.locator('.tool-group-stack');
    await expect(group.locator('[data-tool-icon="git"]')).toHaveCount(2);
    await expect(group.locator('[data-tool-icon="npm"]')).toHaveCount(1);
    await rows.filter({hasText: 'git future-subcommand'}).click();
    const dialog = page.getByRole('dialog', {name: 'Expanded tool call'});
    await expect(dialog.locator('.tool-arguments')).toHaveText(commands[3]);
    await dialog.getByRole('button', {name:'Raw', exact:true}).click();
    await expect(dialog.locator('.tool-card-output pre')).toHaveJSProperty('textContent', 'Checked.');
  });
});

test('one typographic space separates every tool phase from its target', async ({ page }) => {
  await withFixture(page, async fixture => {
    await submit(page, 'codex-tool-activity-live');
    const check = async (row: Locator, phase: string, target: string) => {
      await expect(row).toContainText(target);
      const distance = await row.evaluate((element, {phase, target}) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        const nodes: Text[] = [];
        while (walker.nextNode()) nodes.push(walker.currentNode as Text);
        const label = nodes.find(node => node.data.trim() === phase)!;
        const hint = nodes.find(node => node.data.trim() === target)!;
        const range = document.createRange();
        const end = label.data.trimEnd().length;
        range.setStart(label, end - 1);
        range.setEnd(label, end);
        const right = range.getBoundingClientRect().right;
        const index = hint.data.indexOf(target);
        range.setStart(hint, index);
        range.setEnd(hint, index + 1);
        const left = range.getBoundingClientRect().left;
        const style = getComputedStyle(label.parentElement!);
        const canvas = document.createElement('canvas').getContext('2d')!;
        canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        return { gap: left - right, space: canvas.measureText(' ').width };
      }, {phase,target});
      expect(Math.abs(distance.gap - distance.space), JSON.stringify(distance)).toBeLessThan(0.5);
    };
    await expect(page.locator('.live-work-preview')).toContainText('Fetch');
    const finish = fixture.codex.startProgressMcpTool('fixture', 'inspect_file');
    const preview = page.locator('.live-work-preview .live-tool');
    await expect(preview).toHaveAttribute('data-tool-state', 'running');
    await check(preview, 'Running', 'Inspect file');
    finish();
    await expect(preview).toHaveAttribute('data-tool-state', 'complete');
    await check(preview, 'Called', 'Inspect file');
    await page.getByTitle('Show activity').click();
    const details = page.locator('.work-log-details');
    await check(details.locator('.tool-block > summary').filter({hasText:'Inspect file'}), 'Called', 'Inspect file');
    await check(details.locator('.tool-block > summary').filter({hasText:'npm test'}), 'Ran', 'npm test');
    await check(details.locator('.tool-block > summary').filter({hasText:'README.md'}).first(), 'Read', 'README.md');
  });
});

test('completed empty tool output is blank in formatted and raw views', async ({ page }) => {
  await withFixture(page, async fixture => {
    await submit(page, 'no-tool-held');
    await expect(page.locator('.work-log[data-work-state="working"]')).toBeVisible();
    fixture.codex.addProgressCommand('true', '');
    await expect(page.locator('.live-work-preview')).toContainText('Ran true');
    fixture.releaseTools();
    await page.getByTitle('Show activity').click();
    await page.locator('.work-log-details .tool-block > summary').filter({hasText: 'Ran true'}).click();
    const dialog = page.getByRole('dialog', { name: 'Expanded tool call' });
    await expect(dialog.locator('.tool-empty-output')).toHaveText('');
    await expect(dialog.getByText('No output', {exact:true})).toHaveCount(0);
    const raw=dialog.getByRole('button',{name:'Raw',exact:true});
    if(await raw.count()) {
      await raw.click();
      await expect(dialog.locator('.tool-empty-output')).toHaveText('');
    }
  });
});
