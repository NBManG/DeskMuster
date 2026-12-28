import { afterEach, expect, test, vi } from 'vitest';
import { noFolder, replyLanguage, stepTitle, taskTitle } from '../../../src/backend/output.ts';
import { Rig } from '../../fake/start.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); });

test.each([
  ['已在工作文件夹 /home/user/work 新建并保存 首次.txt。', '已在工作文件夹新建并保存 首次.txt。'],
  ['工作文件夹（/home/user/work）中没有其他文件。', '工作文件夹中没有其他文件。'],
  ['已在“工作文件夹”：`/home/user/work`保存。', '已在工作文件夹保存。'],
  ['已在 /home/user/work（工作文件夹）里保存。', '已在工作文件夹里保存。'],
  ['请打开「/home/user/work」：工作文件夹。', '请打开工作文件夹。'],
  ['工作文件夹：/home/user/work（工作文件夹）里有一份表。', '工作文件夹里有一份表。'],
  ['已在 /home/user/work 保存。', '已在工作文件夹保存。'],
  ['工作文件夹：/home/user/work/首次.txt', '工作文件夹：首次.txt'],
  ['工作文件夹里有两个文件，/home/user/work 里还有子目录。', '工作文件夹里有两个文件，工作文件夹里还有子目录。'],
])('Show the Chinese work folder once (case %#)', (text, expected) => {
  expect(noFolder(text, '工作文件夹')).toBe(expected);
});

test('Keep the existing Chinese title limit and step separator', () => {
  const title = '整理下周研讨会采购清单并核对各项单价';
  expect(taskTitle(title)).toBe(title.slice(0, 16));
  expect(stepTitle('核对单价：查看表格')).toBe('核对单价');
  expect(taskTitle('Workshop supplies for “研讨会”')).toBe('Workshop supplies for “研讨会”');
});

test.each([
  ['Book a table at 海底捞火锅 in Shanghai for 6 people and save it as “Table.docx”', 'en'],
  ['Write a short note for overseas clients about this notice 下周三停水 and save it as “Note.docx”', 'en'],
  ['请给海外客户写一份下周三停水的通知。', 'zh'],
])('Follow the request language in an English interface (case %#)', (text, expected) => {
  expect(replyLanguage(text, 'en')).toBe(expected);
});

test('Use the request language after excluding names and quoted content', () => {
  expect(replyLanguage('打开Report.xlsx', 'en')).toBe('zh');
  expect(replyLanguage('用 Excel 整理 workshop.xlsx', 'en')).toBe('zh');
  expect(replyLanguage('Write a report and delete 办公 2', 'en')).toBe('en');
  expect(replyLanguage('Write a report and delete 办公 2', 'zh', 'zh', ['办公 2'])).toBe('en');
  expect(replyLanguage('Translate “研讨会的物资清单” into Spanish.', 'zh')).toBe('en');
  expect(replyLanguage('Open the file Q4预算.xlsx', 'zh')).toBe('en');
  expect(replyLanguage('Open the file 研讨会清单.xlsx', 'zh')).toBe('en');
  expect(replyLanguage('Read the page at https://example.org/物资清单', 'zh')).toBe('en');
  expect(replyLanguage('Please revise 预算 on 设计电脑', 'zh', 'zh', ['设计电脑', '预算'])).toBe('en');
  expect(replyLanguage('Please add 橙子 to the list', 'zh', 'en')).toBe('en');
  expect(replyLanguage('Please add 橙子 to the list', 'en', 'zh')).toBe('zh');
  expect(replyLanguage('ok', 'zh')).toBe('zh');
  expect(replyLanguage('ok', 'en', 'zh')).toBe('en');
  expect(replyLanguage('iPhone 17 Pro Max Natural Titanium 多少钱', 'zh')).toBe('zh');
  expect(replyLanguage('iPhone 17 Pro Max Natural Titanium 多少钱', 'en')).toBe('zh');
});

test.each([
  ['zh', 'en', 'Workshop supplies, save as “Workshop.xlsx”', 'Workshop supplies', 'Files saved by the AI include'],
  ['en', 'zh', '写一份停水通知，存成“通知.docx”', '停水通知', '通知.docx'],
] as const)('Use a %s interface and a %s request for the captain and guest', async (ui, language, text, title, done) => {
  rig = await Rig.make(1, { supervise: false }, ui);
  const start = vi.spyOn(rig.hands, 'start');
  await rig.tell(text);
  await rig.until(() => rig.b.state.tasks[0]?.state === 'done');
  expect(rig.b.state.tasks[0]).toMatchObject({ language, title: expect.stringContaining(title) });
  expect(start.mock.calls[0]?.[1]).toMatchObject({ language, text });
  expect(rig.w.asked[0]?.messages[0]?.content).toContain(language === 'en' ? 'Response language: English.' : 'Response language: Simplified Chinese.');
  expect(rig.b.state.talk.at(-1)?.text).toContain(done);
  expect(rig.b.state.settings.language).toBe(ui);

  const next = rig.w.asked.length;
  await rig.tell('ok', { task: rig.b.state.tasks[0]!.id });
  await rig.until(() => rig.w.asked.length > next);
  expect(rig.w.asked[next]?.messages[0]?.content).toContain(language === 'en' ? 'Response language: English.' : 'Response language: Simplified Chinese.');
});
