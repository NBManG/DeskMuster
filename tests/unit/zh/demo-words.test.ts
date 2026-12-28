import { expect, test } from 'vitest';
import { inChinese, numberIn, splitUp, titleOf } from '../../../src/backend/demo/words.ts';

test('Read Chinese text', () => {
  expect([2, 8, 12, 16].map(inChinese)).toEqual(['两', '八', '十二', '十六']);
  expect(numberIn('帮我建三台办公用的电脑')).toBe(3);
  expect(splitUp('写通知。做表格；订会议室')).toHaveLength(3);
  expect(titleOf('帮我写一份放假通知，发给全公司')).toBe('写一份放假通知');
});
