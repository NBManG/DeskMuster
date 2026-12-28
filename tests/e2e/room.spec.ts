import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { edges, plug } from './guest.ts';
import { expect, talkTo, test, type Running } from './app.ts';

const pic = (name: string) => process.env.DM_PICS ? { path: join(process.env.DM_PICS, `${name}.png`) } : {};
const send = ({ app }: Running, update: object) => app.evaluate(({ BrowserWindow }, u) => { BrowserWindow.getAllWindows()[0]!.webContents.send('update', u); }, update);
async function big({ app, page }: Running, width = 2560, height = 1392): Promise<void> {
  await expect(async () => {
    await app.evaluate(({ BrowserWindow }, [w, h]) => { BrowserWindow.getAllWindows()[0]!.setContentSize(w!, h!); }, [width, height]);
    expect(await page.evaluate(() => [innerWidth, innerHeight, devicePixelRatio])).toEqual([width, height, 1.5]);
  }).toPass();
}
const whole = (page: Page, selector: string) => page.locator(selector).evaluate((el) => {
  const words = document.createRange(); words.selectNodeContents(el);
  const at = words.getBoundingClientRect();
  for (let box: Element | null = el; box && box.tagName !== 'DIALOG'; box = box.parentElement) {
    const b = box.getBoundingClientRect();
    if (at.left < b.left - .5 || at.right > b.right + .5) return `${box.className || box.tagName} clips text from ${at.left} to ${at.right} within ${b.left} to ${b.right}`;
  }
  return at.width > 0 ? 'fits' : 'missing text';
});

test('Fit capacity and shortage labels when creating computers', async ({ start }) => {
  const r = await start({ scene: 'idle', scale: 1.5 });
  const { page } = r;
  await big(r);
  const { computers } = await talkTo(r.data), used = computers.reduce((n, c) => n + (c.state === 'on' ? c.spec.memory : 0), 0);
  await page.getByRole('button', { name: 'New computer' }).first().click();
  const free = page.locator('.mem>span');
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    for (const left of [1, 2, 12, -5, -12]) {
      await send(r, { memory: { total: 64, others: 64 - used - 3 - left } });
      await expect(free).toHaveText(left > 0 ? `${left} free` : `${-left} short`);
      expect(await whole(page, '.mem>span')).toBe('fits');
      if (left === 2) { await page.waitForTimeout(300); await page.screenshot(pic(`1-memory-${colorScheme}`)); }
    }
  }
  await free.evaluate((el) => { el.textContent = '12 GB still needed'; });
  expect(await whole(page, '.mem>span')).toBe('fits');
});

const GUEST = { width: 2560, height: 1440 };
async function live(r: Running, n: number, pixels: typeof GUEST | undefined = GUEST): Promise<void> {
  const { computers } = await talkTo(r.data);
  await send(r, { tasks: [], computers: computers.slice(0, n).map((c) => ({ ...c, state: 'on', task: null, clock: null, pixels, screen: { kind: 'live', pid: 1 } })) });
  await expect(r.page.locator('.pc')).toHaveCount(n);
}

