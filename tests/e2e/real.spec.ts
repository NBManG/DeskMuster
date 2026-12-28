import { mkdirSync, readFileSync, readdirSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ElectronApplication, Page } from '@playwright/test';
import { address, alive, expect, open, shut, talkTo, test, type FakeWorld } from './app.ts';

const KEY = 'sk-or-v1-test-good-demo';
const group = (page: Page, name: string) => page.getByRole('region', { name });
const row = (page: Page, title: string) => page.locator('.task', { hasText: title }).first();
const said = (page: Page) => page.locator('.said');
const say = async (page: Page, text: string) => { await page.getByLabel('Message the captain').fill(text); await page.keyboard.press('Enter'); };
const picks = (app: ElectronApplication, path: string) => app.evaluate(({ dialog }, at) => { dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [at] }); }, path);
const starts = async (w: FakeWorld) => (await w.log()).filter((l) => l.startsWith('start'));

async function ready(data: string, count: number): Promise<void> {
  await talkTo(data, 'setKey', { provider: 'openrouter', key: KEY });
  await expect.poll(async () => { const s = await talkTo(data); return s.providers[0]?.state === 'ok' && s.memory.total > 0; }).toBe(true);
  await talkTo(data, 'createComputers', { name: 'Office 1', flag: 'teal', count, spec: { cores: 2, memory: 4, disk: 40, apps: [] }, image: null });
  await expect.poll(async () => (await talkTo(data)).computers.filter((c) => c.state === 'on').length).toBe(count);
}

test('Set up two computers, run parallel tasks and save results', async ({ start, fake }) => {
  await fake.ask('set', { speed: 250 });
  const { page, app, data } = await start({ fake });
  await expect(page.locator('.demo-chip')).toHaveCount(0);

  await test.step('Enter a key', async () => {
    await page.getByRole('button', { name: 'Create this computer' }).click();
    await expect(page.locator('.key input')).toBeFocused();
    await page.keyboard.type(KEY);
    await page.keyboard.press('Enter');
    await expect(page.getByText('Connected')).toBeVisible();
  });
  await test.step('Create two computers from chat', async () => {
    await say(page, 'Create two office computers');
    await expect(page.locator('.pc').getByText('Idle')).toHaveCount(2);
  });
  await test.step('Finish the list before running two dependent tasks in parallel', async () => {
    const list = join(fake.dir, 'Clients.xlsx');
    writeFileSync(list, 'Alex Sam Alex');
    await picks(app, list);
    await page.getByRole('button', { name: 'Attach files' }).click();
    await expect(page.locator('.chip')).toContainText('Clients.xlsx');
    await say(page, 'Use the attached list to prepare for 20 visiting clients next Wednesday.');
    await expect(said(page)).toContainText('Three tasks');
    await expect(group(page, 'In progress')).toContainText('Remove duplicates');
    await expect(group(page, 'Up next').locator('.task')).toHaveCount(2);
    await expect(group(page, 'In progress').locator('.task')).toHaveCount(2);
    expect(new Set((await talkTo(data)).tasks.filter((t) => t.state === 'working').map((t) => t.computer)).size).toBe(2);
  });
  await test.step('Answer a question', async () => {
    await expect(group(page, 'Needs your input')).toContainText('Meadow Cafe requires a $500 deposit');
    await row(page, 'Compare restaurants').click();
    await say(page, 'Include it.');
    await expect(group(page, 'Needs your input')).toHaveCount(0);
  });
  await test.step('Return a task for revision and finish', async () => {
    await expect(group(page, 'Done').locator('.task')).toHaveCount(3, { timeout: 10_000 });
    await page.getByRole('button', { name: 'Done 3', exact: true }).click();
    await expect(page.getByRole('heading', { name: '3 tasks done' })).toBeVisible();
    await expect(said(page)).toContainText('All 3 tasks are done. I checked every one.');
    const talk = (await talkTo(data)).talk.map((m) => m.text);
    expect(talk).toContain('I checked “Supply list” and sent it back. The list is short two gifts.');
    expect(await starts(fake)).toHaveLength(4);
  });
  await test.step('Save to a local folder', async () => {
    const out = join(fake.dir, 'My files');
    mkdirSync(out);
    writeFileSync(join(out, 'Supplies.xlsx'), 'existing');
    await picks(app, out);
    await page.locator('.card', { hasText: 'Supplies' }).first().click();
    await page.getByRole('button', { name: 'Save to this PC', exact: true }).click();
    await expect.poll(() => readdirSync(out).sort()).toEqual(['Supplies (2).xlsx', 'Supplies.xlsx']);
    expect(readFileSync(join(out, 'Supplies (2).xlsx'), 'utf8')).toContain('Gifts 22 65 1430');
    expect(readFileSync(join(out, 'Supplies.xlsx'), 'utf8')).toBe('existing');
  });
  await test.step('Keep credentials out of the page, files and process arguments', async () => {
    expect(await page.content()).not.toContain(KEY);
    for (const f of readdirSync(data, { recursive: true, withFileTypes: true })) if (f.isFile()) expect(readFileSync(join(f.parentPath, f.name)).includes(KEY), f.name).toBe(false);
    for (const pid of readdirSync('/proc').filter((x) => /^\d+$/.test(x))) for (const what of ['cmdline', 'environ']) { let text = ''; try { text = readFileSync(`/proc/${pid}/${what}`, 'utf8'); } catch { /* The process may have exited. */ } expect(text.includes(KEY)).toBe(false); }
  });
});

