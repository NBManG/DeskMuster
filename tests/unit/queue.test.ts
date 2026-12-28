import { expect, test } from 'vitest';
import { circular, dispatch, fits, type Waiting } from '../../src/backend/real/queue.ts';

const t = (id: string, computer: string | null = null, after: string[] = []): Waiting => ({ id, computer, after });
const who = (waiting: Waiting[], free: string[]) => Object.fromEntries(dispatch(waiting, free).map((x) => [x.task, x.computer]));

test('Fill idle computers in queue order', () => { expect(who([t('a'), t('b'), t('c')], ['1', '2'])).toEqual({ a: '1', b: '2' }); });
test('Skip blocked dependencies', () => { expect(who([t('b', null, ['a']), t('c')], ['1'])).toEqual({ c: '1' }); });
test('Wait for pinned computers without blocking others', () => {
  expect(who([t('a', '2'), t('b')], ['1'])).toEqual({ b: '1' });
  expect(who([t('a', '2'), t('b')], ['2'])).toEqual({ a: '2' });
});
test('Reserve named computers for later tasks', () => { expect(who([t('a'), t('b', '1')], ['1', '2'])).toEqual({ a: '2', b: '1' }); });
test('Prioritize queue order on a single computer', () => { expect(who([t('a'), t('b', '1')], ['1'])).toEqual({ a: '1' }); });
test('Handle empty queues and busy computers', () => { expect(dispatch([t('a')], [])).toEqual([]); expect(dispatch([], ['1'])).toEqual([]); });
test('Detect dependency cycles', () => {
  expect(circular([{ id: 'a', after: ['b'] }, { id: 'b', after: ['a'] }])).toBe(true);
  expect(circular([{ id: 'a', after: [] }, { id: 'b', after: ['a', 'old'] }])).toBe(false);
});
test('Reserve memory during startup', () => { expect(fits(4, 8, 4)).toBe(true); expect(fits(4, 7.9, 4)).toBe(false); });