for (const n of [1, 2]) test(`Fit ${n} frames at 150% on 4K without enlarging them`, async ({ start }) => {
  const r = await start({ scene: 'idle', scale: 1.5 });
  const { page } = r;
  await big(r);
  await live(r, n);
  await page.locator('.wall:not(.moving)').waitFor();
  const wide = () => page.locator('.pc .scr').evaluateAll((all) => all.map((el) => el.getBoundingClientRect().width * devicePixelRatio));
  const early = await wide();
  if (n === 1) expect(early[0]).toBeCloseTo(GUEST.width, 1);
  await plug(page, GUEST.width, GUEST.height);
  const fits = async () => {
    await expect(async () => {
      const all = await edges(page);
      expect(all).toHaveLength(n);
      for (const e of all) { expect(e.off).toBeLessThan(1.01); expect(e.kept).toBe(true); expect(e.width).toBeLessThanOrEqual(GUEST.width); }
    }).toPass({ timeout: 4000 });
    return edges(page);
  };
  const full = await fits();
  expect(await wide()).toEqual(early);
  if (n === 1) expect(full[0]!.width).toBe(GUEST.width);
  console.log(`${n} computers`, full);
  await page.waitForTimeout(400);
  await page.screenshot(pic(`2-wall-${n}`));

  await big(r, 1500, 900);
  await expect.poll(async () => (await edges(page))[0]!.width).toBeLessThan(full[0]!.width - 100);
  await fits();
  await big(r);
  await expect.poll(async () => (await edges(page))[0]!.width).toBe(full[0]!.width);
  await fits();

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 2560, height: 1392, deviceScaleFactor: 2, mobile: false });
  await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBeCloseTo(2, 5);
  if (n === 1) await expect.poll(async () => (await wide())[0]).toBeCloseTo(GUEST.width, 1);
  expect(await page.locator('.pc .scr').first().evaluate((el) => el.getBoundingClientRect().width)).toBeLessThan(1280.01);
});

test('Open a single computer at native size on 4K', async ({ start }) => {
  const r = await start({ scene: 'idle', scale: 1.5 });
  await big(r);
  await live(r, 1);
  await r.page.locator('.see').click();
  const wide = await r.page.locator('.solo .scr').evaluate((el) => (el as HTMLElement).offsetWidth);
  expect(Math.abs(wide - GUEST.width / 1.5)).toBeLessThan(1);
});

test('Show focus only for keyboard navigation in chat', async ({ start }) => {
  const r = await start({ scene: 'idle', scale: 1.5 });
  const { page } = r, box = page.locator('.box'), words = box.locator('textarea');
  await big(r);
  const look = async () => { await page.waitForTimeout(250); return box.evaluate((el) => { const s = getComputedStyle(el); return [s.backgroundColor, s.boxShadow, s.outlineStyle, getComputedStyle(el.querySelector('textarea')!, '::placeholder').color]; }); };
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.locator('.top b').first().click();
    await words.blur();
    await page.mouse.move(2, 2);
    const rest = await look();
    await words.hover();
    expect(await look()).toEqual(rest);
    await page.mouse.down();
    expect(await look()).toEqual(rest);
    await page.mouse.up();
    await expect(words).toBeFocused();
    expect(await look()).toEqual(rest);
    if (colorScheme === 'light') await page.screenshot(pic('3-box-clicked'));
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(words).toBeFocused();
    const tabbed = await look();
    expect([tabbed[0], tabbed[3]]).toEqual([rest[0], rest[3]]);
    expect(tabbed[1]).not.toBe(rest[1]);
    if (colorScheme === 'light') await page.screenshot(pic('3-box-keyboard'));
    const plus = box.locator('.ic'), color = () => plus.evaluate((el) => getComputedStyle(el).backgroundColor), before = await color();
    await expect(async () => { await page.mouse.move(2, 2); await plus.hover(); await page.waitForTimeout(250); expect(await color()).not.toBe(before); }).toPass();
  }
});