test('Keep working after window loss and reconnect after a backend crash', async ({ fake }) => {
  await fake.ask('set', { speed: 700 });
  const first = await open({ fake });
  await ready(first.data, 1);
  await say(first.page, 'Prepare Long draft A');
  await expect(row(first.page, 'Long draft A')).toContainText('1/9');
  const { pid } = address(first.data);

  await first.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.close(); });
  expect(await first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(false);
  expect(alive(pid)).toBe(true);

  const gone = new Promise((ok) => first.ui.once('exit', ok));
  process.kill(first.ui.pid as number, 'SIGKILL');
  await gone;
  const done = async () => (await talkTo(first.data)).tasks[0]?.steps.filter((s) => s.state === 'done').length ?? 0;
  const at = await done();
  await expect.poll(done).toBeGreaterThan(at);
  expect(address(first.data).pid).toBe(pid);

  const second = await open({ fake });
  try {
    await expect(row(second.page, 'Long draft A')).toContainText(/[3-9]\/9/);
    process.kill(pid, 'SIGKILL');
    await expect.poll(() => { try { const now = address(second.data).pid; return now !== pid && alive(now); } catch { return false; } }, { timeout: 8000 }).toBe(true);
    await expect(second.page.getByRole('heading', { name: '1 task done' }).or(group(second.page, 'Done').getByText('Long draft A'))).toBeVisible({ timeout: 12_000 });
    expect(await starts(fake)).toHaveLength(1);
    expect((await fake.log()).filter((l) => /^(boot|off|close)/.test(l))).toHaveLength(1);
  } finally { await shut(second); }
});

test('Restart work after quitting and reconnect after sleep', async ({ fake }) => {
  await fake.ask('set', { speed: 0 });
  const first = await open({ fake });
  await ready(first.data, 1);
  await say(first.page, 'Prepare Long draft A');
  await expect.poll(() => starts(fake)).toHaveLength(1);
  await say(first.page, 'Prepare Draft B');
  await expect(group(first.page, 'Up next')).toContainText('Draft B');
  await first.app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.webContents.send('quit-asked'); });
  const gone = new Promise((ok) => first.ui.once('exit', ok));
  await first.page.getByRole('dialog', { name: 'Quit DeskMuster?' }).getByRole('button', { name: 'Quit', exact: true }).click();
  await gone;
  await expect.poll(async () => (await fake.log()).at(-1)).toBe('close');

  const second = await open({ fake });
  try {
    await expect(row(second.page, 'Long draft A')).toContainText('Starting over after a restart');
    await expect(group(second.page, 'Up next')).toContainText('Draft B');
    await expect.poll(() => starts(fake)).toHaveLength(2);
    await fake.ask('set', { speed: 150 });
    await fake.ask('drop');
    await second.app.evaluate(({ powerMonitor }) => { powerMonitor.emit('resume'); });
    await expect(second.page.getByRole('heading', { name: '2 tasks done' })).toBeVisible({ timeout: 12_000 });
    expect(await starts(fake)).toHaveLength(3);
  } finally { await shut(second); }
});

