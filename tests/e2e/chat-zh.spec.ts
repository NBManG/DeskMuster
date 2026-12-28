import { expect, talkTo, test, type Running } from './app.ts';
import type { Message, Task, Update } from '../../src/contract/index.ts';

const update = ({ app }: Running, patch: Update) => app.evaluate(({ BrowserWindow }, u) => BrowserWindow.getAllWindows()[0]!.webContents.send('update', u), patch);
const message = (i: number, text: string, more: Partial<Message> = {}): Message => ({ id: 'm-' + i, text, from: 'boss', to: null, asks: null, ...more });

test('English cards preserve earlier messages and omit unknown durations', async ({ start }) => {
  const r = await start({ scene: 'run', language: 'zh' }), { page } = r;
  const s = await talkTo(r.data), screen = s.computers[0]?.screen;
  if (!screen || screen.kind !== 'still') throw new Error('Missing demo frame');
  const task: Task = { ...s.tasks[0]!, id: 't-2', title: 'Report', state: 'done', question: null, finishedAt: 100,
    files: [{ id: 'f-1', name: 'report.csv', kind: 'sheet', state: 'ready' }],
    steps: [{ text: 'Check', state: 'done', note: null }],
    result: { screen: screen.picture, answer: 'A **short** report.', summary: 'Report', flag: 'indigo', look: 'page', preview: '' } };
  await update(r, { talk: [message(1, 'Print', { from: 'user' }), message(3, '原来的话'), message(4, 'Yes', { from: 'user', answerFor: task.id })], tasks: [task],
    settings: { ...s.settings, language: 'en' } });
  await page.getByRole('button', { name: 'Show conversation' }).click();
  const log = page.getByRole('log'), card = log.getByRole('article');
  await expect(log.getByText('原来的话')).toHaveCount(1);
  await expect(card.locator('.jobstate')).toHaveText('Completed');
  await expect(card.locator('.showsteps')).toHaveText('1 step');
  await expect(card.locator('.chatfile')).toContainText('report.csv');
  await expect(card.locator('.details')).toHaveText('You answered “Yes”');
  await expect(card.getByRole('button', { name: 'Save as' }).locator('use')).toHaveAttribute('href', '#i-download');
  await card.getByRole('button', { name: 'View final screen' }).click();
  await expect.poll(() => page.getByRole('dialog').locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(log).toBeVisible();
  await update(r, { tasks: [{ ...task, steps: Array.from({ length: 3 }, () => task.steps[0]!), elapsed: 246000 }], settings: s.settings });
  await expect(card.locator('.showsteps')).toHaveText('3 个步骤，耗时 4 分 06 秒');
});