test('Open one file picker and remember its directory', async ({ start }) => {
  const r = await start({ scene: 'idle', scale: 1.5 });
  const { app, page } = r, plus = page.getByRole('button', { name: 'Attach files' });
  await big(r);
  type Seen = typeof globalThis & { asked: (string | undefined)[]; choose: (paths: string[]) => void };
  await app.evaluate(({ dialog }) => {
    const all = globalThis as Seen;
    all.asked = [];
    dialog.showOpenDialog = ((_win: unknown, o: { defaultPath?: string }) => { all.asked.push(o.defaultPath); return new Promise((ok) => { all.choose = (filePaths) => { ok({ canceled: !filePaths.length, filePaths }); }; }); }) as unknown as typeof dialog.showOpenDialog;
  });
  const asked = () => app.evaluate(() => (globalThis as Seen).asked), choose = (paths: string[]) => app.evaluate((_, p) => { (globalThis as Seen).choose(p); }, paths);
  const documents = await app.evaluate(({ app: a }) => a.getPath('documents'));
  await plus.click();
  await expect(plus).toHaveClass(/\bon\b/, { timeout: 200 });
  await page.waitForTimeout(250);
  await page.screenshot(pic('4-file-pressed'));
  await plus.click();
  expect(await asked()).toEqual([documents]);
  const folder = join(r.data, 'Materials');
  mkdirSync(folder);
  const files = ['Roster.xlsx', 'Notice.docx'].map(name => join(folder, name));
  for (const path of files) writeFileSync(path, 'attachment');
  await choose(files);
  await expect(page.locator('.chip')).toHaveText(['Roster.xlsx', 'Notice.docx']);
  await expect(plus).not.toHaveClass(/\bon\b/);
  await expect(page.getByLabel('Message the captain')).toBeFocused();
  await page.mouse.move(2, 2);
  await page.waitForTimeout(250);
  await page.screenshot(pic('4-file-chosen'));
  await plus.click();
  await expect.poll(asked).toEqual([documents, folder]);
  await choose([]);
  await expect(page.locator('.chip')).toHaveCount(2);
  await expect(plus).not.toHaveClass(/\bon\b/);
});

test('Show live activity and counts instead of a static plan', async ({ start }) => {
  const r = await start({ scene: 'run', scale: 1.5 });
  const { page } = r;
  await big(r);
  const { tasks, computers } = await talkTo(r.data), one = tasks.find((t) => t.state === 'working')!;
  const steps = ['View desktop', 'Open 2048', 'Keep playing 2048'].map((text, k) => ({ text, state: k ? 'todo' : 'doing', note: null }));
  const show = async (more: object, steady: object = {}, control = 'ai') => {
    await send(r, {
      tasks: [{ ...one, title: 'Play 2048', line: 'View desktop', steps, files: [], ...more, steady: { until: 'until I say stop', trips: 1, before: 0, far: '', looked: null, usd: .04, stopAt: 5, ...steady } }],
      computers: computers.map((c) => c.id === one.computer ? { ...c, control, clock: { spent: 79_000, since: null } } : { ...c, task: null, clock: null }),
    });
  };
  const it = page.locator('.task', { hasText: 'Play 2048' });
  await show({});
  await expect(it.locator('.sub')).toHaveText('Getting started');
  await show({}, { now: 'Press keys', did: 128 });
  await expect(it.locator('.sub')).toHaveText('Now working on “Press keys”');
  await expect(it.locator('time')).toHaveText('1:19');
  await it.locator('.hit').click();
  const card = page.locator('.task.open');
  const action = card.locator('.st:not(.u)');
  await expect(action).toHaveCount(1);
  await expect(action.locator('.what')).toHaveText('Now working on “Press keys”');
  await expect(action.locator('em')).toHaveText('128 actions');
  await expect(card.locator('.st.u')).toContainText(/tokens in, .+ out/);
  await expect(card).toContainText('Runs until you say stop');
  await expect(card).not.toContainText('View desktop');
  await page.mouse.move(2, 2);
  await page.waitForTimeout(400);
  await page.screenshot(pic('5-steady'));

  await show({}, { now: 'Press keys', did: 128 }, 'paused');
  await expect(card.locator('.what')).toHaveText('Last action “Press keys”');
  await expect(page.locator('.solo .cap')).toContainText('Paused');
  await expect(page.locator('.solo .cap')).not.toContainText('Step');

  await show({ state: 'asking', question: { kind: 'ask', text: 'The board is full. Start over?', options: ['Restart', 'No'] }, steps: steps.map((s, k) => k ? s : { ...s, state: 'asking', note: 'The board is full. Start over?' }) }, { now: 'Press keys', did: 128 });
  await expect(card).toContainText('The board is full. Start over?');
  await expect(card.getByRole('button', { name: 'Restart' })).toBeVisible();
  await expect(card).toContainText('128 actions');
  await expect(card).not.toContainText('View desktop');
  await page.waitForTimeout(400);
  await page.screenshot(pic('5-steady-asks'));
});
