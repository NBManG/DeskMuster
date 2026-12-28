import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, forward, talkTo, test } from './app.ts';

const group = (page: Page, name: string) => page.getByRole('region', { name });
const row = (page: Page, title: string) => page.locator('.task', { hasText: title }).first();
const said = (page: Page) => page.locator('.said');
const pic = (name: string) => process.env.DM_PICS ? { path: join(process.env.DM_PICS, `${name}.png`) } : {};

test('Complete the first run', async ({ start }) => {
  const { page, data } = await start({ scene: 'first' });
  await expect(page.getByRole('heading', { name: 'Connect a model, then create a computer' })).toBeVisible();

  await test.step('Route new users to key setup', async () => {
    await page.getByRole('button', { name: 'Create this computer' }).click();
    await expect(page.locator('.key input')).toBeFocused();
    await page.keyboard.type('sk-or-v1-test-SECRET-aaaaaaaaaaaa-demo');
    await page.keyboard.press('Enter');
    await expect(page.getByText('Connected')).toBeVisible();
    expect(await page.content()).not.toContain('aaaaaaaaaaaa');
  });

  await test.step('Create three computers from chat', async () => {
    await page.getByLabel('Message the captain').fill('Create three office computers');
    await page.keyboard.press('Enter');
    await expect(page.locator('.pc .scr')).toHaveCount(3);
    await forward(data, 8);
    await expect(page.locator('.pc').getByText('Idle')).toHaveCount(3);
  });

  await test.step('Split a request into four tasks', async () => {
    await page.locator('.demo-chip').click();
    await page.getByRole('button', { name: 'Fill in a sample task' }).click();
    await expect(page.locator('.chip')).toContainText('Guests.xlsx');
    await page.getByLabel('Message the captain').press('Enter');
    await expect(said(page)).toContainText('assign the other three tasks to separate computers');
    await expect(group(page, 'Up next').locator('.task')).toHaveCount(4);
    await forward(data, 1);
    await expect(group(page, 'In progress')).toContainText('Clean up the list');
    await forward(data, 22);
    await expect(group(page, 'In progress').locator('.task')).toHaveCount(3);
    await expect(group(page, 'Done')).toContainText('Clean up the list');
  });

  await test.step('Show results after the last answer', async () => {
    await forward(data, 25);
    await expect(group(page, 'Needs your input')).toContainText('Harvest Kitchen requires a $500 deposit');
    await group(page, 'Needs your input').getByRole('button', { name: 'Keep it' }).click();
    await expect(group(page, 'Needs your input')).toHaveCount(0);
    await expect(said(page)).toContainText('include Harvest Kitchen and note the deposit');
    await forward(data, 60);
    await expect(page.getByRole('heading', { name: '4 tasks done' })).toBeVisible();
    await expect(page.locator('.card')).toHaveCount(4);
    await page.locator('.card', { hasText: 'Itinerary.docx' }).click();
    await expect(page.getByRole('button', { name: 'Save to this PC', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Save to this PC', exact: true }).click();
    await expect(said(page)).toContainText('This is a demo, so there’s no real file');
  });
});

test('Assign, drag, prioritize and cancel a task', async ({ start }) => {
  const { page, data } = await start({ scene: 'run' });
  const next = group(page, 'Up next');

  await page.getByLabel('Message the captain').fill('When done, translate it into English');
  await page.getByRole('button', { name: /^Assign to/ }).click();
  await page.getByRole('menuitemradio', { name: /Office 1/ }).click();
  await page.keyboard.press('Enter');
  await expect(next).toContainText('Translate itinerary');
  await expect(row(page, 'Translate itinerary')).toHaveClass(/lit/);

  const from = await row(page, 'Draft a speech').boundingBox(), to = await page.locator('[data-pc=pc-2]').boundingBox();
  if (!from || !to) throw new Error('Nothing rendered');
  await page.mouse.move(from.x + 40, from.y + 12);
  await page.mouse.down();
  await page.mouse.move(to.x + 90, to.y + 90, { steps: 8 });
  await expect(page.locator('.drop-here')).toHaveText('Drop to queue after “List supplies”');
  await page.mouse.up();
  await expect(said(page)).toContainText('“Draft a speech” is assigned to Office 2 and will start after “List supplies”');
  await expect(page.locator('.open')).toHaveCount(0);
  expect((await talkTo(data)).tasks.find((t) => t.id === 'welcome')?.computer).toBe('pc-2');

  await page.mouse.move(from.x + 40, from.y - 20);
  await page.mouse.down();
  await page.mouse.move(to.x + 90, to.y + 90, { steps: 4 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.ghost')).toHaveCount(0);
  expect((await talkTo(data)).tasks.find((t) => t.id === 'park')?.computer).toBeNull();

  await row(page, 'Plan seating').locator('.hit').click();
  await page.getByRole('button', { name: 'Move to top' }).click();
  await expect(next.locator('.task').first()).toContainText('Plan seating');
  await row(page, 'Plan seating').getByRole('button', { name: 'Cancel task' }).click();
  await expect(next).not.toContainText('Plan seating');
});

test('Take over, add a note, hand back, pause and cancel', async ({ start }) => {
  const { page, data } = await start({ scene: 'run' });
  await row(page, 'Plan the visit').locator('.hit').click();
  await expect(page.locator('.solo')).toContainText('Office 1');
  await page.getByRole('button', { name: 'Take over' }).click();
  await expect(page.locator('.yours')).toContainText('You’re in control. The AI has stopped.');
  await expect(page.locator('.solo .cap')).toContainText('Paused at step 3. Continues when you hand it back.');
  await forward(data, 60);
  await expect(page.locator('.solo .cap')).toContainText('Paused at step 3');
  await page.getByRole('button', { name: 'Hand back to AI' }).click();
  await expect(page.locator('.yours')).toHaveCount(0);

  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible();
  await page.getByRole('button', { name: 'Resume' }).click();
  await forward(data, 15);
  await expect(row(page, 'Plan the visit')).toContainText('4/5');

  await page.locator('.solo').getByRole('button', { name: 'Cancel task' }).first().click();
  await expect(page.locator('.ask-pop:popover-open')).toContainText('You can find the progress and files under Canceled');
  await page.locator('.ask-pop:popover-open').getByRole('button', { name: 'Cancel task' }).click();
  await expect(page.locator('.wall')).toBeVisible();
  await expect(group(page, 'In progress')).not.toContainText('Plan the visit');
});

test('Reserve memory and start the next task on a new computer', async ({ start }) => {
  const { page, data } = await start({ scene: 'run' });
  await page.getByRole('button', { name: 'New computer', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New computer' });
  await expect(dialog).toContainText('Room for 3 more');
  await expect(dialog.locator('.mem>span')).toHaveText('8 free');
  await dialog.getByRole('button', { name: 'One more' }).click();
  await expect(dialog).toContainText('Names: Office 4, Office 5');
  await dialog.getByRole('radio', { name: /High performance/ }).click();
  await expect(dialog).toContainText('5 short');
  await expect(dialog.getByRole('button', { name: 'Create', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'One fewer' }).click();
  await dialog.getByRole('radio', { name: /Custom/ }).click();
  await dialog.getByRole('button', { name: 'Decrease memory' }).click();
  await dialog.getByRole('button', { name: 'Create', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  
  await forward(data, 5);
  await expect(said(page)).toContainText('Office 4 is ready. I’ll start “Book parking”');
  expect((await talkTo(data)).computers[3]?.spec).toMatchObject({ memory: 2, cores: 2 });
});

test('Warn about signed-in accounts and install controls on a custom image', async ({ start }) => {
  const { page, data } = await start({ scene: 'run' });
  await page.getByRole('button', { name: 'New computer', exact: true }).first().click();
  await page.getByRole('radio', { name: 'My own disk image' }).click();
  const create = page.getByRole('button', { name: 'Create', exact: true });
  await expect(page.getByText(/sites you’re signed in to/)).toBeVisible();
  await expect(page.getByText(/downloads about 300 MB/)).toBeVisible();
  await expect(page.getByText(/switches the desktop to Xfce and keeps your files and apps/)).toBeVisible();
  await expect(page.getByText(/Only use images you trust/)).toBeVisible();
  await expect(page.getByText('64-bit Debian 13.')).toBeVisible();
  await expect(page.getByText(/same ext4 partition/)).toBeVisible();
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await create.click();
  await row(page, 'Set up Office').locator('.hit').click();
  await expect(row(page, 'Set up Office')).toContainText('Copy the system');
  const download = row(page, 'Set up Office').getByText('Download and install components (about 300 MB)', { exact: true });
  await expect(download).toBeVisible();
  expect(await download.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await expect(page.locator('.solo .scr')).toContainText('Check the image file');
  await expect(page.locator('.solo')).toContainText('Setting up');
  await expect(page.locator('.solo').getByRole('button', { name: 'Cancel task' })).toHaveCount(0);
  await expect(row(page, 'Set up Office').getByRole('button', { name: 'Cancel task' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Take over', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Message the captain')).toHaveAttribute('placeholder', 'Assign a task now and it’ll start once setup is done');
  await forward(data, 47);
  await expect(row(page, 'Set up Office')).toContainText('129 MB of 324 MB');
  await forward(data, 1);
  await expect(page.locator('.solo .scr')).toContainText('194 MB of 324 MB');
});

for (const scale of [1, 1.25, 1.5]) test(`Fit six computers and long English steps at ${scale * 100}%`, async ({ start }) => {
  const { page, app, data } = await start({ scene: 'six', language: 'en', scale });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setBounds({ x: 0, y: 0, width: 1000, height: 680 }));
  await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([1000, 680]);
  const clipped = () => page.locator('.pc .cap > *, .cap > span, .ln.name > span, .what, button.b, button.to, .dlg label').evaluateAll(
    nodes => nodes.filter(n => {
      if (!n.clientWidth) return false;
      if (n.scrollWidth > n.clientWidth + 1 || n.scrollHeight > n.clientHeight + 1) return true;
      const cap = n.parentElement;
      if (!cap?.matches('.pc .cap')) return false;
      const r = n.getBoundingClientRect(), c = cap.getBoundingClientRect();
      return r.left < c.left - 1 || r.right > c.right + 1 || r.bottom > c.bottom + 1 || r.top < c.top - 1;
    }).map(n => n.textContent));
  await expect(page.locator('.pc .cap')).toHaveCount(6);
  await expect.poll(clipped).toEqual([]);
  await expect(page.locator('.pc .cap b')).toHaveCount(6);
  await expect.poll(() => page.locator('.pc .cap b').evaluateAll(names => names.filter(el => el.clientHeight > 20).map(el => el.textContent))).toEqual([]);
  await talkTo(data, 'demo', { scene: 'bad-key' });
  const message = page.locator('.said p span');
  await expect(message).toContainText('enter the same key again.');
  await expect.poll(() => message.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
  const bottom = await page.locator('.wall .pc').last().evaluate(el => el.getBoundingClientRect().bottom);
  expect((await message.boundingBox())!.y).toBeGreaterThan(bottom);
  await talkTo(data, 'demo', { scene: 'done' });
  await page.getByRole('button', { name: /^Done/ }).click();
  await expect(message).toContainText('All 8 tasks are done.');
  const results = page.locator('.on-results .scroll');
  await expect.poll(() => results.evaluate(el => el.getBoundingClientRect().bottom <= document.querySelector('.said')!.getBoundingClientRect().top)).toBe(true);
  await talkTo(data, 'demo', { scene: 'boot' });
  await row(page, 'Set up Company PC').locator('.hit').click();
  await expect(page.getByText('Download and install components (about 300 MB)')).toBeVisible();
  await expect.poll(clipped).toEqual([]);
  await page.getByRole('button', { name: 'All computers', exact: true }).click();
  await page.getByRole('button', { name: 'New computer', exact: true }).first().click();
  await page.getByRole('radio', { name: 'My own disk image' }).click();
  await expect.poll(clipped).toEqual([]);
});

for (const language of ['zh', 'en'] as const) test(`Wrap waiting text below the task name in ${language}`, async ({ start }) => {
  const { page, app } = await start({ scene: 'run', language });
  const name = page.locator('[data-task=seats] .hit');
  const title = name.locator('span'), after = name.locator('small');
  const at = (el: typeof title) => el.evaluate(e => e.getBoundingClientRect().top);
  const clipped = (el: typeof title) => el.evaluate(e => e.scrollWidth > e.clientWidth && getComputedStyle(e).textOverflow === 'ellipsis');
  expect((await at(after)) > (await at(title))).toBe(language === 'en');
  expect(await clipped(title)).toBe(false);
  await after.evaluate(e => { e.textContent = e.textContent!.repeat(8); });
  expect(await at(after)).toBeGreaterThan(await at(title));
  expect(await clipped(after)).toBe(true);
  await page.locator('[data-task=plan] .hit').click();
  const line = page.locator('.solo .now span'), busy = page.locator('.solo .busy');
  await expect(busy).toHaveText(/GB/);
  await expect(busy).toBeInViewport();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setBounds({ x: 0, y: 0, width: 1000, height: 680 }));
  await expect.poll(() => page.evaluate(() => innerWidth)).toBe(1000);
  await line.evaluate(e => { e.textContent = e.textContent!.repeat(Math.floor(e.parentElement!.clientWidth / e.getBoundingClientRect().width)); });
  await expect(busy).not.toBeInViewport();
  expect(await clipped(line)).toBe(false);
  await line.evaluate(e => { e.textContent = e.textContent!.repeat(10); });
  expect(await clipped(line)).toBe(true);
  expect(await line.evaluate(e => e.scrollHeight === e.clientHeight)).toBe(true);
});

test('Offer a next step for each error', async ({ start }) => {
  const { page } = await start({ scene: 'run' });
  const show = async (name: string) => { await page.locator('.demo-chip').click(); await page.getByRole('radio', { name, exact: true }).click(); };
  await show('Key stopped working');
  await expect(said(page)).toContainText('OpenRouter key isn’t working. It may be invalid, or the account may be out of credits');
  await page.getByRole('button', { name: 'Change key' }).click();
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await show('Offline');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(said(page)).toContainText('You’re back online');
  await show('A computer won’t start');
  await expect(page.locator('.msg')).toContainText('Virtualization is turned off');
  await show('A task got stuck');
  await page.locator('.side').getByRole('button', { name: 'Try again' }).click();
  await expect(group(page, 'In progress')).toContainText('Book parking');
  await show('Not enough memory');
  await page.getByRole('button', { name: 'New computer', exact: true }).click();
  await expect(page.locator('.dlg')).toContainText('Not enough memory. 1 GB free. Shut down a computer or choose lower specs.');
  await expect(page.locator('.dlg')).toContainText('Shut down a computer');
  await page.keyboard.press('Escape');
  await page.locator('.dlg').waitFor({ state: 'detached' });
  await show('Downloading system files');
  await expect(page.locator('.msg')).toContainText('1.2 of 2.2 GB');
});

test('Complete a task with the keyboard', async ({ start }) => {
  const { page } = await start({ scene: 'run' });
  await page.keyboard.press('Control+n');
  await expect(page.getByLabel('Message the captain')).toBeFocused();
  await page.keyboard.type('Write a notice');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('Book a room');
  await page.keyboard.press('Enter');
  await expect(group(page, 'Up next')).toContainText('Book a room');

  const reach = async (name: string | RegExp) => {
    const want = page.getByRole('button', { name }).first();
    for (let k = 0; k < 60; k++) {
      if (await want.evaluate((el) => el === document.activeElement)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error(`Tab could not reach ${String(name)}`);
  };
  await reach('Leave it out');
  expect(await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle)).toBe('solid');
  await page.keyboard.press('Enter');
  await expect(group(page, 'Needs your input')).toHaveCount(0);
  await reach('Office 2 screen');
  await page.keyboard.press('Enter');
  await expect(page.locator('.solo')).toContainText('Office 2');
  await page.keyboard.press('Escape');
  await expect(page.locator('.wall')).toBeVisible();
  await reach(/^Choose a model/);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitemradio', { name: 'Claude Opus 5.6' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Choose a model, GPT-6.3 Astra' })).toBeFocused();
});

test('Browse daily usage and open tasks with the keyboard', async ({ start }) => {
  const { page } = await start({ scene: 'run' });
  const line = page.getByRole('button', { name: /^Usage/ });
  await expect(line).toContainText('$2.64 today');
  await expect(page.getByRole('button', { name: 'Settings', exact: true })).toBeVisible();
  await line.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Usage' })).toBeVisible();
  const days = page.getByRole('group', { name: 'Last 7 days' }).getByRole('button');
  await expect(days).toHaveCount(7);
  await expect(days.last()).toHaveAttribute('aria-pressed', 'true');
  await expect(days.last()).toHaveAttribute('aria-label', /^Today: \$2\.64, .+ tokens in, /);
  await expect(page.locator('.use .big strong').first()).toHaveText('$2.64');

  await days.last().focus();
  await page.keyboard.press('Shift+Tab');
  await expect(days.nth(5)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(days.nth(5)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.use .big strong').first()).not.toHaveText('$2.64');
  await expect(page.locator('.use .big span').first()).toContainText(/^\w+day/);
  await expect(page.getByRole('table', { name: 'AI' })).toContainText('Deleted tasks');

  for (const name of ['CPU', 'Memory', 'C: drive']) await expect(page.getByRole('img', { name: new RegExp(`^${name}: Windows and other apps .+Office 1 .+Free `) })).toBeVisible();
  await days.last().click();
  const task = page.getByRole('table', { name: 'AI' }).getByRole('button').first(), title = await task.innerText();
  await task.click();
  await expect(page.locator('.use')).toHaveCount(0);
  await expect(page.getByRole('main')).toContainText(title);
});

test('Show cached usage while sampling memory', async ({ start }) => {
  const { app, page } = await start({ scene: 'run' });
  type Gates = { release: Record<string, () => void> };
  await app.evaluate(({ ipcMain }) => {
    const all = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    const was = all.get('usage')!, g = globalThis as unknown as Gates;
    g.release = {};
    let samples = 0;
    all.set('usage', async (...a) => {
      const part = String(a[2]);
      await new Promise<void>((done) => { g.release[part] = () => { delete g.release[part]; done(); }; });
      const value = await was(...a) as { load: { cpu: number } | null };
      if (part === 'load' && value.load && ++samples === 2) value.load.cpu = 93;
      return value;
    });
  });
  const release = async (part: string) => {
    await expect.poll(() => app.evaluate((_, key) => !!(globalThis as unknown as Gates).release[key], part)).toBe(true);
    await app.evaluate((_, key) => (globalThis as unknown as Gates).release[key]!(), part);
  };
  const button = page.getByRole('button', { name: /^Usage/ }), bars = page.locator('.use .bars'), days = page.locator('.use .days button');
  await button.click();
  await expect(page.getByRole('table', { name: 'This PC' })).toBeVisible();
  await expect(page.locator('.use .big strong').first()).toHaveText('$2.64');
  await expect(bars).toContainText('GB');
  await expect(days).toHaveCount(0);
  const memory = bars.locator('.share').nth(1), before = await memory.boundingBox();
  await release('days');
  await expect(days).toHaveCount(7);
  await expect(bars).not.toContainText('%');
  await release('load');
  await expect(bars).toContainText('%');
  expect(await memory.boundingBox()).toEqual(before);
  const previous = await bars.innerText();
  await page.keyboard.press('Escape');
  await expect(bars).toHaveCount(0);
  await button.click();
  await expect(days).toHaveCount(7);
  await expect(bars).toHaveText(previous, { useInnerText: true });
  await release('days');
  await release('load');
  await expect(bars).toContainText('93%');
});

test('Right-align long values and shrink usage bars', async ({ start }) => {
  const { app, page } = await start({ scene: 'run' });
  await app.evaluate(({ ipcMain }) => {
    const all = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers, was = all.get('usage') as (...a: unknown[]) => unknown;
    all.set('usage', async (...a) => {
      const got = structuredClone(await was(...a)) as { load: { disk: unknown } | null; days: { rows: { spent: { usd: number; about: boolean } }[] }[] };
      if (got.load) got.load.disk = { name: 'C', total: 1907, free: 293 };
      if (got.days.length) Object.assign(got.days.at(-1)!.rows[0]!.spent, { usd: 0.00197, about: true });
      return got;
    });
  });
  await page.getByRole('button', { name: /^Usage/ }).click();
  await expect(page.locator('.use .bars')).toContainText('1614 / 1907 GB');
  await expect(page.locator('.use .tab.ai')).toContainText('about <$0.01');
  const got = await page.evaluate(() => {
    const words = (e: Element) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect(); };
    const ends = (all: string) => [...document.querySelectorAll(all)].map((e) => Math.round(words(e).right));
    const spill = [...document.querySelectorAll('.use .tab.ai>div')].map((row) => { const cells = [...row.children]; return cells.slice(1).every((c, k) => !c.textContent || words(c).left >= Math.max(words(cells[k]!).right, cells[k]!.getBoundingClientRect().right) + 4); });
    const shares = [...document.querySelectorAll('.bars .share')];
    return { gaps: shares.map((s) => Math.round(words(s.nextElementSibling!).left - s.getBoundingClientRect().right)), widths: shares.map((s) => s.getBoundingClientRect().width), bars: ends('.bars>span'), ai: ends('.use .tab.ai>div>span:last-child'), spill };
  });
  await page.screenshot(pic('usage-long'));
  expect(Math.min(...got.gaps)).toBeGreaterThanOrEqual(8);
  expect(new Set(got.widths).size).toBe(1);
  expect(new Set(got.bars).size).toBe(1);
  expect(new Set(got.ai).size).toBe(1);
  expect(got.spill).not.toContain(false);
});

test('Match capacity estimates and stop polling when usage closes', async ({ start }) => {
  const { app, page } = await start({ scene: 'run' });
  await app.evaluate(({ ipcMain }) => {
    const all = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers, was = all.get('usage') as (...a: unknown[]) => unknown, g = globalThis as unknown as { asked: number };
    g.asked = 0;
    all.set('usage', (...a) => { g.asked++; return was(...a); });
  });
  const asked = () => app.evaluate(() => (globalThis as unknown as { asked: number }).asked);
  await page.waitForTimeout(2500);
  expect(await asked()).toBe(0);

  await page.getByRole('button', { name: /^Usage/ }).click();
  const n = Number(/Room for (\d+) more/.exec(await page.locator('.use .big strong').nth(1).innerText())?.[1]);
  expect(n).toBeGreaterThan(1);
  await expect(page.locator('.use .bars')).toContainText('%');
  await expect.poll(asked).toBeGreaterThan(2);
  await page.keyboard.press('Escape');
  await expect(page.locator('.use')).toHaveCount(0);
  await page.waitForTimeout(300);
  const then = await asked();
  await page.waitForTimeout(2500);
  expect(await asked()).toBe(then);

  await page.getByRole('button', { name: 'Office 1 screen' }).click();
  await expect(page.locator('.busy')).toHaveText(/^CPU \d+%, memory \d\.\d \/ \d+ GB$/);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'New computer', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New computer' }), more = dialog.getByRole('button', { name: 'One more' }), make = dialog.getByRole('button', { name: 'Create', exact: true });
  for (let k = 1; k < n; k++) await more.click();
  await expect(make).toBeEnabled();
  if (await more.isEnabled()) { await more.click(); await expect(make).toBeDisabled(); }
});

test('Show low credit even with the sidebar collapsed', async ({ start }) => {
  const { page } = await start({ scene: 'low-credit' });
  await expect(page.locator('.low').first()).toContainText('Usage');
  await expect(page.getByRole('button', { name: /^Usage/ })).toContainText('$0.86 left on key');
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await page.locator('.rail').getByRole('button', { name: /^Usage/ }).click();
  await expect(page.locator('.use')).toContainText('$0.86 left on your OpenRouter key');
});

test('Keep updates inside the six live frames', async ({ start }) => {
  const { page } = await start({ scene: 'many' });
  await expect(page.locator('canvas')).toHaveCount(6);
  await page.waitForTimeout(800);
  const seen = await page.evaluate(async () => {
    const frames = () => [...document.querySelectorAll('canvas')].map((c) => Number(c.dataset.frames));
    const before = frames();
    const outside: string[] = [];
    const watch = new MutationObserver((list) => { for (const m of list) { const at = m.target instanceof Element ? m.target : m.target.parentElement; if (!at?.closest('.scr')) outside.push(`${m.type} ${at?.className}`); } });
    watch.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    await new Promise((ok) => setTimeout(ok, 1500));
    watch.disconnect();
    return { outside, drew: frames().map((n, k) => n - (before[k] ?? 0)) };
  });
  expect(seen.outside).toEqual([]);
  for (const n of seen.drew) expect(n).toBeGreaterThan(5);
});

test('Show demo images and apps but hide unreleased updates', async ({ start }) => {
  const { page } = await start({ scene: 'idle' });
  await page.getByRole('button', { name: 'New computer' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New computer' });
  await dialog.getByRole('radio', { name: /Custom/ }).click();
  await expect(dialog.getByRole('checkbox')).toHaveCount(2);
  await dialog.getByRole('radio', { name: 'My own disk image' }).click();
  await expect(dialog.getByText(/Only use images you trust/)).toBeVisible();
  await expect(dialog.getByText('Custom images are unavailable')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('switch', { name: 'Automatic updates' })).toHaveCount(0);
  await expect(page.getByText(/This version can’t update itself/)).toBeVisible();
});

test('Fit boot errors in small tiles and show details on expansion', async ({ start, fake }) => {
  const { page, app, data } = await start({ fake });
  await talkTo(data, 'setKey', { provider: 'openrouter', key: 'sk-or-v1-test-good-demo' });
  await expect.poll(async () => { const s = await talkTo(data); return s.providers[0]?.state === 'ok' && s.memory.total > 0; }).toBe(true);
  await talkTo(data, 'createComputers', { name: 'Office 1', flag: 'teal', count: 6, spec: { cores: 2, memory: 2, disk: 40, apps: [] }, image: null });
  await expect.poll(async () => (await talkTo(data)).computers.filter((c) => c.state === 'on').length).toBe(6);
  await fake.ask('breakMachine', (await talkTo(data)).computers[5]?.id, 'failed');
  const cell = page.locator('.pc').nth(5).locator('.msg'), how = cell.locator('> small');
  await expect(cell).toContainText('Couldn’t start');
  const size = (w: number, h: number) => app.evaluate(({ BrowserWindow }, [a, b]) => { BrowserWindow.getAllWindows()[0]?.setContentSize(a, b); }, [w, h] as const);
  await size(1000, 680);
  await expect(how).toBeHidden();
  const box = await cell.boundingBox();
  for (const x of [cell.locator('> b'), cell.getByRole('button', { name: 'Try again' }), cell.getByRole('button', { name: 'Delete' })]) {
    const at = await x.boundingBox();
    expect(at && box && at.y >= box.y && at.y + at.height <= box.y + box.height && at.x >= box.x && at.x + at.width <= box.x + box.width).toBe(true);
  }
  await cell.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Its files and history will be permanently deleted. Finished results aren’t affected.')).toBeVisible();
  await page.getByRole('button', { name: 'Keep it', exact: true }).filter({ visible: true }).click();
  await size(1800, 1200);
  await expect(how).toBeVisible();
  await size(1000, 680);
  await page.getByRole('button', { name: 'Office 6 screen' }).click();
  await expect(page.locator('.solo .msg small')).toBeVisible();
});
