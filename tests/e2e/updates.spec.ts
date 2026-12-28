import { expect, test } from './app.ts';

test('an update notice links to the release page and leaves periodic checks off by default', async ({ start }) => {
  const { app, page } = await start({ scene: 'run', language: 'en' });
  const send = (update: object) => app.evaluate(({ BrowserWindow }, change) =>
    BrowserWindow.getAllWindows()[0]!.webContents.send('update', change), update);
  await send({ updateStatus: 'available' });
  await page.getByRole('button', { name: /Settings.*Update available/ }).click();
  const toggle = page.getByRole('switch', { name: 'Automatic updates' });
  await expect(toggle).not.toBeChecked();
  await expect(page.getByRole('button', {name: 'View releases'})).toHaveAttribute('title', 'https://github.com/NBManG/DeskMuster/releases/latest');
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await page.getByRole("button", { name: /Settings.*Update available/ }).click();
  await send({ demo: null, providers: [{id:'openrouter', state:'none', name:'OpenRouter', key:null}] });
  await expect(page.getByText('Enter your API key in Settings to continue.', {exact:false})).toBeVisible();
});