test('Expand commands for approval and flag unverified steps', async ({ start, fake }) => {
  const { page, data } = await start({ fake });
  await ready(data, 2);
  await say(page, 'Upload the text files.');
  await expect(group(page, 'Needs your input').locator('.sub')).toHaveText('May I send these files to https://example.com/up?');
  const command = page.getByRole('button', { name: 'Show full command' }), tall = async () => (await command.boundingBox())?.height ?? 0;
  expect(await tall()).toBeLessThan(30);
  await page.locator('.list').screenshot({ path: 'out/command-one-line.png' });
  await command.click();
  await expect(command).toHaveAttribute('aria-expanded', 'true');
  expect(await tall()).toBeGreaterThan(60);
  await expect(command).toContainText('done');
  await page.locator('.list').screenshot({ path: 'out/command-all.png' });
  await say(page, 'Use a formula for the total.');
  await expect.poll(async () => (await talkTo(data)).tasks.find((t) => t.title === 'Hidden formula')?.state).toBe('done');
  await row(page, 'Hidden formula').click();
  await expect(page.locator('.solo .cap')).toContainText('whether a formula calculates the total');
  await expect(page.locator('.task.open .st', { hasText: 'Complete the request' }).locator('.ring')).toHaveCount(1);
  await page.screenshot({ path: 'out/unsure.png' });
});

test('Wait for the initial answer before starting work', async ({ start, fake }) => {
  const { page, data } = await start({ fake });
  await ready(data, 2);
  await say(page, 'Ask me before preparing Notice');
  await expect(group(page, 'Needs your input').locator('.sub')).toHaveText('Who should I list as the contact?');
  await expect.poll(async () => (await talkTo(data)).tasks.find((t) => t.title === 'No question')?.state).toBe('done');
  expect(await starts(fake)).toHaveLength(1);
  await row(page, 'Notice').locator('.hit').click();
  const open = page.locator('.task.open');
  await expect(open).toContainText('Who should I list as the contact?');
  await expect(open.getByRole('button', { name: 'Cancel' })).toBeVisible();
  await expect(page.getByLabel('Message the captain')).toHaveAttribute('placeholder', 'Or type your answer');
  await page.screenshot({ path: 'out/ask-first.png' });
  await say(page, 'Use Jordan');
  await expect.poll(async () => (await talkTo(data)).tasks.find((t) => t.title === 'Notice')?.state).toBe('done');
  expect(await starts(fake)).toHaveLength(2);
});

test('Show a newly available key without interrupting edits', async ({ start, fake }) => {
  const { page, data } = await start({ fake });
  const input = page.locator('#first-key input, input#first-key'), field = page.locator('.field.key');
  await expect(input).toBeVisible();
  const note = page.getByText('Works with models from many providers. Stored only in Windows Credential Manager.');
  expect(await note.evaluate((e) => e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight))).toBeLessThan(2.5);
  await talkTo(data, 'setKey', { provider: 'openrouter', key: KEY });
  await expect(field).toContainText('Connected');
  await expect(field).toContainText('…');
  await expect(input).toHaveCount(0);
  await page.screenshot({ path: 'out/first-key-later.png' });
  await field.click();
  await input.fill('partial-test');
  await talkTo(data, 'setKey', { provider: 'openrouter', key: KEY });
  await expect.poll(async () => (await talkTo(data)).providers[0]?.state).toBe('ok');
  await expect(input).toHaveValue('partial-test');
  await page.keyboard.press('Escape');
  await expect(field).toContainText('Connected');
});

test('Keep the draft when a key arrives during setup', async ({ start, fake }) => {
  const { page, data } = await start({ fake });
  const input = page.locator('input#first-key');
  await input.pressSequentially('edited-test');
  await talkTo(data, 'setKey', { provider: 'openrouter', key: KEY });
  await expect.poll(async () => (await talkTo(data)).providers[0]?.state).toBe('ok');
  await expect(input).toHaveValue('edited-test');
});

test('Link to a stopped computer from the sidebar and notification', async ({ start, fake }) => {
  const { page, data } = await start({ fake });
  await ready(data, 2);
  const [one, two] = (await talkTo(data)).computers;
  await page.locator(`[data-pc="${one?.id}"] .see`).click();
  const down = page.locator('.top .down');
  await expect(page.locator('.top .back')).toHaveCount(1);
  await fake.ask('breakMachine', two?.id, 'failed');
  await expect(down).toHaveText('Problem with Office 2');
  await expect(said(page)).toContainText('Office 2 shut down unexpectedly');
  await page.screenshot({ path: 'out/down.png' });
  await down.click();
  await expect(down).toHaveCount(0);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(async () => (await talkTo(data)).computers.filter((c) => c.state === 'on').length).toBe(2);
});

const inside = (app: ElectronApplication, code: string) => app.evaluate(({ BrowserWindow }, js) => BrowserWindow.getAllWindows()[0]?.webContents.executeJavaScript(js) as Promise<unknown>, code);
async function stillHears(app: ElectronApplication, data: string, fake: FakeWorld): Promise<void> {
  const screens = () => inside(app, "document.querySelector('.wall')?.innerText ?? ''");
  expect(await screens()).toContain('Idle');
  await fake.ask('breakMachine', (await talkTo(data)).computers[0]?.id, 'failed');
  await expect.poll(screens).toContain('Try again');
  expect(await inside(app, 'location.href')).toBe('app://ui/index.html');
}

