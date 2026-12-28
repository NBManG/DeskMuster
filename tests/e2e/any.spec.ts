import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, talkTo, test } from './app.ts';

const KEY = 'sk-or-v1-test-good-demo';
const row = (page: Page, title: string) => page.locator('.task', { hasText: title }).first();
const say = async (page: Page, text: string) => { await page.getByLabel('Message the captain').fill(text); await page.keyboard.press('Enter'); };
const pic = (name: string) => process.env.DM_PICS ? { path: join(process.env.DM_PICS, `${name}.png`) } : {};
async function ready(data: string): Promise<void> {
  await talkTo(data, 'setKey', { provider: 'openrouter', key: KEY });
  await expect.poll(async () => { const s = await talkTo(data); return s.providers[0]?.state === 'ok' && s.memory.total > 0; }).toBe(true);
  await talkTo(data, 'createComputers', { name: 'Office 1', flag: 'teal', count: 1, spec: { cores: 2, memory: 4, disk: 40, apps: [] }, image: null });
  await expect.poll(async () => (await talkTo(data)).computers.filter((c) => c.state === 'on').length).toBe(1);
}

test('Open the computer from a completed task with or without files', async ({ start, fake }) => {
  await fake.ask('set', { speed: 20 });
  const { page, data } = await start({ fake });
  await ready(data);
  await say(page, 'Handle: Log one car');
  await expect.poll(async () => (await talkTo(data)).tasks[0]?.state).toBe('done');
  await row(page, 'Log one car').locator('.hit').click();
  await expect(page.locator('.solo .cap')).toContainText('Log one car');
  await page.locator('.solo').getByRole('button', { name: 'Open Office 1' }).click();
  await expect(page.locator('.solo').getByRole('button', { name: 'Take over' })).toBeVisible();
  await say(page, 'Save proof: Save receipt');
  await expect.poll(async () => (await talkTo(data)).tasks.find((t) => t.title === 'Save receipt')?.state).toBe('done');
  await row(page, 'Save receipt').locator('.hit').click();
  await expect(page.locator('.solo').getByRole('button', { name: 'Save to this PC' })).toBeVisible();
  await page.locator('.task.open').getByRole('button', { name: 'View final screen' }).click();
  await expect(page.locator('.solo img.pix')).toBeVisible();
  await page.locator('.solo').getByRole('button', { name: 'View file' }).click();
  await expect(page.locator('.solo .paper img')).toBeVisible();
});

test('Recurring tasks show elapsed time and cost until stopped', async ({ start, fake }) => {
  await fake.ask('set', { speed: 60 });
  const { page, data } = await start({ fake });
  await ready(data);
  await say(page, 'Keep going: Run levels');
  await expect.poll(async () => (await talkTo(data)).tasks[0]?.steady?.trips ?? 0, { timeout: 15_000 }).toBeGreaterThan(1);
  const it = row(page, 'Run levels');
  await expect(it.locator('small')).toHaveText(/^\d+:\d\d$/);
  await it.locator('.hit').click();
  await expect(it).toContainText('Runs until you say stop');
  await expect(it).toContainText('before continuing at $5.00');
  await expect(it).toContainText(/Captain checked at \d\d:\d\d. Running levels/);
  await page.waitForTimeout(400);
  await page.screenshot(pic('steady'));
  await page.locator('.back').click();
  await page.getByRole('button', { name: 'Show conversation' }).click();
  const card = page.getByRole('article', { name: 'Run levels' });
  await expect(card.locator('.totals')).toContainText('$');
  await expect(card.locator('.showsteps')).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Stop' })).toBeVisible();
  await page.getByRole('button', { name: 'Close conversation' }).click();
  await it.locator('.hit').click();
  await it.getByRole('button', { name: 'Stop' }).click();
  await expect.poll(async () => (await talkTo(data)).tasks[0]?.state).toBe('done');
  await expect(page.locator('.solo .cap')).toContainText(/Ran for less than a minute/);
  await expect(page.locator('.solo time')).toHaveText('Screen when stopped');
  await expect(page.locator('.solo .cap')).not.toContainText(/checked/i);
  await page.waitForTimeout(400);
  await page.screenshot(pic('stopped'));
});

