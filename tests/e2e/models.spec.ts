import { modelLabels as zh } from './labels-zh.ts';
import { join } from 'node:path';
import { expect, talkTo, test } from './app.ts';

test('Localize model search, trials and catalog errors', async ({ start }) => {
  const { app, data, page } = await start({ scene: 'run' });
  const { providers, catalogs } = await talkTo(data);
  for (const p of providers) p.key = null;
  const router = catalogs.openrouter!;
  router.models.find(m => m.name === 'Claude Opus 5.6')!.probe = 'pixels';
  await app.evaluate(({ BrowserWindow, ipcMain }) => {
    BrowserWindow.getAllWindows()[0]!.setBounds({ x: 0, y: 0, width: 1560, height: 950 });
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers;
    const was = handlers.get('call')!;
    handlers.set('call', (...args) => args[1] === 'setModel' ? new Promise(resolve => {
      ipcMain.once('finish-probe', () => resolve({ ok: false, why: 'model-vision' }));
    }) : was(...args));
  });
  await page.getByRole('button', { name: 'Settings' }).click();
  for (const en of [false, true]) {
    await page.emulateMedia({ colorScheme: en ? 'dark' : 'light' });
    const update = async (offline: boolean) => {
      router.error = offline ? 'offline' : null;
      const patch = { providers, catalogs, settings: { language: en ? 'en' : 'zh', theme: en ? 'dark' : 'light', autoUpdate: false } };
      await app.evaluate(({ BrowserWindow }, patch) => BrowserWindow.getAllWindows()[0]!.webContents.send('update', patch), patch);
    };
    const capture = async (state: string) => {
      if (!process.env.DM_MODEL_SHOTS) return;
      await expect(page.locator('.prefs code')).toHaveText(providers.map(() => ''));
      await page.mouse.move(1, 1);
      await page.waitForTimeout(220);
      await page.screenshot({ path: join(process.env.DM_MODEL_SHOTS, (en ? 'en-' : 'zh-') + state + '.png') });
    };
    await update(false);
    const pick = page.getByRole('button', { name: en ? /^Computer use,/ : zh.worker });
    await update(true);
    const status = page.locator('.model-status').last();
    await expect(status).toContainText(en ? 'saved list' : zh.local);
    await capture('offline');
    await update(false);
    await pick.click();
    const input = page.locator('.model-menu:popover-open input');
    await expect(input).toBeFocused();
    await expect(input).toHaveCSS('outline-style', 'none');
    await expect(input).toHaveCSS('border-radius', '8px');
    await expect(page.locator('.model-status').filter({ hasText: en ? /live API key/ : zh.live })).toHaveCount(0);
    await capture('list');
    await input.fill('example/custom-model');
    await expect(page.getByRole('menuitem', { name: /example\/custom-model/ })).toBeVisible();
    await capture('search');
    await input.fill('kimi');
    await input.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(status).toContainText(en ? 'Checking' : zh.checking);
    await capture('trying');
    await app.evaluate(({ ipcMain }) => { ipcMain.emit('finish-probe'); });
    await expect(status).toContainText(en ? 'click accurately' : zh.change);
    await expect(pick).toContainText('Claude Sonnet');
    await capture('failed');
    await page.getByRole('button', { name: en ? /^Computer use provider/ : zh.provider }).click();
    await page.getByRole('menuitemradio', { name: /OpenRouter/ }).click();
    await expect(input).toBeFocused();
    await page.keyboard.press('Escape');
  }
});