test('Block external navigation and keep receiving updates', async ({ start, fake }) => {
  const { app, page, data } = await start({ fake });
  await ready(data, 1);
  await expect(page.locator('.pc').getByText('Idle')).toHaveCount(1);
  await inside(app, "location.href = 'https://example.com/'; new Promise((ok) => setTimeout(ok, 500))");
  await stillHears(app, data, fake);
});

test('Drop files on a frame or draft without losing text', async ({ start, fake }) => {
  const { app, page, data } = await start({ fake });
  await ready(data, 1);
  await expect(page.locator('.pc').getByText('Idle')).toHaveCount(1);
  await page.getByLabel('Message the captain').fill('unfinished draft');
  const file = join(fake.dir, 'Dropped file.txt'), photo = join(fake.dir, 'Photo.PNG');
  writeFileSync(file, 'Hello'); writeFileSync(photo, 'image');
  const cdp = await page.context().newCDPSession(page);
  const drag = (type: 'dragEnter' | 'dragOver' | 'dragCancel' | 'drop', y: number, path: string) =>
    cdp.send('Input.dispatchDragEvent', { type, x: 900, y, data: { items: [], files: [path], dragOperationsMask: 1 } });
  for (const [y, path, end] of [[300, file, 'dragCancel'], [300, file, 'drop'], [830, photo, 'drop']] as const) {
    await drag('dragEnter', y, path);
    await drag('dragOver', y, path);
    await expect(page.locator('.box.over')).toBeVisible();
    await drag(end, y, path);
    await expect(page.locator('.box.over')).toHaveCount(0);
    if (end === 'dragCancel') await expect(page.locator('.chip')).toHaveCount(0);
  }
  await expect(page.locator('.chip')).toHaveText(['Dropped file.txt', 'Photo.PNG']);
  expect(await inside(app, "document.querySelector('textarea').value")).toBe('unfinished draft');
  await stillHears(app, data, fake);
});

test('Send files from both pickers and ignore folders', async ({ start, fake }) => {
  const { app, page, data } = await start({ fake });
  await ready(data, 1);
  const file = join(fake.dir, 'Roster.XLSX'), other = join(fake.dir, 'Visit.txt'), folder = join(fake.dir, 'Whole folder');
  writeFileSync(file, 'A B'); writeFileSync(other, 'Itinerary'); mkdirSync(folder); writeFileSync(join(folder, 'Ignore.txt'), 'inside');
  await picks(app, file);
  await page.getByRole('button', { name: 'Attach files' }).click();
  await expect(page.locator('.chip')).toHaveText('Roster.XLSX');
  await page.keyboard.press('Control+,');
  await expect(page.locator('.prefs')).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', {
    type, x: 90, y: 300, data: { items: [], files: [folder, other], dragOperationsMask: 1 },
  });
  await expect(said(page)).toContainText('Folders');
  await expect(page.locator('.chip')).toHaveText(['Roster.XLSX', 'Visit.txt']);
  await say(page, 'Write a welcome using the attachment');
  await expect.poll(async () => (await talkTo(data)).talk.some(m => m.text === 'Write a welcome using the attachment')).toBe(true);
  await expect(page.locator('.chip')).toHaveCount(0);
  const given = join(data, 'given');
  const received = readdirSync(given).flatMap(id => readdirSync(join(given, id)).map(f => [f, readFileSync(join(given, id, f), 'utf8')]));
  expect(received.sort()).toEqual([['Roster.XLSX', 'A B'], ['Visit.txt', 'Itinerary']]);
});