test('Dispatch mode returns files without claiming verification', async ({ start, fake }) => {
  const { page, data } = await start({ fake, supervise: false });
  await ready(data);
  await say(page, 'Water outage notice, save as “Notice.docx”');
  await expect(page.locator('.said')).toContainText('is done. Files saved by the AI include Notice.docx');
  await page.locator('.task', { hasText: 'Water outage' }).first().click();
  await expect(page.locator('.right')).toContainText('Notice.docx');
  await expect(page.locator('body')).not.toContainText(/checked|couldn’t confirm/i);
  await page.screenshot(pic('plain'));
});

test('Takeover shows progress within 100 ms and waits for confirmation', async ({ start, fake }) => {
  const { page, data } = await start({ fake, supervise: false });
  await ready(data);
  await fake.ask('set', { settle: 5000, speed: 60 });
  await say(page, 'Long draft of a notice');
  await expect.poll(async () => (await talkTo(data)).tasks[0]?.steps.length ?? 0).toBeGreaterThan(3);
  await page.locator('.task', { hasText: 'Long draft' }).first().click();
  await page.getByRole('button', { name: 'Take over', exact: true }).waitFor();
  const took = await page.evaluate(() => new Promise<number>((ok) => {
    const button = [...document.querySelectorAll<HTMLButtonElement>('.solo button')].find((b) => b.textContent === 'Take over') as HTMLButtonElement;
    const from = performance.now(), seen = () => { const b = document.querySelector('.solo button[aria-busy=true]'); return !!b?.textContent.includes('Taking over') && !!document.querySelector('.scr.hold') && !!document.querySelector('.yours.turns'); };
    const look = () => { if (seen()) ok(performance.now() - from); else requestAnimationFrame(look); };
    button.click(); button.click(); button.click(); look();
  }));
  console.log(`Takeover feedback after ${Math.round(took)} ms`);
  expect(took).toBeLessThan(100);
  await expect(page.locator('.yours')).not.toContainText('You’re in control');
  expect((await page.locator('.yours').boundingBox())?.height).toBeLessThan(44);
  await page.screenshot(pic('taking'));
  await page.getByRole('button', { name: 'All computers' }).first().click();
  await expect(page.locator('.pc .scr.hold')).toBeVisible();
  await page.locator('.pc .see').first().click();
  await expect(page.locator('.yours')).toContainText('Waiting for the current action to stop');
  await expect(page.locator('.yours')).toContainText('You’re in control', { timeout: 8000 });
  expect((await fake.log()).filter((l) => l.startsWith('pause')).length).toBe(1);
  await page.getByRole('button', { name: 'Hand back to AI' }).click();
  await expect(page.locator('.yours')).toHaveCount(0);
});

test('Cancelled tasks retain their last frame, files and retry action', async ({ start, fake }) => {
  const { page, data } = await start({ fake, supervise: false });
  await ready(data);
  await fake.ask('set', { speed: 400 });
  await say(page, 'Save as you go');
  await expect.poll(async () => (await talkTo(data)).tasks[0]?.steps.filter((s) => s.state === 'done').length ?? 0, { timeout: 10_000 }).toBeGreaterThan(1);
  await page.locator('.task', { hasText: 'Save as you go' }).first().click();
  await page.getByRole('button', { name: 'Cancel task' }).click();
  await expect(page.locator('.ask-pop:popover-open')).toContainText('retry later');
  await page.locator('.ask-pop:popover-open .b.k').click();
  const group = page.getByRole('region', { name: 'Canceled' });
  await group.locator('.task').click();
  await expect(group).toContainText('Save draft');
  await expect(group).toContainText('Draft.docx');
  await expect(page.locator('.solo .cap')).toContainText('Canceled at step');
  await expect(page.locator('.solo img.pix')).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot(pic('cancelled'));
  await page.locator('.solo').getByRole('button', { name: 'Try again' }).click();
  await expect(group).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'In progress' })).toContainText('Save as you go');
});
