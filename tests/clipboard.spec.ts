import { test, expect, type Locator } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('copy context reports failure and waits for a successful retry', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    const id = (await app.agent.open({ cwd: fixture.cwd })).state!.sessionId;
    const contextText = 'Do not edit files.';
    await app.sessions.metadata.update(metadata => ({
      ...metadata, contextEnabled: true,
      sessionContexts: { ...metadata.sessionContexts, [id]: [{ id: 'clipboard-test', kind: 'guardrail', text: contextText, updated: 100 }] },
    }));
    await page.addInitScript(() => {
      let attempts = 0;
      // Both clipboard mechanisms must fail before showing a failure.
      document.execCommand = () => false;
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: (text: string) => {
          if (++attempts === 1) return Promise.reject(new DOMException('Clipboard permission denied', 'NotAllowedError'));
          return new Promise<void>(resolve => {
            window.addEventListener('test:resolve-context-copy', () => {
              document.body.dataset.copiedText = text;
              resolve();
            }, { once: true });
          });
        },
      } });
    });

    await page.goto(`${app.url}/#${app.token}`);
    await page.getByRole('button', { name: 'Open conversation details' }).click();
    const pane = page.getByRole('complementary', { name: 'Conversation details' });
    await page.locator('.right-pane summary').filter({ hasText: /^Context/ }).click();
    await pane.getByRole('button', { name: 'Copy context' }).click();
    await expect(pane.getByRole('alert')).toHaveText('Couldn’t copy context.');
    await expect(pane.getByRole('button', { name: 'Copied', exact: true })).toHaveCount(0);

    await pane.getByRole('button', { name: 'Retry copy' }).click();
    await expect(pane.getByRole('button', { name: 'Copying…' })).toBeDisabled();
    await expect(pane.getByRole('button', { name: 'Copied', exact: true })).toHaveCount(0);
    await page.evaluate(() => window.dispatchEvent(new Event('test:resolve-context-copy')));
    await expect(pane.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
    await expect(pane.getByRole('alert')).toHaveCount(0);
    await expect(page.locator('body')).toHaveAttribute('data-copied-text', contextText);
  } finally {
    await app.close();
    await fixture.close();
  }
});

for (const strategy of ['native', 'absent', 'rejected'] as const) {
  test(`copy buttons write to the actual clipboard (${strategy})`, async ({ page, context }) => {
    const fixture = await createFixture();
    const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
    try {
      if (strategy === 'native') {
        await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.url });
      } else {
        await page.addInitScript(mode => {
          Object.defineProperty(navigator, 'clipboard', { value: mode === 'absent' ? undefined : {
            writeText: () => Promise.reject(new DOMException('Clipboard denied', 'NotAllowedError')),
          } });
        }, strategy);
      }
      await page.goto(`${app.url}/#${app.token}`);
      const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
      const source = 'const x = 42;\n  console.log(x);';
      const chart = 'graph LR\n    A --> B';
      const message = ['Before.', '', '```javascript', source, '```', '', '```mermaid', chart, '```', '', '| A | B |', '| - | - |', '| 1 | 2 |', '', 'After.'].join('\n');
      await prompt.fill(message);
      await prompt.press('Enter');
      const reply = page.getByRole('article', { name: 'Codex message', exact: true }).last();
      const code = reply.locator('[data-streamdown="code-block"]');
      await expect(code).toBeVisible();
      const copyAndPaste = async (button: Locator, expected: string | RegExp, expanded = false) => {
        // Set a sentinel with the real legacy clipboard command. Stale clipboard
        // contents cannot accidentally pass the subsequent paste assertion.
        if (!expanded) {
          await prompt.fill('clipboard sentinel');
          await prompt.selectText();
          await page.keyboard.press('Control+C');
          await prompt.fill('');
        }
        await button.click();
        await expect(page.getByRole('button', { name: 'Copied', exact: true }).last()).toBeVisible();
        if (expanded) {
          await expect(page.getByRole('dialog', { name: /^Expanded / })).toBeVisible();
          await page.keyboard.press('Escape');
          await expect(page.getByRole('dialog', { name: /^Expanded / })).toHaveCount(0);
        }
        await prompt.focus();
        await page.keyboard.press('Control+V');
        await expect(prompt).toHaveValue(expected);
        await prompt.fill('');
      };
      await copyAndPaste(code.getByRole('button', { name: /copy/i }), source + '\n');
      const diagram = reply.locator('[data-streamdown="mermaid-block"]');
      await copyAndPaste(diagram.getByRole('button', { name: 'Copy Mermaid source', exact: true }), chart + '\n');
      await copyAndPaste(reply.getByRole('button', { name: 'Copy table', exact: true }), /\| A \| B \|\n\| [ -]+\| [ -]+\|\n\| 1 \| 2 \|/);
      await copyAndPaste(reply.getByRole('button', { name: 'Copy message', exact: true }), 'Fixture reply: ' + message);

      // Fullscreen popovers use the same path; copy must not dismiss the inspector.
      await code.getByRole('button', { name: 'Expand code block' }).click();
      // A copy already happened; the status can remain Copied briefly.
      await copyAndPaste(code.getByRole('button', { name: /copy code|copied/i }), source + '\n', true);
    } finally {
      await page.close();
      await app.close();
      await fixture.close();
    }
  });
}

test('expanded tool command and output copy and paste after Clipboard API rejection', async ({ page }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  try {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: () => Promise.reject(new DOMException('Clipboard denied', 'NotAllowedError')),
      } });
    });
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('python-tool-overlay');
    await prompt.press('Enter');
    await page.getByTitle('Show activity').click();
    const row = page.locator('.tool-block > summary').filter({ has: page.locator('.tool-headline', { hasText: /^Ran Python$/ }) });
    const overlay = page.getByRole('dialog', { name: 'Expanded tool call' });
    for (const [label, expected] of [
      ['Copy command', 'python3 - <<PY\ndef f(x):\n    return x + 1\n\nprint(f(4))\nPY'],
      ['Copy command output', '5'],
    ]) {
      await prompt.fill('stale clipboard');
      await prompt.selectText();
      await page.keyboard.press('Control+C');
      await prompt.fill('');
      await row.click();
      await overlay.getByRole('button', { name: label, exact: true }).click();
      await expect(overlay.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(overlay).toHaveCount(0);
      await prompt.focus();
      await page.keyboard.press('Control+V');
      await expect(prompt).toHaveValue(expected);
      await prompt.fill('');
    }
  } finally {
    await page.close();
    await app.close();
    await fixture.close();
  }
});