test('Name files over 200 MB on drop and check again before sending', async ({ start, fake }) => {
  const { app, page, data } = await start({ fake });
  await ready(data, 1);
  const path = join(fake.dir, 'Large.csv'), small = join(fake.dir, 'Small.csv');
  writeFileSync(path, ''); truncateSync(path, 200_000_001);
  writeFileSync(small, 'attachment');
  await page.getByLabel('Message the captain').fill('Check files');
  const cdp = await page.context().newCDPSession(page);
  for (const how of ['pick', 'drop']) {
    if (how === 'drop') {
      for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', {
        type, x: 550, y: 300, data: { items: [], files: [path, small], dragOperationsMask: 1 },
      });
    } else {
      await picks(app, path);
      await page.getByRole('button', { name: 'Attach files' }).click();
    }
    await expect(said(page)).toContainText('“Large.csv” is over 200 MB and can’t be attached');
    await expect(page.getByLabel('Message the captain')).toHaveValue('Check files');
    await expect(page.locator('.chip')).toHaveCount(how === 'drop' ? 1 : 0);
    await said(page).getByRole('button').click();
  }
  await expect(page.locator('.chip')).toHaveText('Small.csv');
  truncateSync(small, 200_000_001);
  await say(page, 'Check files');
  await expect(said(page)).toContainText('“Small.csv” is over 200 MB and can’t be attached');
  await expect(page.getByLabel('Message the captain')).toHaveValue('Check files');
  await expect(page.locator('.chip')).toHaveText('Small.csv');
  expect((await talkTo(data)).talk.at(-1)?.text).toContain('“Small.csv” is over 200 MB');
  expect((await talkTo(data)).tasks).toEqual([]);
});

test('Restore updates and title bar after a renderer crash during a dialog', async ({ start, fake }) => {
  const { app, page, data } = await start({ fake });
  await ready(data, 1);
  await page.getByRole('button', { name: 'New computer' }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0] as Electron.BrowserWindow, set = w.setTitleBarOverlay.bind(w); w.setTitleBarOverlay = (o) => { (globalThis as unknown as { tone: unknown }).tone = o.symbolColor; set(o); }; w.webContents.forcefullyCrashRenderer(); });
  await expect.poll(() => inside(app, "document.querySelector('.wall')?.innerText ?? ''").catch(() => ''), { timeout: 20_000 }).toContain('Idle');
  expect(['#1a1a1a', '#ececec']).toContain(await app.evaluate(() => (globalThis as unknown as { tone: unknown }).tone));
  await stillHears(app, data, fake);
});

test('Explain inaccessible history and retry automatically', async ({ start, fake }) => {
  mkdirSync(fake.data, { recursive: true });
  const path = join(fake.data, 'deskmuster.db'), version = (n: number) => { const db = new DatabaseSync(path); db.exec(`PRAGMA user_version = ${n}`); db.close(); };
  version(2);
  const { page, data } = await start({ fake });
  await expect(said(page)).toContainText('saved by a newer version of DeskMuster');
  await expect(page.getByText('Starting DeskMuster')).toHaveCount(0);
  await page.screenshot({ path: join('test-results', 'cannot-open.png') });
  expect(readdirSync(data).filter((f) => f.includes('broken'))).toEqual([]);
  version(0);
  await expect(said(page)).toHaveCount(0);
  await ready(data, 1);
  await expect(page.locator('.pc').getByText('Idle')).toHaveCount(1);
});

test('Show what survived a corrupt history file and where to find it', async ({ start, fake }) => {
  mkdirSync(fake.data, { recursive: true });
  writeFileSync(join(fake.data, 'deskmuster.db'), 'invalid database'.repeat(1000));
  const { page } = await start({ fake });
  await expect(said(page)).toBeVisible();
  await expect(said(page)).toContainText(/earlier tasks and messages couldn’t be opened.*computers and finished files are still here.*old records are kept in .*deskmuster\.db\.broken-\d+/);
});

test('Reject approval after the recipient changes', async ({ start, fake }) => {
  const { page, data } = await start({ fake });
  await ready(data, 2);
  await say(page, 'Send an email to the team.');
  await expect(group(page, 'Needs your input')).toContainText('Send email');
  await row(page, 'Send email').click();
  const allowed = async () => (await fake.log()).filter((l) => l.startsWith('answer') && l.includes('"allow":true')).length;
  for (const to of ['Any computer', 'Office 2']) {
    await page.getByRole('button', { name: /^Assign to/ }).click();
    await page.locator('.who-pop').getByText(to, { exact: true }).click();
    await say(page, 'Allow');
    await expect(page.getByLabel('Message the captain')).toHaveValue('');
    await page.waitForTimeout(400);
    expect(await allowed()).toBe(0);
  }
  await say(page, 'Allow');
  await expect.poll(allowed).toBe(1);
});

