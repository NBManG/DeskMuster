import { expect, test } from 'vitest';
import { listing, spent } from '../windows/live/processes.ts';
import { table, type Full } from '../windows/live/table.ts';

const who = { parts: { 'pc-1': { cpu: .2, ws: 1400, private: 3100 }, 'pc-2': { cpu: .3, ws: 2100, private: 3100 }, window: { cpu: .1, ws: 500, private: 400 } }, others: 4, top: [{ name: 'x.exe', cpu: 3 }] };
const at = (file: string) => ({ file: `raw/${file}.json`, cpu: 30, who }), seen = (id: string, median: number, worst5: number, torn = 0) => ({ id, median, worst5, min: 20, pictures: 3000, torn, unread: 0 });
const good = (): Full => ({
  at: '2026-12-26', image: 'v-test', disk: 'd1', component: 'c1', short: false, cold: [{ file: 'raw/cold-1.json', ms: [13_000, 14_000] }], idle: at('idle'),
  big: [1, 2, 3].map((k) => ({ ...at(`big-${k}`), seen: [seen('pc-1', 60, 50)] })), wall: [1, 2, 3].map((k) => ({ ...at(`wall-${k}`), seen: [seen('pc-1', 31, 30), seen('pc-2', 31, 30)] })),
  key: { ...at('key'), sent: 120, seen: 120, median: 15, p95: 20, max: 25 }, mouse: { ...at('mouse'), sent: 120, seen: 119, median: 15, p95: 20, max: 25 },
  still: { ...at('still'), error: 6, rounds: Array.from({ length: 30 }, (_, k) => ({ view: k < 20 ? 'wall' : 'big', id: 'pc-1', first: 40, second1: 30, second2: 30 })) },
});
const row = (f: Full, name: string) => table(f).split('\n').find((l) => l.startsWith(`| ${name}`)) ?? '';

test('Link every passing measurement to raw data', () => {
  const rows = table(good()).split('\n').filter((l) => /\| (PASS|FAIL|Missing) \|/.test(l));
  expect(rows).toHaveLength(9);
  for (const l of rows) { expect(l).toContain('| PASS |'); expect(l).toContain('raw/'); }
});
test('Fail on one missed run without averaging', () => {
  const f = good(); f.big[1]!.seen[0]!.median = 46; f.wall[2]!.seen[1]!.torn = 1;
  expect(row(f, 'Full view')).toContain('| FAIL |'); expect(row(f, 'Full view')).toContain('60/50, 46/50, 60/50'); expect(row(f, 'Tearing')).toContain('| FAIL |');
});
test('Require twenty observations and 95% success', () => {
  const few = good(); few.still!.rounds.length = 19; expect(row(few, 'Idle recovery')).toContain('| FAIL |');
  const slow = good(); slow.still!.rounds[0]!.first = 250; expect(row(slow, 'Idle recovery')).toContain('| PASS |');
  slow.still!.rounds[1]!.second2 = 10; expect(row(slow, 'Idle recovery')).toContain('| FAIL |');
});
test('Record image version, build type and display component', () => { for (const x of ['v-test (test build', ': d1', ': c1']) expect(table(good())).toContain(x); expect(table({ ...good(), image: 'v' })).toContain('v (production build'); });
test('Include only measured rows in short runs', () => { const t = table({ ...good(), short: true, idle: null, key: null, mouse: null }); expect(t).not.toContain('Missing'); expect(t).toContain('| Idle recovery'); expect(t).not.toContain('| Keyboard'); });
test('Mark missing measurements explicitly', () => { const f = { ...good(), still: null, big: [], key: null }; for (const n of ['Idle recovery', 'Full view', 'Keyboard']) expect(row(f, n)).toContain('| Missing |'); });

test('Separate product, monitoring and unrelated processes', () => {
  const text = (k: number) => [`0 0 0 0 ${9e9 * k} System Idle Process`, `10 1 1048576 1048576 ${1e7 * k} electron.exe`, `11 10 1048576 1048576 ${1e7 * k} electron.exe`, `20 1 1048576 0 ${2e7 * k} qemu-system-x86_64.exe`, `30 1 0 0 ${5e6 * k} node.exe`, `40 1 0 0 ${4e7 * k} Some App.exe`].join('\r\n');
  const w = spent(listing(text(1)), listing(text(2)), 10_000, 2, new Map([[10, 'window'], [20, 'pc-1']]), 30);
  expect(w.parts).toEqual({ window: { cpu: 10, ws: 2, private: 2 }, 'pc-1': { cpu: 10, ws: 1, private: 0 }, measuring: { cpu: 2.5, ws: 0, private: 0 } });
  expect(w.others).toBe(20); expect(w.top).toEqual([{ name: 'Some App.exe', cpu: 20 }]);
});
