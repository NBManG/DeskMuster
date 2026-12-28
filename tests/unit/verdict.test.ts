import { expect, test } from 'vitest';
import { verdict, type Minute, type Soak } from '../windows/live/verdict.ts';

const use = (mb: number) => ({ ws: mb, private: mb, cpu: 1 });
const minute = (k: number, more: Partial<Minute> = {}): Minute => ({
  minute: k, view: k % 5 === 4 ? 'wall' : 'solo', per: Array<number>(45).fill(k % 5 === 4 ? 31 : 60), pictures: 2700, torn: 0, unread: 0,
  use: { window: use(400), backend: use(30), keeper: use(40), net: use(20), 'qemu-a': use(2000), 'qemu-b': use(2500) }, disk: { a: 60, b: 90 }, ...more,
});
const good = (change: (m: Minute) => Minute = (m) => m, more: Partial<Soak> = {}): Soak => ({
  planned: 120, minutes: Array.from({ length: 120 }, (_, k) => change(minute(k))), broken: [], joins: 1, failedJoins: 0, takeovers: { done: 7, failed: 0 }, usd: .4,
  jobs: [{ n: 1, kind: 'calc', minute: 0, done: true, saved: 2, right: true, state: 'done', seconds: 60 }], ...more,
});
const bad = (s: Soak) => verdict(s).filter((l) => !l.ok).map((l) => l.name);

test('Require every check to pass', () => { expect(bad(good())).toEqual([]); });
test('Detect each failure independently', () => {
  expect(bad(good((m) => m, { broken: ['backend PID changed'] }))).toEqual(['No crashes']);
  expect(bad(good((m) => m, { joins: 2 }))).toEqual(['No display disconnects']);
  expect(bad(good((m) => m.minute === 50 ? { ...m, torn: 1 } : m))).toEqual(['No tearing']);
  expect(bad(good((m) => m.minute === 50 ? { ...m, unread: 1 } : m))).toEqual(['No corrupted frames']);
  expect(bad(good((m) => m.minute === 50 ? { ...m, per: [60, 0, 60] } : m))).toEqual(['No freezes']);
  expect(bad(good((m) => m.minute >= 110 && m.view === 'solo' ? { ...m, per: Array<number>(45).fill(45) } : m))).toEqual(['Full view frame rate over the last ten minutes']);
  expect(bad(good((m) => m, { usd: .51 }))).toEqual(['Within budget']);
  expect(bad(good((m) => m, { takeovers: { done: 6, failed: 1 } }))).toEqual(['All takeovers and handbacks succeeded']);
});
test('Detect sustained memory growth and ignore plateaus and noise', () => {
  expect(bad(good((m) => ({ ...m, use: { ...m.use, window: use(400 + m.minute * 2) } })))).toEqual(['Stable memory: window']);
  expect(bad(good((m) => ({ ...m, use: { ...m.use, window: use(400 + Math.min(m.minute, 25) * 8) } })))).toEqual([]);
  expect(bad(good((m) => ({ ...m, use: { ...m.use, backend: use(30 + m.minute % 7) } })))).toEqual([]);
  expect(bad(good((m) => ({ ...m, use: { ...m.use, 'qemu-b': use(3600) } })))).toEqual(['Guest memory within limit: qemu-b']);
});
test('Reject missing tasks, short runs and incomplete samples', () => {
  const job = good().jobs[0]!;
  expect(bad(good((m) => m, { jobs: [job, { ...job, done: false, state: 'asking' }] }))).toEqual(['All tasks delivered']);
  expect(bad(good((m) => m, { jobs: [] }))).toEqual(['All tasks delivered']);
  expect(bad({ ...good(), minutes: good().minutes.slice(0, 90) })).toEqual(['Full duration']);
  expect(bad(good((m) => ({ ...m, use: {} }))).length).toBe(6);
});