test('Keep questions and actions visible on collapsed cards', async ({ start, fake }) => {
  await fake.ask('set', { speed: 60 });
  const { page, data } = await start({ fake });
  await ready(data, 2);
  for (const [n, title, options] of [['1', 'Send email', ['Allow', 'Don’t allow']], ['2', 'Bad totals', ['Accept as is', 'Send it back', 'Cancel task']]] as const) {
    await talkTo(data, 'tell', { text: `Prepare ${title} on Office ${n}`, to: null, task: null, files: [] });
    await expect.poll(async () => (await talkTo(data)).tasks.find((t) => t.title === title)?.state, { timeout: 15_000 }).toBe('asking');
    const question = (await talkTo(data)).tasks.find((t) => t.title === title)?.question?.text ?? 'missing';
    const seen = async (how: string) => {
      await expect(row(page, title).getByText(question)).toBeVisible();
      for (const o of options) await expect(row(page, title).getByRole('button', { name: o, exact: true })).toBeVisible();
      const edge = (await page.locator('.side').boundingBox())!;
      for (const o of options) { const at = (await row(page, title).getByRole('button', { name: o, exact: true }).boundingBox())!; expect(at.x + at.width).toBeLessThan(edge.x + edge.width - 8); }
      if (process.env.SHOTS) { await page.waitForTimeout(400); await page.screenshot({ path: join(process.env.SHOTS, `${title}-${how}.png`) }); }
    };
    await seen('collapsed');
    await row(page, title).locator('.hit').click();
    if (n === '2') {
      await expect(row(page, title).locator('.what').filter({ hasText: 'Needs your input' })).toBeVisible();
      await expect(row(page, title).locator('.st.f:not(.u) small')).toHaveText('Unfinished');
      expect((await talkTo(data)).tasks.find((t) => t.title === title)?.files[0]?.state).toBe('unfinished');
    }
    await seen('expanded');
    await expect(page.locator('.solo').getByRole('button', { name: 'Cancel task' })).toHaveCount(n === '2' ? 0 : 1);
    await row(page, title).locator('.hit').click();
  }
});

