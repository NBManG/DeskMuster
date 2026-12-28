import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { address, alive, expect, open, shut, talkTo, test } from './app.ts';
import { APART, probe } from '../windows/apart.ts';

const spent = (s: Awaited<ReturnType<typeof talkTo>>) => { const c = s.computers[0]?.clock; return c ? c.spent + (c.since ? Date.now() - c.since : 0) : 0; };

test('Keep working after the renderer exits', async () => {
  const first = await open({ scene: 'run', speed: 4 });
  const { pid } = address(first.data);
  const { ui } = first;
  const gone = new Promise((ok) => ui.once('exit', ok));
  process.kill(ui.pid as number, 'SIGKILL');
  await gone;
  await new Promise((ok) => setTimeout(ok, 2500));
  expect(alive(pid)).toBe(true);
  const now = await talkTo(first.data);
  expect(spent(now)).toBeGreaterThan(194_000);

  const second = await open({ data: first.data, speed: 4 });
  try {
    expect(address(first.data).pid).toBe(pid);
    const plan = (await talkTo(first.data)).tasks.find((t) => t.id === 'plan');
    const at = Math.min(plan?.steps.length ?? 0, (plan?.steps.filter((s) => s.state === 'done').length ?? 0) + 1);
    await expect(second.page.locator('.task', { hasText: /^Plan the visit/ })).toContainText(new RegExp(`[${at}${at + 1}]/5`));
  } finally { await shut(second); }
});

test('Restart and reconnect a crashed backend', async ({ start }) => {
  const { page, data } = await start({ scene: 'run', speed: 1 });
  await page.waitForTimeout(700);
  const old = address(data).pid;
  await page.getByLabel('Message the captain').fill('unfinished draft');
  process.kill(old, 'SIGKILL');
  await expect.poll(() => existsSync(join(data, 'backend.json')) && address(data).pid !== old && alive(address(data).pid), { timeout: 8000 }).toBe(true);
  await expect(page.locator('.said')).not.toContainText('lost its connection', { timeout: 8000 });
  await expect(page.locator('.task', { hasText: /^Plan the visit/ })).toContainText('3/5');
  await expect(page.getByLabel('Message the captain')).toHaveValue('unfinished draft');
  await page.getByRole('button', { name: 'Leave it out' }).click();
  await expect(page.locator('.said')).toContainText('leave Harvest Kitchen out');
});

test('Reconnect after sleep without an error dialog', async ({ start }) => {
  const { page, app, data } = await start({ scene: 'run', speed: 1 });
  const { pid } = address(data);
  process.kill(pid, 'SIGSTOP');
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('resume'); });
  await page.waitForTimeout(1800);
  process.kill(pid, 'SIGCONT');
  await page.getByRole('button', { name: 'Leave it out' }).click();
  await expect(page.locator('.said')).toContainText('leave Harvest Kitchen out');
  expect(address(data).pid).toBe(pid);
  await expect(page.locator('.said svg')).toHaveCount(1);
});

test('Minimize to tray and list work that will restart on quit', async ({ start }) => {
  const { page, app, ui, data } = await start({ scene: 'run', speed: 1 });
  const { pid } = address(data);
  const shown = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible());
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.close(); });
  expect(await shown()).toBe(false);
  expect(alive(pid)).toBe(true);
  await app.evaluate(({ app: a }) => { a.emit('second-instance'); });
  expect(await shown()).toBe(true);

  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.webContents.send('quit-asked'); });
  const dialog = page.getByRole('dialog', { name: 'Quit DeskMuster?' });
  await expect(dialog).toContainText('Plan the visit');
  await expect(dialog).toContainText('start over');
  await expect(dialog).toContainText('Your other tasks, finished results and files on your computers will be kept. If a task has already paid for or sent something, you’ll be asked before it’s done again.');
  await dialog.getByRole('button', { name: 'Don’t quit' }).click();
  await expect(dialog).toHaveCount(0);

  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.webContents.send('quit-asked'); });
  const gone = new Promise((ok) => ui.once('exit', ok));
  await dialog.getByRole('button', { name: 'Quit', exact: true }).click();
  await gone;
  await expect.poll(() => alive(pid)).toBe(false);

  const again = await open({ data, speed: 1 });
  try { await expect(again.page.locator('.task', { hasText: /^Plan the visit/ })).toContainText('Starting over after a restart'); } finally { await shut(again); }
});

test('Isolate the renderer from Node, network and local files', async ({ start }) => {
  const { page } = await start({ scene: 'run' });
  expect(await page.evaluate(probe('/etc/passwd'))).toEqual(APART);
});

test('Send a full snapshot while the backend is busy', async ({ start }) => {
  const { page, data } = await start({ scene: 'run', speed: 1 });
  const wrong: string[] = [];
  page.on('pageerror', (e) => wrong.push(e.message));
  let busy = true;
  const changing = Promise.all([0, 1, 2, 3].map(async () => { while (busy) await talkTo(data, 'demo', { advance: 0.05 }); }));
  try {
    for (let k = 0; k < 15 && !wrong.length; k++) { await page.reload(); await page.locator('.win').waitFor({ timeout: 3000 }).catch(() => wrong.push('Nothing rendered')); }
  } finally { busy = false; await changing; }
  expect(wrong).toEqual([]);
});
