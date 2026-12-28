import { usage } from './zh/labels.ts';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, test, vi } from 'vitest';
import type { Spent } from '../../src/contract/index.ts';
import { DemoBackend } from '../../src/backend/demo/demo.ts';
import { fakeParts } from '../../src/backend/fake/index.ts';
import type { FakeRelay } from '../../src/backend/fake/relay.ts';
import { Ledger } from '../../src/backend/relay/ledger.ts';
import { Spending, dayOf, lastDays } from '../../src/backend/relay/spending.ts';
import { cents, today, week } from '../../src/backend/usage.ts';
import { Meter, type Watch } from '../../src/keeper/load.ts';
import { textIn } from '../../src/text/index.ts';
import { Rig } from '../fake/start.ts';

const dir = mkdtempSync(join(tmpdir(), 'dm-usage-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const zone = process.env.TZ;
afterEach(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; vi.useRealTimers(); });
const inZone = (tz: string) => { process.env.TZ = tz; };

const sum = (more: Partial<Spent> = {}): Spent => ({ in: 0, cached: 0, out: 0, usd: 0, about: false, unpriced: false, ...more });
const from = (spending: Spending) => ({ day: (d: string) => spending.day(d) });
let n = 0;
const file = (rows: object[]) => { const path = join(dir, `${n++}.jsonl`); writeFileSync(path, rows.map((r) => `${JSON.stringify(r)}\n`).join('')); return path; };
const reserve = (id: string, task: string, at: string, usd = 0.5) => ({ reserve: id, usd, task, round: '', at });
const settle = (id: string, usd: number | null, more: object = {}) => ({ settle: id, usd, status: 200, house: 'CoreWeave', in: 1000, cached: 800, out: 50, reasoning: 20, finish: 'stop', ...more });

describe('Daily usage', () => {
  test('Group requests by local start date across midnight', () => {
    inZone('Asia/Shanghai');
    const l = new Ledger(file([reserve('a', 't-1', '2026-12-26T15:59:00.000Z'), reserve('b', 't-1', '2026-12-26T16:01:00.000Z'), settle('b', 0.02), settle('a', 0.01)]));
    expect(l.spending.day('2026-12-26').get('t-1')?.usd).toBe(0.01);
    expect(l.spending.day('2026-12-27').get('t-1')?.usd).toBe(0.02);
    expect(l.spending.of('t-1')).toEqual(sum({ in: 2000, cached: 1600, out: 100, usd: 0.03 }));
    l.close();
  });
  test('Recalculate dates after timezone changes', () => {
    const rows = file([reserve('a', 't-1', '2026-12-26T16:01:00.000Z'), settle('a', 0.01)]);
    for (const [tz, day] of [['Asia/Shanghai', '2026-12-27'], ['America/New_York', '2026-12-26'], ['UTC', '2026-12-26']] as const) {
      inZone(tz);
      const l = new Ledger(rows);
      expect(l.spending.day(day).size, tz).toBe(1);
      l.close();
    }
  });
  test('Cover seven days across calendar and daylight saving changes', () => {
    inZone('America/New_York');
    expect(lastDays(7, new Date(2027, 0, 2, 0, 0, 5))).toEqual(['2026-12-27', '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
    for (const now of [new Date(2026, 10, 3, 23, 30), new Date(2026, 2, 10, 0, 30)]) expect(new Set(lastDays(7, now)).size).toBe(7);
    expect(dayOf(new Date('invalid date'))).toBeNull();
  });
});

describe('Usage totals', () => {
  test('Flag totals that include estimates', () => {
    const at = '2026-12-26T04:00:00.000Z', s = new Spending();
    s.add('real', at, 0.1, settle('', 0));
    s.add('rated', at, 0.2, { in: 10, out: 1, house: null, rated: true });
    s.add('old', at, 0.2, { in: 10, out: 1, house: null });
    s.add('most', at, 0.3, { in: null, out: null, house: null, estimated: true });
    expect(['real', 'rated', 'old', 'most'].map((h) => s.of(h)?.about)).toEqual([false, true, true, true]);
    const day = today(from(s), new Date(at));
    expect(day?.about).toBe(true);
    expect(textIn('zh').usage.money(day)).toBe(usage.estimated);
    expect(textIn('zh').usage.money(s.of('real') as Spent)).toBe('$0.10');
  });
  test('Explain missing prices and exclude them from totals', () => {
    const at = '2026-12-26T04:00:00.000Z', s = new Spending(), t = textIn('zh').usage;
    s.add('free', at, null, { in: 20_000, cached: 0, out: 300, house: null });
    expect(s.of('free')).toEqual(sum({ in: 20_000, out: 300, usd: null, unpriced: true, unpricedCalls: 1 }));
    expect([t.money(s.of('free')), t.sum(null, s.of('free') as Spent)]).toEqual(['—', usage.unpriced]);
    s.add('paid', at, 0.5, settle('', 0));
    const all = today(from(s), new Date(at)) as Spent;
    expect([all.usd, all.unpriced, all.about]).toEqual([0.5, true, false]);
    expect(t.sum(null, all)).toContain(usage.partialPrice);
  });
  test('Count interrupted unpriced requests and exclude pending or rejected calls', () => {
    const at = '2026-12-26T04:00:00.000Z';
    const l = new Ledger(file([reserve('a', 'refused', at), settle('a', 0, { status: 429, refused: true, in: null, out: null, cached: null }),
      reserve('b', 'cut', at), settle('b', null, { in: null, out: null, cached: null, error: 'cancelled' }), reserve('c', 'going', at, 9)]));
    expect(['refused', 'going'].map((h) => l.spending.of(h))).toEqual([null, null]);
    expect(today(from(l.spending), new Date(at))).toMatchObject({ unpricedCalls: 1, usd: null });
    expect(l.used()).toBe(9);
    l.settle('c', 0.25, { in: 5, out: 1, house: 'x' });
    expect(l.spending.of('going')?.usd).toBe(0.25);
    l.close();
  });
  test('Group deleted tasks and captain calls by descending cost', () => {
    inZone('UTC');
    const now = new Date('2026-12-26T04:00:00.000Z'), at = now.toISOString(), s = new Spending();
    for (const [holder, usd] of [['t-1', 0.2], ['t-2', 0.3], ['t-3', 0.4], ['boss/c-1', 0.1], ['boss/c-1~2', 0.1], ['boss/watch-t-1', 0.05], ['boss', 0.05]] as const) s.add(holder, at, usd, settle('', 0));
    s.add('t-4', at, null, { in: 9, out: 9, house: null });
    const days = week(from(s), (id) => id === 't-1' || id === 't-4', now);
    expect(days.map((d) => d.rows.length)).toEqual([0, 0, 0, 0, 0, 0, 4]);
    expect(days[0]).toEqual({ date: '2026-12-20', all: null, rows: [] });
    expect(days[6]?.rows.map((r) => [typeof r.who === 'object' ? r.who.task : r.who, r.spent.usd && Number(r.spent.usd.toFixed(6))])).toEqual([['gone', 0.7], ['boss', 0.3], ['t-1', 0.2], ['t-4', null]]);
  });
  test('Aggregate 50000 ledger entries once on load', () => {
    const rows: string[] = [], start = Date.parse('2026-12-01T00:00:00.000Z');
    for (let k = 0; k < 25_000; k++) rows.push(JSON.stringify(reserve(`r${k}`, `t-${k % 300}`, new Date(start + k * 90_000).toISOString())), JSON.stringify(settle(`r${k}`, 0.001)));
    const path = join(dir, 'long.jsonl');
    writeFileSync(path, rows.join('\n') + '\n');
    const began = performance.now(), l = new Ledger(path), opened = performance.now() - began;
    const again = performance.now();
    for (let k = 0; k < 100; k++) { week(from(l.spending), () => true, new Date(start + 26 * 86_400_000)); today(from(l.spending)); }
    const each = (performance.now() - again) / 100;
    console.log(`50000 entries loaded in ${opened.toFixed(0)} ms, weekly totals in ${each.toFixed(2)} ms`);
    expect(l.spending.of('t-1')?.in).toBe(84_000);
    expect(each).toBeLessThan(20);
    l.close();
  });
  test('Skip corrupt and undated legacy entries', () => {
    const path = file([{ reserve: 'a', usd: 1, task: 't-1' }, settle('a', 0.1), reserve('b', 't-1', 'invalid'), settle('b', 0.1)]);
    appendFileSync(path, '{invalid\n');
    const l = new Ledger(path);
    expect(l.spending.of('t-1')?.usd).toBe(0.2);
    l.close();
  });
});

test('Format large counts, estimates and sub-cent values', () => {
  const zh = textIn('zh').usage, en = textIn('en').usage;
  expect([0, 999, 1000, 9400, 44_000, 99_600, 950_000, 4_250_000, 120_000_000].map(zh.tokens)).toEqual(['0', '999', usage.thousand, usage.nineThousand, usage.fortyFourThousand, usage.hundredThousand, usage.nearlyMillion, usage.millions, usage.hundredMillion]);
  expect([999, 1400, 9400, 44_000, 999_600, 4_250_000, 42_500_000].map(en.tokens)).toEqual(['999', '1K', '9K', '44K', '1M', '4.25M', '42.5M']);
  expect([zh.money({ usd: 0.001, about: false }), zh.money({ usd: 0.001, about: true }), zh.money(null)]).toEqual(['<$0.01', usage.small, '$0.00']);
  expect([zh.today(sum({ usd: 2.64 })), zh.today(sum({ usd: 2.64, about: true }))]).toEqual([usage.today, usage.todayEstimate]);
  const day = sum({ in: 4_250_000, cached: 4_050_000, out: 44_000, usd: 0.5, about: true });
  expect([en.sum(null, day), en.sum('Thursday', day), en.today(day)]).toEqual(['So far today: 4.25M tokens in (4.05M cached), 44K out', 'Thursday: 4.25M tokens in (4.05M cached), 44K out', 'about $0.50 today']);
  expect(zh.sum(null, day)).toBe(usage.todaySummary);
  expect([cents(0.999), cents(1), cents(-0.2), cents(null), cents(17.36)]).toEqual([0.99, 1, 0, null, 17.36]);
  expect([zh.busy(6, 2.13, 3), zh.busy(6, null, 3), zh.busy(null, null, 3)]).toEqual([usage.busy, usage.cpu, usage.memory]);
});

test('Distinguish unused, partially priced and unpriced usage', () => {
  const zh = textIn('zh').usage, en = textIn('en').usage;
  const day = sum({ in: 1_420_000, cached: 1_200_000, out: 14_000, usd: 4.18 });
  expect(zh.sum(usage.thursday, day)).toBe(usage.thursdaySummary);
  expect(en.sum('Thursday', day)).toBe('Thursday: 1.42M tokens in (1.2M cached), 14K out');
  expect(en.sum(null, { ...day, unpriced: true })).toContain('. The cost excludes models with no listed price.');
  const unknown = { ...day, usd: null, unpriced: true };
  expect(en.sum(null, unknown)).toContain('. These models have no listed price, so the cost can’t be calculated.');
  expect([en.room(1), en.room(3)]).toEqual(['Room for 1 more computer', 'Room for 3 more computers']);
  expect([zh.dayLabel(usage.thursday, day), en.dayLabel('Thursday', unknown)]).toEqual([usage.thursdayCost, 'Thursday: cost unknown, 1.42M tokens in, 14K out']);
  expect([en.dayLabel('Thursday', null), zh.unused(null)]).toEqual(['Thursday: no usage', usage.unused]);
});

describe('CPU usage', () => {
  const machine = () => {
    let at = 0, reads = 0;
    const watch: Watch = { now: () => at, whole: () => { reads++; return { idle: at * 2, all: at * 4 }; }, of: (pid) => pid === 10 ? at : null };
    return { watch, pass: (ms: number) => { at += ms; }, reads: () => reads, rest: (ms: number) => { at += ms; return Promise.resolve(); } };
  };
  test('Wait once for initial readings and return null for missing data', async () => {
    const m = machine(), meter = new Meter(m.watch, m.rest);
    expect(m.reads()).toBe(0);
    const first = await meter.read([10, 11]);
    expect([first.whole, first.of.get(10), first.of.get(11)]).toEqual([50, 25, null]);
    m.pass(2000);
    const before = m.reads();
    expect((await meter.read([10, 11])).of.get(10)).toBe(25);
    expect(m.reads()).toBe(before + 1);
  });
  test('Reset baselines after long gaps or new computers', async () => {
    const m = machine(), meter = new Meter(m.watch, m.rest);
    await meter.read([10]);
    m.pass(3_600_000);
    const before = m.reads();
    await meter.read([10]);
    expect(m.reads()).toBe(before + 2);
    m.pass(2000);
    expect((await meter.read([10, 12])).of.has(12)).toBe(true);
  });
});

test('Read legacy ledger entries without ratings', () => {
  inZone('Asia/Shanghai');
  const at = '2026-12-27T06:00:00.000Z', row = (more: object) => ({ status: 200, house: 'CoreWeave', in: 9000, cached: 8000, out: 120, reasoning: 0, finish: 'tool_calls', ...more });
  const l = new Ledger(file([
    { reserve: 'a', usd: 0.02, task: 'boss/c-3', round: '', at }, { settle: 'a', usd: 0.0021, ...row({}) },
    { reserve: 'b', usd: 0.0439, task: 't-4', round: '', at }, { settle: 'b', usd: 0.0007, ...row({}) },
    { reserve: 'c', usd: 0.0439, task: 't-4', round: '', at }, { settle: 'c', usd: 0.0439, status: 200, error: 'cancelled', estimated: true },
    { reserve: 'd', usd: 0.0439, task: 't-4', round: '', at }, { settle: 'd', usd: 0, status: 429, house: null, in: null, cached: null, refused: true, out: null, reasoning: null, finish: null },
  ]));
  const [day] = week(from(l.spending), () => true, new Date(at)).slice(-1);
  expect(day?.rows.map((r) => [r.who, Number(r.spent.usd?.toFixed(4)), r.spent.in, r.spent.out, r.spent.about])).toEqual([[{ task: 't-4' }, 0.0446, 9000, 120, true], ['boss', 0.0021, 9000, 120, false]]);
  expect(day?.all?.usd).toBeCloseTo(0.0467, 8);
  l.close();
});

describe('Backend usage', () => {
  test('Count captain calls and recurring rounds including cancelled tasks', async () => {
    const rig = await Rig.make(1, { supervise: false });
    const rows = async () => (await rig.b.usage(null)).days[6]?.rows ?? [], of = async (task: string) => (await rows()).find((r) => typeof r.who === 'object' && r.who.task === task)?.spent;
    try {
      await rig.tell('Keep going: Run levels');
      await rig.until(() => rig.task('Run levels')?.state === 'asking', 6000);
      const { id = '', steady } = rig.task('Run levels') ?? {};
      expect(steady?.trips).toBe(3);
      expect(await of(id)).toMatchObject({ in: 3 * 2 * 1200, out: 3 * 2 * 80 });
      await rig.b.call('cancel', { task: id });
      await rig.until(rig.is('Run levels', 'done'));
      const slow = await rig.add('Long draft', 'Long draft');
      await rig.until(() => (rig.b.state.spent?.[slow.id]?.out ?? 0) > 0);
      await rig.b.call('cancel', { task: slow.id });
      expect(rig.b.state.cancelled?.map((t) => t.id)).toEqual([slow.id]);
      expect((await rows()).map((r) => r.who)).toEqual(expect.arrayContaining(['boss', { task: id }, { task: slow.id }]));
      expect((await rows()).map((r) => r.who)).not.toContain('gone');
      expect(rig.b.state.spent?.[slow.id]?.usd).toBeGreaterThan(0);
    } finally { await rig.end(); }
  });
  test('Update cost and capacity warnings and sample on demand', async () => {
    const rig = await Rig.make(1);
    try {
      expect(rig.b.state.usage).toMatchObject({ today: null, memoryLow: false });
      await rig.add('Draft a holiday notice.', 'Holiday notice');
      await rig.until(() => rig.task('Holiday notice')?.state === 'done');
      await rig.until(() => !!rig.b.state.usage?.today);
      const got = await rig.b.usage(null);
      expect(got.days).toHaveLength(7);
      expect(got.days[6]?.rows.map((r) => r.who)).toContain('boss');
      expect(got.load?.machines.map((m) => [m.id, m.cpu, m.used])).toEqual([[rig.b.state.computers[0]?.id, 6, 2.1]]);
      expect((await rig.b.usage('Missing computer')).load?.machines).toEqual([]);
      rig.w.others = 27.5;
      await rig.until(() => rig.b.state.usage?.memoryLow === true);
      rig.w.others = 9;
      await rig.until(() => rig.b.state.usage?.memoryLow === false);
    } finally { await rig.end(); }
  });
  test('Read weekly spending and local metrics independently', async () => {
    const rig = await Rig.make();
    try {
      await rig.crash();
      const parts = fakeParts(rig.w.url, join(rig.dir, 'data'));
      const load = vi.spyOn(parts.machines, 'load');
      rig.more = parts;
      rig.open();
      await rig.until(() => rig.b.state.memory.total > 0);
      const ledger = await rig.b.usage(null, 'days');
      expect(load).not.toHaveBeenCalled();
      expect(ledger.days).toHaveLength(7);
      expect(ledger.load).toBeNull();
      const machine = await rig.b.usage(null, 'load');
      expect(load).toHaveBeenCalledExactlyOnceWith(null);
      expect(machine.days).toEqual([]);
      expect(machine.load).not.toBeNull();
    } finally { await rig.end(); }
  });
  test('Keep relay balances and costs available during keeper timeouts', async () => {
    const rig = await Rig.make(0);
    try {
      await rig.crash();
      const parts = fakeParts(rig.w.url, join(rig.dir, 'data')), relay = parts.relay as FakeRelay;
      parts.machines.load = () => Promise.reject(new Error('keeper timeout'));
      relay.left = 0.999;
      rig.more = parts;
      rig.open();
      await rig.key();
      await rig.until(() => rig.b.state.usage?.credit === 0.99);
      const got = await rig.b.usage(null);
      expect(got.load).toBeNull();
      expect(got.days).toHaveLength(7);
    } finally { await rig.end(); }
  });
  test('Reconcile demo totals with task details', () => {
    const b = new DemoBackend({ data: mkdtempSync(join(dir, 'demo-')), media: '', scene: 'run', speed: 0 });
    const day = b.usage(null).days[6];
    expect(day?.all).toEqual(b.state.usage?.today);
    expect(Number(day?.all?.usd?.toFixed(2))).toBe(2.64);
    for (const r of day?.rows ?? []) if (typeof r.who === 'object') expect(r.spent).toEqual(b.state.spent?.[r.who.task]);
    b.close('signal');
  });
});
