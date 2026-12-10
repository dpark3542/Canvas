import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture, seedHistory } from './fixture.ts';

type ObservedNotification = { title: string; body?: string; tag?: string; notification: Notification };
type InstrumentedWindow = Window & { observedNotifications: ObservedNotification[] };

test('a new unread chat notifies once across tabs, while old and read chats stay quiet', async ({ page, context, browserName }) => {
  const fixture = await createFixture();
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir: join(fixture.root, 'ui'), dev: true, codex: fixture.codex });
  let other: Page | undefined;
  try {
    const source = seedHistory(fixture.codex, fixture.cwd, 1).path;
    const destination = seedHistory(fixture.codex, fixture.cwd, 1).path;
    const old = seedHistory(fixture.codex, fixture.cwd, 1).path;
    await app.agent.rename(source, 'Background notification chat');
    await app.agent.rename(destination, 'Foreground notification chat');
    await app.agent.rename(old, 'Already unread');
    await app.metadata.update(value => ({
      ...value, sessionActivity: { [old]: { completed: 1, read: 0 } },
    }));
    await app.agent.open({ path: source });
    if (browserName === 'firefox') await context.grantPermissions(['notifications'], { origin: app.url });
    await context.addInitScript(nativePermission => {
      const target = window as unknown as InstrumentedWindow;
      target.observedNotifications = [];
      // Firefox uses its real Notification API. Chromium headless shell
      // can deny notifications even after permission is granted via CDP.
      const browserNotification = nativePermission ? window.Notification : class extends EventTarget {
        static permission: NotificationPermission = 'default';
        static async requestPermission() { this.permission = 'granted'; return this.permission; }
        onclick: ((event: Event) => void) | null = null;
        onclose: (() => void) | null = null;
        close() { this.onclose?.(); }
        override dispatchEvent(event: Event) {
          if (event.type === 'click') this.onclick?.(event);
          return super.dispatchEvent(event);
        }
      } as unknown as typeof Notification;
      window.Notification = new Proxy(browserNotification, {
        construct(constructor, [title, options]) {
          const notification = new constructor(title, options);
          target.observedNotifications.push({ title, body: options?.body, tag: options?.tag, notification });
          return notification;
        },
      });
    }, browserName === 'firefox');
    other = await context.newPage();
    const row = (id: string, tab = page) => tab.locator(`[data-session-path="${id}"]`);
    await page.goto(`${app.url}/#${app.token}`);
    await expect(row(source)).toBeEnabled();
    await other.goto(app.url);
    await expect(row(old, other).getByRole('img', { name: 'Finished · unread' })).toBeVisible();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('switch', { name: 'Unread notifications' })).toHaveCount(0);
    await page.keyboard.press('Escape');

    const alerts = (tab: Page) => tab.evaluate(() => (window as unknown as InstrumentedWindow).observedNotifications
      .map(({ title, body, tag }) => ({ title, body, tag })));
    const allAlerts = async () => [...await alerts(page), ...await alerts(other!)];
    expect(await allAlerts()).toEqual([]);
    expect(await page.evaluate(() => Notification.permission)).toBe(browserName === 'firefox' ? 'granted' : 'default');

    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    const send = page.getByRole('button', { name: 'Send prompt', exact: true });
    await prompt.fill('slow private reply text');
    await send.click();
    await expect.poll(() => page.evaluate(() => Notification.permission)).toBe('granted');
    // Model the same origin-scoped permission in the other Chromium test tab.
    if (browserName !== 'firefox') await other.evaluate(async () => {
      await Notification.requestPermission(); window.dispatchEvent(new Event('focus'));
    });
    await expect(page.getByText('streaming', { exact: true })).toBeVisible();
    await row(destination).click();
    await expect(row(destination)).toHaveAttribute('aria-current', 'page');
    fixture.codex.release();
    await expect(row(source).getByRole('img', { name: 'Finished · unread' })).toBeVisible();
    await expect.poll(allAlerts).toEqual([{ title: 'Canvas', body: 'New unread chat update', tag: `canvas-unread:${source}` }]);
    await page.waitForTimeout(500); // Give the other tab time to attempt and skip the same delivery.
    expect(await allAlerts()).toHaveLength(1);

    const delivering = (await alerts(page)).length ? page : other;
    await delivering.evaluate(() => (window as unknown as InstrumentedWindow).observedNotifications[0].notification.dispatchEvent(new Event('click')));
    await expect(row(source, delivering)).toHaveAttribute('aria-current', 'page');
    await delivering.bringToFront();
    await expect(row(source, delivering).getByRole('img', { name: 'Finished · read' })).toBeVisible();
    await delivering.getByRole('textbox', { name: 'Prompt', exact: true }).fill('Already reading this reply');
    await delivering.getByRole('button', { name: 'Send prompt', exact: true }).click();
    await expect(delivering.getByText('Fixture reply: Already reading this reply', { exact: true })).toBeVisible();
    await expect.poll(() => {
      const receipt = app.metadata.get().sessionActivity?.[source];
      return !!receipt && receipt.completed === receipt.read;
    }).toBe(true);
    await page.waitForTimeout(500);
    expect(await allAlerts()).toHaveLength(1);
  } finally {
    await other?.close(); await page.close(); await app.close(); await fixture.close();
  }
});
