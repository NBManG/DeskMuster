import { expect, test } from 'vitest';
import { asksFirst } from '../../../src/backend/boss/boss.ts';

test('Distinguish negated confirmation requests from reminders', () => {
  for (const x of ['写之前先问我', '做通知，写前先问我', '动手前问我一下', '先问我再做', '别忘了先问我', '别直接写先问我', '不要忘记做之前问我', '开始以前跟我要地址']) expect(asksFirst(x), x).toBe(true);
  for (const x of ['做之前不用问我', '别先问我', '不用每次做之前都问我', '不要先问我，直接做', '写之前别来问我', '对不上再问我', '先看问卷', '先整理上次的提问', '无需事先问我', '之前问过的不算']) expect(asksFirst(x), x).toBe(false);
});
