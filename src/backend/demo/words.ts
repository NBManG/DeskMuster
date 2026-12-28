import * as zh from './words-zh.ts';
import { DIGITS } from './words-zh.ts';
export { inChinese } from './words-zh.ts';

export function numberIn(text: string): number {
  const m = zh.computerCount.exec(text)?.[1];
  if (!m) {
    const count = /\b(one|two|three|four|five|six|[1-6])\s+(?:office\s+)?computers?\b/i.exec(text)?.[1]?.toLowerCase();
    return count ? Number(count) || ['one', 'two', 'three', 'four', 'five', 'six'].indexOf(count) + 1 : 0;
  }
  return m === zh.two ? 2 : DIGITS.indexOf(m) > 0 ? DIGITS.indexOf(m) : Number(m);
}

export function splitUp(text: string): string[] {
  const pieces = text.split(/[。；;\n！!]+/).map((s) => s.trim()).filter((s) => s.length > 1);
  return pieces.length ? pieces.slice(0, 6) : [text];
}

export function titleOf(piece: string): string {
  const plain = piece.replace(zh.requestPrefix, '');
  const head = plain.split(/[，,：:、]/)[0]?.trim() || plain;
  return head.length > 14 ? `${head.slice(0, 13)}…` : head;
}
