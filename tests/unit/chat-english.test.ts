import { expect, test } from 'vitest';
import { englishChat, payment } from '../../src/text/chat.ts';

test('Highlight only the original amount and recipient in English payment dialogs', () => {
  const box = 'The page says “Pay $15 to Jo?”\nThis involves a payment. Click OK?';
  expect(payment(box)).toEqual(['The page says “Pay ', '$15', ' to ', 'Jo', '?”\nThis involves a payment. Click OK?']);
  expect(payment('Pay Jo £18.50?')).toEqual(['Pay ', 'Jo', ' ', '£18.50', '?']);
  for (const text of ['Pay $15?', 'Pay Jo?', 'The page shows $18 and $25.']) expect(payment(text)).toEqual([text]);
  expect(englishChat.passed(1)).toBe('1 step complete');
  expect(englishChat.passed(2)).toBe('2 steps complete');
});
