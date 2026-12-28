import type { Page } from '@playwright/test';
import { expect, talkTo, test, type Running } from './app.ts';

const shown = (page: Page) => page.locator('.pc:not([inert]) .see');
const settled = (page: Page) => page.locator('.wall:not(.moving):not(.pan)').waitFor();
async function roll(page: Page, direction: number, count: number) {
  await page.mouse.wheel(0, 66.7 * direction);
  await expect(shown(page)).toHaveCount(count);
  await settled(page);
}
async function populate({ app, page, data }: Running, n: number) {
  const base = (await talkTo(data)).computers;
  const computers = Array.from({ length: n }, (_, i) => base[i] ?? {
    ...base[i % base.length]!, id: 'pc-' + (i + 1), name: 'Office ' + (i + 1), task: null, clock: null,
  });
  await app.evaluate(({ BrowserWindow }, computers) => BrowserWindow.getAllWindows()[0]!.webContents.send('update', { computers }), computers);
  await expect(shown(page)).toHaveCount(n);
}

test('Zoom between ten and six tiles and restore position after opening one', async ({ start }) => {
  const r = await start({ scene: 'six' });
  const { page } = r;
  await populate(r, 10);
  await shown(page).nth(4).hover();
  await roll(page, -1, 6);
  await expect(page.locator('.top .count')).toHaveText('6 / 10 computers');
  await roll(page, 1, 10);
  await roll(page, -1, 6);
  await page.keyboard.press('ArrowRight');
  await settled(page);
  const names = () => shown(page).evaluateAll(els => els.map(el => el.ariaLabel));
  const before = await names();
  expect(before[0]).toBe('Office 2 screen');
  await shown(page).last().click();
  await page.locator('.solo').waitFor();
  await page.keyboard.press('Escape');
  await expect(shown(page)).toHaveCount(6);
  expect(await names()).toEqual(before);
  await roll(page, 1, 10);
  await shown(page).nth(4).hover();
  await roll(page, -1, 6);
  await page.getByRole('button', { name: 'Show all' }).click();
  await expect(shown(page)).toHaveCount(10);
});

test('Anchor repeated zooms and snap to whole tiles', async ({ start }) => {
  const { page } = await start({ scene: 'six' });
  await shown(page).nth(1).hover();
  await roll(page, -1, 4);
  await roll(page, -1, 1);
  await expect(shown(page)).toHaveAccessibleName('Office 2 screen');
  await expect(page.getByRole('button', { name: / screen$/ })).toHaveCount(1);
  await shown(page).first().focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('.pc[inert] :focus')).toHaveCount(0);
  await page.mouse.move(1100, 350);
  await page.mouse.down();
  await page.mouse.move(370, 350, { steps: 8 });
  await expect(page.locator('.wall.pan .pc:visible')).toHaveCount(6);
  await page.mouse.up();
  await settled(page);
  await expect(shown(page)).toHaveAccessibleName('Office 3 screen');
  await page.keyboard.press('ArrowDown');
  await settled(page);
  await expect(shown(page)).toHaveAccessibleName('Office 6 screen');
  await page.mouse.dblclick(280, 200);
  await expect(shown(page)).toHaveCount(6);
});