test('Match custom image options to available features', async ({ start, fake }) => {
  const { page, data } = await start({ fake });
  await talkTo(data, 'setKey', { provider: 'openrouter', key: KEY });
  await expect.poll(async () => { const s = await talkTo(data); return s.providers[0]?.state === 'ok' && s.memory.total > 0; }).toBe(true);
  const dialog = page.getByRole('dialog', { name: 'New computer' }), make = dialog.getByRole('button', { name: 'Create', exact: true });

  await test.step('Choose a custom image without credentials', async () => {
    await page.getByRole('button', { name: 'Use my own disk image' }).click();
    await expect(dialog.getByText(/Only use images you trust/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Choose file' })).toBeVisible();
    await expect(dialog.getByLabel('Account on the image')).toHaveCount(0);
    await expect(dialog.locator('input[type=password]')).toHaveCount(0);
    await expect(make).toBeDisabled();
  });
  await test.step('Require 20 GB and omit bundled apps', async () => {
    await dialog.getByRole('radio', { name: 'Built-in Debian 13' }).click();
    await expect(make).toBeEnabled();
    await dialog.getByRole('radio', { name: /Custom/ }).click();
    await expect(dialog.getByText('Preinstalled apps')).toHaveCount(0);
    await expect(dialog.getByRole('checkbox')).toHaveCount(0);
    const less = dialog.getByRole('button', { name: 'Decrease disk' });
    await less.click(); await less.click();
    await expect(dialog.getByRole('group', { name: 'Disk' })).toContainText('20 GB');
    await expect(less).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
  });
  await test.step('Switch images during computer creation', async () => {
    await page.getByRole('button', { name: 'Change specs' }).click();
    await dialog.getByRole('radio', { name: 'My own disk image' }).click();
    await expect(dialog.getByRole('button', { name: 'Choose file' })).toBeVisible();
    await expect(make).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
  });
  await test.step('Show the version without an update toggle', async () => {
    await page.getByRole('button', { name: 'Settings' }).click();
    const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
    await expect(page.getByText('This version can’t update itself. You’ll need to install new versions yourself.')).toBeVisible();
    await expect(page.getByText(version, { exact: true })).toBeVisible();
    await expect(page.getByRole('switch')).toHaveCount(0);
    await expect(page.getByText('Up to date')).toHaveCount(0);
  });
});

test('Ignore duplicate create and start requests during memory checks', async ({ start, fake }) => {
  const { page, data } = await start({ fake });
  await ready(data, 1);
  const boots = async () => (await fake.log()).filter((l) => l.startsWith('boot ')).length, first = await boots();
  const count = async () => (await talkTo(data)).computers.length;
  await fake.ask('set', { measuring: 700 });

  await test.step('Create a computer', async () => {
    await page.getByRole('button', { name: 'New computer' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New computer' }), make = dialog.getByRole('button', { name: 'Create', exact: true });
    await expect(make).toBeEnabled();
    await make.evaluate((b: HTMLButtonElement) => { b.click(); });
    await make.evaluate((b: HTMLButtonElement) => { b.click(); });
    await expect(make).toBeDisabled();
    await expect(make.locator('.spin')).toBeVisible();
    await page.screenshot({ path: 'out/asking-create.png' });
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeEnabled();
    await expect(dialog).toHaveCount(0);
    await expect.poll(boots).toBe(first + 1);
    expect(await count()).toBe(2);
  });
  await test.step('Dismiss creation without navigating away on completion', async () => {
    await page.getByRole('button', { name: 'New computer' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New computer' });
    await dialog.getByRole('button', { name: 'Create', exact: true }).click();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect.poll(count).toBe(3);
    await expect.poll(boots).toBe(first + 2);
    await expect(page.getByText('This version can’t update itself. You’ll need to install new versions yourself.')).toBeVisible();
  });
  await test.step('Start a computer', async () => {
    const id = (await talkTo(data)).computers[0]?.id ?? '';
    await talkTo(data, 'shutDown', { computer: id });
    await expect.poll(async () => (await talkTo(data)).computers[0]?.state).toBe('off');
    await page.getByRole('button', { name: /All computers/ }).first().click();
    const on = page.locator(`[data-pc="${id}"]`).getByRole('button', { name: 'Start' });
    await twice(page, 'Start', 150);
    await expect(on).toBeDisabled();
    await expect(on.locator('.spin')).toBeVisible();
    await page.screenshot({ path: 'out/asking-start.png' });
    await expect.poll(boots).toBe(first + 3);
    await expect(page.locator('.solo')).toHaveCount(0);
  });
});

async function twice(page: Page, name: string, gap: number): Promise<void> {
  const b = page.getByRole('button', { name, exact: true }).first();
  await expect(b).toBeVisible();
  const at = await b.boundingBox();
  if (!at) throw new Error(`Missing ${name}`);
  const x = at.x + at.width / 2, y = at.y + at.height / 2;
  await page.mouse.click(x, y);
  await page.waitForTimeout(gap);
  await page.mouse.click(x, y);
}

for (const [say, allow] of [['Allow', true], ['Don’t allow', false]] as const) {
  test(`Send one reply when clicking ${say} twice`, async ({ start, fake }) => {
    const { page, data } = await start({ fake });
    await ready(data, 1);
    await talkTo(data, 'tell', { text: 'Send an email to the team.', to: null, task: null, files: [] });
    await expect.poll(async () => (await talkTo(data)).tasks[0]?.state).toBe('asking');
    const mine = async () => (await talkTo(data)).talk.filter((m) => m.from === 'user').map((m) => m.text).slice(1);
    const sent = async () => (await fake.log()).filter((l) => l.startsWith('answer '));
    const both = page.getByRole('button', { name: say, exact: true });
    await fake.ask('set', { deaf: true });
    await both.first().click();
    await expect(page.getByText('You can’t do that yet')).toBeVisible();
    await expect(both.first()).toBeEnabled();
    expect(await sent()).toEqual([]);
    const before = (await mine()).length;
    await fake.ask('set', { deaf: false, answering: 500 });
    await twice(page, say, 150);
    const all = await page.getByRole('button', { name: /^(?:Allow|Don’t allow)$/ }).all();
    expect(all.length).toBeGreaterThanOrEqual(2);
    for (const b of all) await expect.soft(b).toBeDisabled({ timeout: 100 });
    await page.screenshot({ path: `out/asking-answer-${String(allow)}.png` });
    await expect.poll(async () => (await sent()).length).toBe(1);
    await page.waitForTimeout(1000);
    expect.soft((await mine()).slice(before)).toEqual([say]);
    expect(await sent()).toEqual([expect.stringContaining(`"allow":${String(allow)}`)]);
    await expect(page.getByText('You can’t do that yet')).toHaveCount(0);
    await expect(page.locator('.solo')).toHaveCount(0);
  });
}

test('Create one computer on repeated clicks during setup', async ({ start, fake }) => {
  const { page, data } = await start({ fake });
  await talkTo(data, 'setKey', { provider: 'openrouter', key: KEY });
  await expect.poll(async () => { const s = await talkTo(data); return s.providers[0]?.state === 'ok' && s.memory.total > 0; }).toBe(true);
  await fake.ask('set', { measuring: 400 });
  await twice(page, 'Create this computer', 150);
  const b = page.getByRole('button', { name: 'Create this computer' });
  await expect(b).toBeDisabled();
  await expect(b.locator('.spin')).toBeVisible();
  await page.screenshot({ path: 'out/asking-first.png' });
  await expect(b).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect((await talkTo(data)).computers.map((c) => c.name)).toEqual(['Office 1']);
  expect((await fake.log()).filter((l) => l.startsWith('boot '))).toHaveLength(1);
});

for (const [had, free] of [[3, 2], [4, 2.5]] as const) {
  test(`Ignore duplicate setup clicks while the last ${had} GB computer shuts down`, async ({ start, fake }) => {
    const { page, data } = await start({ fake });
    await talkTo(data, 'setKey', { provider: 'openrouter', key: KEY });
    await expect.poll(async () => { const s = await talkTo(data); return s.providers[0]?.state === 'ok' && s.memory.total > 0; }).toBe(true);
    await talkTo(data, 'createComputers', { name: 'Office 1', flag: 'teal', count: 1, spec: { cores: 2, memory: had, disk: 40, apps: [] }, image: null });
    await expect.poll(async () => (await talkTo(data)).computers[0]?.state).toBe('on');
    const old = (await talkTo(data)).computers[0]?.id;
    await fake.ask('set', { others: 32 - had - free, closing: 900 });
    await talkTo(data, 'measure');
    await page.getByRole('button', { name: /Office 1/ }).first().click();
    await page.getByRole('button', { name: 'Shut down' }).first().click();
    await page.getByRole('button', { name: 'Delete' }).first().click();
    await page.getByRole('button', { name: 'Delete' }).last().click();
    await twice(page, 'Create this computer', 250);
    await expect.poll(async () => (await talkTo(data)).computers.length).toBeGreaterThan(0);
    await page.waitForTimeout(1500);
    const { computers } = await talkTo(data);
    expect(computers).toHaveLength(1);
    expect(computers[0]?.id).not.toBe(old);
    await expect(page.getByText('Not enough memory to start')).toHaveCount(0);
  });
}

async function twoAsking(page: Page, data: string, text = 'Send an email to the team.', button = 'Allow'): Promise<void> {
  await ready(data, 2);
  for (const _ of [1, 2]) await talkTo(data, 'tell', { text, to: null, task: null, files: [] });
  await expect.poll(async () => asking(data), { timeout: 9000 }).toBe(2);
  await expect(page.locator('.task').getByRole('button', { name: button, exact: true })).toHaveCount(2);
  await page.waitForTimeout(500);
}
const asking = async (data: string) => (await talkTo(data)).tasks.filter((t) => t.state === 'asking').length;
async function sameSpot(page: Page, name: string, gap: number): Promise<void> {
  const at = await page.locator('.task').getByRole('button', { name, exact: true }).first().boundingBox();
  if (!at) throw new Error(`Missing ${name}`);
  const x = at.x + at.width / 2, y = at.y + at.height / 2;
  await page.mouse.click(x, y);
  await page.waitForTimeout(gap);
  await page.mouse.click(x, y);
}

for (const [ms, gap] of [[0, 120], [0, 200], [0, 350], [60, 200], [150, 250], [150, 400], [900, 1000]] as const) {
  test(`A double click ${gap} ms apart approves only one task with ${ms} ms latency`, async ({ start, fake }) => {
    const { page, data } = await start({ fake });
    await twoAsking(page, data);
    await fake.ask('set', { answering: ms });
    await sameSpot(page, 'Allow', gap);
    await page.waitForTimeout(Math.max(1500, ms * 2));
    expect((await fake.log()).filter((l) => l.startsWith('answer '))).toHaveLength(1);
    expect(await asking(data)).toBe(1);
  });
}

test('Stop only the first of two tasks at their limits', async ({ start, fake }) => {
  const { page, data } = await start({ fake });
  await twoAsking(page, data, 'Keep processing the queue.', 'Cancel task');
  await sameSpot(page, 'Cancel task', 200);
  await page.waitForTimeout(1000);
  expect((await talkTo(data)).tasks).toHaveLength(1);
});

test('Retry a failed answer and answer another task later', async ({ start, fake }) => {
  const { page, data } = await start({ fake });
  await twoAsking(page, data);
  const yes = page.locator('.task').getByRole('button', { name: 'Allow', exact: true });
  await fake.ask('set', { deaf: true });
  await yes.first().click();
  await expect(page.getByText('You can’t do that yet')).toBeVisible();
  expect(await asking(data)).toBe(2);
  await fake.ask('set', { deaf: false });
  await yes.first().click();
  await expect.poll(() => asking(data)).toBe(1);
  await page.waitForTimeout(1000);
  await yes.first().click();
  await expect.poll(() => asking(data)).toBe(0);
});
