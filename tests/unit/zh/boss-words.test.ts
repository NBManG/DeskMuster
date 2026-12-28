import { expect, test } from 'vitest';
import { asksFirst, dangerous, named, noProgram, numbers, promised } from '../../../src/backend/boss/boss.ts';

test('Distinguish Word file format from required application use', () => {
  expect(noProgram('用 Word 写一份会议通知，存成 会议通知.docx。')).toBe('写一份会议通知，存成 会议通知.docx。');
  expect(noProgram('照着 报价表.xlsx 用Word写半页建议')).toBe('照着 报价表.xlsx 写半页建议');
  expect(noProgram('用 Excel 做一张表，用 Excel 表格列出三项')).toBe('做一张表，列出三项');
  for (const keep of ['打开 Word，把每一步截图', '在 Word 里插入目录', '写怎么用 Excel 的条件格式', '介绍使用 Word 的好处', '用 GIMP 画一张图']) expect(noProgram(keep)).toBe(keep);
});

test('Replace IDs without duplicating adjacent names', () => {
  const list = [{ id: 't-5', title: '改甲' }, { id: 't-51', title: '写春游通知' }, { id: 't-6', title: '甲' }, { id: 't-7', title: '核对 $& 和 US$1 的价' }];
  for (const [from, to] of [
    ['t-5“改甲”好了', '“改甲”好了'], ['t-5（改甲）好了', '“改甲”好了'], ['t-5 (“改甲”)好了', '“改甲”好了'], ['“改甲” t-5 好了', '“改甲”好了'], ['“改甲”（t-5）好了', '“改甲”好了'],
    ['打开 t-51 写春游通知的结果', '打开“写春游通知”的结果'], ['写春游通知（t-51）在做', '“写春游通知”在做'],
    ['打开 t-5 的结果，再看 t-51。', '打开“改甲”的结果，再看“写春游通知”。'], ['改通知那件（t-51）在办公 1 上', '改通知那件在办公 1 上'],
    ['t-6 甲方要的', '“甲”甲方要的'], ['t-5“写春游通知”', '“改甲”“写春游通知”'], ['t-99 不认识', 't-99 不认识'], ['打开 t-7 的结果', '打开“核对 $& 和 US$1 的价”的结果'], ['t-7（核对 $& 和 US$1 的价）好了', '“核对 $& 和 US$1 的价”好了'], ['T-shirt-5 件', 'T-shirt-5 件'],
  ] as const) expect(named(from, list), from).toBe(to);
});

test('Recognize sensitive requests with spaces and hidden separators', () => {
  for (const x of ['要先付款 500 元吗', '可以把名单发给餐厅吗', '需要登录，密码是什么', '要删除旧表吗', '要提交这张表吗']) expect(dangerous(x), x).toBe(true);
  for (const x of ['标题用中文还是英文', '禾田食堂要放进比较吗']) expect(dangerous(x), x).toBe(false);
  for (const text of ['填入验 证 码？', '转\u200b账']) expect(dangerous(text)).toBe(true);
  expect(asksFirst('先\u200b问我再写')).toBe(true);
  for (const text of ['先做表格\n再把提问的人放一列', '把以前的\n问法改掉']) expect(asksFirst(text)).toBe(false);
});

test('Preserve numbers and times in Chinese requests', () => {
  expect(numbers('6 月 18 日 09:30，22 份，3.5 元')).toEqual(['6', '18', '9:30', '22', '3.5']);
});

test('Distinguish dispatch promises from chat and status questions', () => {
  expect(promised({ say: '好，订二楼的小会议室。之前那个已经不在列表里了，我重新派一件去做。' })).toBe(true);
  expect(promised({ say: '好，这就去查。' })).toBe(true);
  for (const say of ['不客气。', '“写通知”已经派出去了，正在做。', '要我现在派一件去做吗？', '删除电脑得你自己来：打开办公 2，先点“关机”，再点“删除”。', '都做完了。']) expect(promised({ say })).toBe(false);
  expect(promised({ say: '好，重新派一件。', tasks: [{ title: '订会议室' }] })).toBe(false);
});