test('Open a zoomed tile by click, small pointer movement or Enter', async ({ start }) => {
  const { page } = await start({ scene: 'run' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await shown(page).first().hover();
  await roll(page, -1, 1);
  for (const how of ['click', 'shake', 'enter']) {
    if (how === 'shake') {
      await page.mouse.move(710, 350);
      await page.mouse.down();
      await page.mouse.move(714, 350);
      await page.mouse.up();
    } else if (how === 'enter') await shown(page).press('Enter');
    else await shown(page).click();
    await expect(page.locator('.solo .cap')).toContainText('Office 1');
    await page.keyboard.press('Escape');
    await expect(shown(page)).toHaveCount(1);
  }
});

test('Release outside the window without swallowing the next click', async ({ start }) => {
  const { page } = await start({ scene: 'run' });
  await shown(page).nth(1).hover();
  await roll(page, -1, 1);
  await page.mouse.move(650, 340);
  await page.mouse.down();
  await page.mouse.move(1050, 340, { steps: 4 });
  await expect(page.locator('.wall.pan')).toBeVisible();
  await page.evaluate(() => {
    const swallow = (e: MouseEvent) => e.stopPropagation();
    window.addEventListener('click', swallow, { capture: true, once: true });
    window.addEventListener('pointerup', () => setTimeout(() => window.removeEventListener('click', swallow, true)), { once: true });
  });
  await page.mouse.move(1530, 340, { steps: 4 });
  await page.mouse.up();
  await settled(page);
  await expect(shown(page)).toHaveAccessibleName('Office 1 screen');
  await shown(page).click();
  await expect(page.locator('.solo .cap')).toContainText('Office 1');
});

test('Accumulate trackpad deltas and ignore scrolling in dialogs and inputs', async ({ start }) => {
  const r = await start({ scene: 'six' }), { page } = r;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await shown(page).first().hover();
  for (let i = 0; i < 3; i++) await page.mouse.wheel(0, -5.5);
  await expect(shown(page)).toHaveCount(6);
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -5.5);
  await expect(shown(page)).toHaveCount(4);
  await expect(page.locator('.wall.moving')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(shown(page)).toHaveCount(6);
  await page.locator('.box textarea').fill('test\n'.repeat(15));
  await page.locator('.box textarea').hover();
  await page.mouse.wheel(0, -66.7);
  await expect(shown(page)).toHaveCount(6);
  const top = (await page.locator('.foot').boundingBox())!.y;
  expect(await page.locator('.pc').evaluateAll((els, y) => els.every(el => el.getBoundingClientRect().bottom < y), top)).toBe(true);
  await page.locator('.box textarea').fill('');
  await page.locator('.demo-chip').click();
  await shown(page).first().hover();
  await page.mouse.wheel(0, -66.7);
  await expect(shown(page)).toHaveCount(6);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  await roll(page, -1, 4);
  await populate(r, 16);
  const name = page.locator('.pc .cap b').nth(2);
  await expect(name).toHaveText('Office 3');
  await expect.poll(() => name.evaluate(el => {
    const words = document.createRange();
    words.selectNodeContents(el);
    const text = words.getBoundingClientRect(), box = el.getBoundingClientRect();
    const need = el.parentElement!.querySelector('.need')!.getBoundingClientRect();
    return text.width > 0 && text.left >= box.left && text.right <= box.right && text.right <= need.left;
  })).toBe(true);
  await expect(page.locator('.pc .need')).toContainText('Needs your input');
});

test('Drop a sidebar task on a zoomed computer', async ({ start }) => {
  const { page, data } = await start({ scene: 'run' });
  await shown(page).nth(1).hover();
  await roll(page, -1, 1);
  const from = (await page.locator('.task', { hasText: 'Draft a speech' }).first().boundingBox())!;
  await page.mouse.move(from.x + 40, from.y + 12);
  await page.mouse.down();
  await page.mouse.move(820, 350, { steps: 8 });
  await expect(page.locator('.pc:not([inert]) .drop-here')).toContainText('List supplies');
  await page.mouse.up();
  await expect.poll(async () => (await talkTo(data)).tasks.find(t => t.id === 'welcome')?.computer).toBe('pc-2');
  await expect(shown(page)).toHaveCount(1);
});

test('Reuse canvases and resize each tile once per zoom', async ({ start }) => {
  const { page } = await start({ scene: 'many' });
  await expect(page.locator('.pc canvas')).toHaveCount(6);
  await shown(page).first().hover();
  const measured = page.evaluate(async () => {
    const canvases = [...document.querySelectorAll('canvas')], changes = canvases.map(() => 0);
    let resets = 0;
    const watch = new MutationObserver(list => { resets += list.length; });
    const resize = new ResizeObserver(entries => {
      for (const { target } of entries) changes[canvases.indexOf(target as HTMLCanvasElement)]!++;
    });
    for (const c of canvases) {
      watch.observe(c, { attributes: true, attributeFilter: ['width', 'height'] });
      resize.observe(c);
    }
    await new Promise<void>(done => document.addEventListener('wall-end', () => done(), { once: true }));
    watch.disconnect(); resize.disconnect();
    return { resets, replaced: canvases.filter(c => !c.isConnected).length, changes: changes.map(n => n - 1) };
  });
  const begin = Date.now();
  let steps = 0;
  do {
    await roll(page, -1, 4);
    await roll(page, 1, 6);
    steps += 2;
  } while (Date.now() - begin < 5000);
  await page.evaluate(() => document.dispatchEvent(new Event('wall-end')));
  const result = await measured;
  console.log('Zoom', steps, 'steps', result);
  expect(result.resets + result.replaced).toBe(0);
  for (const n of result.changes) expect(n > 0 && n <= steps).toBe(true);
});
