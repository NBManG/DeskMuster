import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, talkTo, test } from './app.ts';

const KEY = 'sk-or-v1-test-good-demo';
const row = (page: Page, title: string) => page.locator('.task', { hasText: title }).first();
const pic = (name: string) => process.env.DM_PICS ? { path: join(process.env.DM_PICS, `${name}.png`) } : {};
async function ready(data: string): Promise<void> {
  await talkTo(data, 'setKey', { provider: 'openrouter', key: KEY });
  await expect.poll(async () => { const s = await talkTo(data); return s.providers[0]?.state === 'ok' && s.memory.total > 0; }).toBe(true);
  await talkTo(data, 'createComputers', { name: 'Office 1', flag: 'teal', count: 1, spec: { cores: 2, memory: 4, disk: 40, apps: [] }, image: null });
  await expect.poll(async () => (await talkTo(data)).computers.filter((c) => c.state === 'on').length).toBe(1);
}

test('Chinese results show the last frame and let you copy the answer', async ({ start }) => {
  process.env.DESKMUSTER_CLIPBOARD = 'memory';
  const { page, app } = await start({ language: 'zh', scene: 'done' });
  await page.getByRole('button', { name: /^已完成/ }).click();
  await expect(page.getByRole('button', { name: '全部文件存到我的电脑' })).toBeVisible();
  await expect(page.locator('.card')).toHaveCount(8);
  await expect(page.locator('.card', { hasText: '登记访客停车' }).locator('img.pix')).toBeVisible();
  await expect(page.locator('.card', { hasText: '比较三家餐厅' }).locator('.sheet-of h3')).toHaveText('建议订临江小馆');
  await page.waitForTimeout(500);
  await page.screenshot(pic('results'));

  await page.locator('.card', { hasText: '比较三家餐厅' }).click();
  await expect(page.locator('.solo .sheet-of table tr')).toHaveCount(6);
  await expect(page.locator('.task.open .f:not(.u)')).toHaveCount(0);
  await expect(page.locator('.task.open .f.u')).toHaveCount(1);
  await expect(page.locator('.task.open hr')).toHaveCount(1);
  await page.waitForTimeout(500);
  await page.screenshot(pic('answer'));
  await app.evaluate(({ ipcMain }) => { ipcMain.on('copy-text', (_e, text: string) => { (globalThis as { got?: string }).got = text; }); });
  await page.getByRole('button', { name: '复制', exact: true }).click();
  await expect(page.getByRole('button', { name: '复制好了' })).toBeVisible();
  expect(await app.evaluate(() => (globalThis as { got?: string }).got)).toMatch(/^# 建议订临江小馆[\s\S]*\| 人均 \| 118 元/);
  await page.getByRole('button', { name: '看当时的画面' }).click();
  await expect(page.locator('.solo img.pix')).toBeVisible();
  await expect(page.locator('.solo time')).toHaveText('做完时的画面');
  await page.getByRole('button', { name: '看答案' }).click();
  await expect(page.locator('.solo .sheet-of')).toBeVisible();

  await row(page, '登记访客停车').locator('.hit').click();
  await expect(page.locator('.solo .cap > span')).toHaveText('登记好了，4 个车位');
  await expect(page.locator('.task.open h6')).toHaveCount(0);
  await expect(page.locator('.solo time')).toHaveText('做完时的画面');
  await expect(page.locator('.solo').getByRole('button', { name: '存到我的电脑' })).toHaveCount(0);
  await page.waitForTimeout(500);
  await page.screenshot(pic('did'));
});

test('Declined payments stay unchecked in Chinese in the summary and chat', async ({ start, fake }) => {
  await fake.ask('set', { speed: 20 });
  const { page, data } = await start({ language: 'zh', fake, supervise: false });
  await ready(data);
  await page.getByLabel('跟队长说').fill('打开网页付水费，付完截图');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await talkTo(data)).tasks[0]?.state).toBe('asking');
  await fake.ask('set', { speed: 0 });
  await page.getByRole('button', { name: '不可以', exact: true }).first().click();
  const task = page.locator('.task').first();
  await expect(task).toContainText('4/5');
  await task.locator('.hit').click();
  await expect(page.locator('.task.open .st.s2')).toHaveCount(2);
  await expect(page.locator('.task.open .st.s0')).toHaveText(['确认并付款你说不可以的部分没有做', '截图留底', '发给物业']);
  await page.waitForTimeout(500);
  await page.screenshot(pic('refused'));
  await fake.ask('set', { speed: 20 });
  await expect.poll(async () => (await talkTo(data)).tasks[0]?.state).toBe('done');
  expect((await talkTo(data)).tasks[0]?.steps.map((s) => s.state)).toEqual(['done', 'done', 'todo', 'todo', 'todo']);
  await expect(page.locator('.solo .cap')).toContainText('付款你说不可以，所以我没有点付款，这笔水费还没有付');
  await page.waitForTimeout(500);
  await page.screenshot(pic('refused-done'));
  await page.locator('.back').click();
  await expect(page.getByRole('status')).toContainText('结束了。付款你说不可以，所以我没有点付款，这笔水费还没有付。');
  await page.waitForTimeout(500);
  await page.screenshot(pic('refused-talk'));
  await page.getByRole('button', { name: '展开对话' }).click();
  const card = page.getByRole('log').getByRole('article');
  await expect(card).toHaveCount(1);
  await expect(card.locator('.jobstate')).toHaveText('结束了');
  await expect(card).toContainText('这笔水费还没有付');
  await expect(card).toContainText('你回答了“不可以”');
  await expect(card.locator('.pick')).toHaveCount(0);
  await card.locator('.showsteps').click();
  await expect(card.locator('.jobsteps li', { hasText: '确认并付款' })).not.toHaveClass(/past/);
});

test('Show a full English workshop title and reply in a Chinese window', async ({ start, fake }) => {
  const { page, data } = await start({ language: 'zh', fake, supervise: false });
  await ready(data);
  await page.getByLabel('跟队长说').fill('Workshop supplies, save as “Workshop.xlsx”');
  await page.keyboard.press('Enter');
  await expect(page.locator('.said')).toContainText('Files saved by the AI include Workshop.xlsx');
  await row(page, 'Workshop supplies').click();
  await expect(page.locator('.solo .cap')).toContainText('Saved as “Workshop.xlsx”');
  await expect(page.getByRole('button', { name: '设置', exact: true })).toBeVisible();
});
