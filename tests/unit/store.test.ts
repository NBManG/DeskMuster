import { expect, test, vi } from 'vitest';
import { keep, store } from '../../src/ui/store.ts';

test('Replace only changed row objects', () => {
  const old = { tasks: [{ id: 'a', n: 1 }, { id: 'b', n: 1 }], talk: [{ id: 'm', text: 'OK' }] };
  const next = keep(old, structuredClone({ ...old, tasks: [{ id: 'b', n: 1 }, { id: 'a', n: 2 }] }));
  expect(next.tasks[0]).toBe(old.tasks[1]);
  expect(next.tasks[1]).not.toBe(old.tasks[0]);
  expect(next.talk).toBe(old.talk);
  expect(keep(old, structuredClone(old))).toBe(old);
});

test('Replace arrays after insertion or removal', () => {
  const old = [{ id: 'a' }, { id: 'b' }];
  expect(keep(old, [{ id: 'a' }])).toEqual([{ id: 'a' }]);
  expect(keep(old, [{ id: 'a' }, { id: 'b' }, { id: 'c' }])).toHaveLength(3);
});

test('Skip notifications for unchanged values', () => {
  const s = store({ a: 1, b: 2 });
  const heard = vi.fn();
  s.watch(heard);
  s.set({ a: 1 });
  expect(heard).not.toHaveBeenCalled();
  s.set({ a: 3 });
  expect(heard).toHaveBeenCalledOnce();
});
