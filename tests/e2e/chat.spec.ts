import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, talkTo, test, type Running } from './app.ts';
import type { Message, Task, Update } from '../../src/contract/index.ts';

const update = ({ app }: Running, patch: Update) => app.evaluate(({ BrowserWindow }, u) => BrowserWindow.getAllWindows()[0]!.webContents.send('update', u), patch);
const message = (i: number, text: string, more: Partial<Message> = {}): Message => ({ id: 'm-' + i, text, from: 'boss', to: null, asks: null, ...more });

test('Chat renders attachments and literal payment details without loading HTML or images', async ({ start }) => {
  const r = await start({ scene: 'run' }), { page } = r;
  const { tasks, demo } = await talkTo(r.data);
  const task = tasks.find(t => t.state === 'asking')!;
  const question = 'Pay Example Store ¥28.00?';
  const md = ['# Heading', '- One', '- Two', '', '|One|Two|', '|---|---|', '|Alpha|Beta|', '', '```', '<a>code</a>', '```', '',
    '[Link](https://example.org/) [File](file:///tmp/a) ![Picture](https://example.org/a.png)', '', '<img src="https://example.org/b.png" onerror="alert(1)">'].join('\n');
  const talk = [message(1, 'Take a look', { from: 'user', files: [demo!.sample.file] }), message(2, md, { cards: [task.id] })];
  await update(r, { tasks: [{ ...task, question: { kind: 'ask', text: question, options: ['Allow', 'Don’t allow'] } }], talk });
  await page.getByRole('button', { name: 'Show conversation' }).click();
  const log = page.getByRole('log');
  await expect(log.locator('.userfile')).toHaveText(demo!.sample.file.name);
  await expect(log.locator('table tbody td')).toHaveText(['Alpha', 'Beta']);
  await expect(log.locator('.rich ul li')).toHaveCount(2);
  await expect(log.locator('pre code')).toHaveText('<a>code</a>');
  await expect(log.locator('img,script,iframe,a')).toHaveCount(0);
  await expect(log.getByRole('link')).toHaveAttribute('title', 'https://example.org/');
  await expect(log.locator('.jobcard')).toContainText(question);
  await expect(log.locator('.jobcard strong')).toHaveText(['Example Store', '¥28.00']);
  await log.getByRole('button', { name: 'Type a reply' }).click();
  await expect(page.locator('.replyto')).toHaveText(`Reply to “${task.title}”`);
  await expect(page.locator('textarea')).toBeFocused();
  await page.locator('textarea').fill('Wait');
  await page.keyboard.press('Enter');
  await expect(page.locator('#tasks')).toHaveText('8 tasks');
  await page.locator('#tasks').click();
  await page.getByRole('menuitem', { name: task.title }).click();
  await expect(log.getByRole('article', { name: task.title })).toContainText('You answered “Wait”');
  await expect(log.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(log).toHaveCount(0);
});

test('Search virtualized chat without losing the scroll position', async ({ start }) => {
  const r = await start({ scene: 'run' }), { page } = r;
  const state = await talkTo(r.data), base = state.tasks[0]!;
  const tasks: Task[] = Array.from({ length: 300 }, (_, i) => ({ ...base, title: 'Task ' + i, id: 't-' + i, state: 'queued', question: null, computer: null }));
  const talk = Array.from({ length: 2000 }, (_, i) => message(i, 'Message ' + i, i % 6 === 0 && i < 1800 ? { cards: ['t-' + i / 6] } : {}));
  await update(r, { talk, tasks });
  await page.getByRole('button', { name: 'Show conversation' }).click();
  const log = page.getByRole('log');
  await expect(log.getByText('Message 1999')).toBeInViewport();
  expect(await log.locator('.chatrow').count()).toBeLessThan(50);
  await page.locator('#tasks').click();
  await page.getByRole('menuitem', { name: /^Task 0/ }).click();
  await expect(log.getByText('Task 0', { exact: true })).toBeInViewport();
  await update(r, { talk: [...talk, message(2000, 'Latest message')] });
  await expect(log.getByText('Task 0', { exact: true })).toBeInViewport();
  await page.getByRole('button', { name: 'Back to latest' }).click();
  await expect(log.getByText('Latest message')).toBeInViewport();
  await page.getByRole('button', { name: 'Search conversation' }).click();
  await page.getByRole('searchbox').fill('Message 972');
  await expect(log.locator('.matched')).toContainText('Message 972');
  await expect(log.locator('.matched')).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(log).toBeVisible();
});

test('Reply with a file from a task card', async ({ start }) => {
  const { page, app, data } = await start({ scene: 'run' });
  const task = (await talkTo(data)).tasks.find(t => t.state === 'asking')!;
  const file = join(data, 'Updated roster.xlsx');
  writeFileSync(file, 'attachment');
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, file);
  await page.getByRole('button', { name: 'Show conversation' }).click();
  await page.locator('#prompt').click();
  const card = page.getByRole('log').getByRole('article', { name: task.title });
  await card.getByRole('button', { name: 'Type a reply' }).click();
  await page.getByRole('button', { name: 'Attach files' }).click();
  await expect(page.locator('.chip')).toHaveText('Updated roster.xlsx');
  await page.locator('textarea').fill('Use the updated roster');
  await page.keyboard.press('Enter');
  await expect(card.locator('.userfile')).toHaveText('Updated roster.xlsx');
  await expect(card).toContainText('You answered “Use the updated roster”');
  await expect(card.locator('.resolve')).toHaveCount(0);
});
