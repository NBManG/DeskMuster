// Stop and budget changes can arrive while an inspection is still in progress.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Boss, type SteadyLook } from '../../src/backend/boss/boss.ts';
import { HandsError, type HandsEvent } from '../../src/backend/hands/index.ts';
import { FakeRelay } from '../../src/backend/fake/relay.ts';
import { KEY, Rig } from '../fake/start.ts';
let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); });
const delay = (ms = 400) => new Promise(ok => setTimeout(ok, ms));
const pc = { computer: 'pc-1' };
const starts = () => rig.w.log.filter((l) => l.startsWith('start ')).length;
const text = () => rig.w.page?.text;
const job = () => { const t = rig.task('Run'); if (!t) throw new Error('Task not found'); return t; };
const clock = () => { const c = rig.b.state.computers[0]?.clock; if (!c) throw new Error('Missing timer'); return c; };
async function make(pace = 20, speed = 60, count = 1) { rig = await Rig.make(count, { pace }); rig.w.speed = speed; }
async function start(t = 'Keep going: Run levels (Long run)') { await rig.tell(t); await rig.until(() => !!text() && rig.is('Run', 'working')()); }
const spend = (usd: number, calls = 10) => { const used = rig.relay.used.bind(rig.relay); rig.relay.used = h => h.startsWith('t-') ? { ...used(h), usd, calls } : used(h); };

test('Keep limit pauses through takeover', async () => {
  await make();
  await start();
  spend(5);
  await rig.until(rig.is('Run', 'asking'));
  const before = text();
  await rig.b.call('takeOver', pc);
  await rig.b.call('handBack', pc);
  await delay();
  expect(text()).toBe(before);
});

test('Discard inspections interrupted by takeover', async () => {
  await make(200, 80);
  const began = Promise.withResolvers<undefined>(), gate = Promise.withResolvers<undefined>();
  vi.spyOn(Boss.prototype, 'steady').mockImplementationOnce(async () => { began.resolve(undefined); await gate.promise; return { seen: 'Before takeover', result: 'reached', kind: 'none', hint: '', same_as: 0, tell: '', far: 'Previous state', news: '' } satisfies SteadyLook; });
  await start('Run 200 times: Run levels (Long run)');
  await began.promise;
  await rig.b.call('takeOver', pc);
  await rig.b.call('handBack', pc);
  await delay(180);
  gate.resolve(undefined);
  await delay();
  expect(job().state).toBe('working');
});

test('Stop without waiting for screenshots', async () => {
  await make();
  await start();
  const shot = rig.hands.shot;
  rig.hands.shot = async (...args) => { await delay(600); return shot(...args); };
  await rig.b.call('cancel', { task: job().id });
  const before = text();
  await rig.until(() => rig.w.log.some((l) => l.startsWith('stop ')), 400);
  await delay();
  expect(text()).toBe(before);
});

test('Stop recurring work when declined after drift', async () => {
  await make(100, 20);
  await start('Keep going: Run levels, Visit shop');
  await rig.until(rig.is('Run', 'asking'));
  const c = job().id;
  await rig.tell('Stop', { task: c });
  await delay(160);
  expect(job().state).toBe('done');
});

test('Count failed rounds despite successful inspections', async () => {
  await make(1000, 180);
  await start('Keep going: Run levels and get stuck');
  await delay(1900);
  expect(starts()).toBeLessThanOrEqual(3);
});

test('Ask once when review reaches the limit', async () => {
  await make(20, 80);
  const began = Promise.withResolvers<undefined>(), gate = Promise.withResolvers<undefined>();
  vi.spyOn(Boss.prototype, 'steady').mockImplementationOnce(async () => { began.resolve(undefined); await gate.promise; return { seen: 'Progress check', result: 'fine', kind: 'none', hint: '', same_as: 0, tell: '', far: '', news: '' } satisfies SteadyLook; });
  await start('Keep going: Run levels');
  await began.promise;
  spend(5);
  await rig.until(rig.is('Run', 'asking'));
  gate.resolve(undefined);
  await delay();
  expect(starts()).toBe(1);
});

test('Open another computer for work blocked by recurring tasks', async () => {
  await make(20, 40, 2);
  await rig.b.call('shutDown', { computer: 'pc-2' });
  await rig.until(() => rig.b.state.computers[1]?.state === 'off');
  await start('Keep going: Run levels');
  await rig.tell('Prepare Alpha');
  await rig.until(() => starts() > 4);
  expect(rig.task('Alpha')?.state).toBe('done');
});

test('Exclude downtime from elapsed time', async () => {
  await make();
  await start();
  await rig.b.close('quit');
  const before = clock();
  await delay(740);
  rig.open();
  await rig.until(() => starts() > 1);
  expect(job().steady?.before).toBeLessThan(before.spent + 500);
});

test('Forbid resubmission during answer inspection', async () => {
  await make(20, 20);
  const old = rig.hands.start;
  const looks: (boolean | undefined)[] = [];
  rig.hands.start = (a, o) => { looks.push(o.look); return old(a, o); };
  await rig.tell('Check: No evidence, Unclear result');
  await rig.until(rig.is('No evidence', 'asking'));
  expect(looks.at(-1)).toBe(true);
});

test('Ask after three failures to verify the stop count', async () => {
  await make(20, 45);
  vi.spyOn(Boss.prototype, 'steady').mockRejectedValue(new Error('broken'));
  await start('Run 2 times: Run levels');
  await rig.until(rig.is('Run', 'asking'));
  expect(job().question?.text).toContain('I can’t tell if');
  await delay(200);
  expect(starts()).toBeLessThanOrEqual(3);
});

test('Restore drift questions after restart', async () => {
  await make(100, 30);
  await start('Keep going: Run levels, Visit shop');
  await rig.until(rig.is('Run', 'asking'));
  const n = starts();
  await rig.b.close('quit');
  rig.open();
  await delay(600);
  expect(starts()).toBe(n);
});

test('Stop immediately during takeover', async () => {
  await make();
  await start();
  await rig.b.call('takeOver', pc);
  await rig.tell('Stop', { task: job().id, to: pc.computer });
  await rig.b.call('handBack', pc);
  await delay();
  expect(job().state).toBe('done');
});

test('Revoke tokens when work continues past the limit', async () => {
  await make();
  await start();
  rig.hands.pause = async () => { throw new Error('fail'); };
  spend(5);
  await rig.until(rig.is('Run', 'asking'));
  const before = text();
  await delay();
  await rig.until(() => rig.w.log.some((l) => l.startsWith('stop ')));
  expect(text()).toBe(before);
});

test('Preserve answers during read-only inspection', async () => {
  await make(20, 20);
  const old = rig.hands.start;
  const orders: string[] = [];
  let n = 0;
  rig.hands.start = (a, o) => { orders.push(o.text); return old(a, o); };
  const real = rig.hands.watch;
  const rewrite = (got: (e: HandsEvent) => void) => (e: HandsEvent) => got(e.type === 'state' && e.state === 'done' ? { ...e, summary: ++n === 1 ? 'Meadow Cafe is cheapest at $68 per person.' : 'The results page is open.' } : e);
  await rig.b.call('shutDown', pc);
  await rig.until(() => rig.b.state.computers[0]?.state === 'off');
  rig.hands.watch = (a, after, got) => real(a, after, rewrite(got));
  await rig.b.call('start', pc);
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  await rig.tell('First check No evidence, Unclear result, then handle Apply there');
  await rig.until(rig.is('No evidence', 'asking'));
  await rig.b.call('answer', { task: rig.task('No evidence')?.id ?? '', text: 'Accept as is' });
  await rig.until(() => orders.length > 2);
  expect(orders.at(-1)).toContain('$68 per person');
});

test('Count captain inspections toward limits', async () => {
  await make(20, 45);
  await start();
  spend(.1, 4999);
  await rig.until(() => !!job().steady?.looked);
  await delay(450);
  expect(job().state).toBe('asking');
});

test('Continue when settlement falls below the limit', async () => {
  await make(20, 60);
  await start();
  const p = rig.hands.pause;
  rig.hands.pause = async (...args) => { spend(4.8); return p(...args); };
  spend(5.01);
  await delay(420);
  expect(job().state).toBe('working');
});

test('Change the limit without interrupting the round', async () => {
  await make(20, 60);
  await start();
  await rig.tell('Ask at $9 instead');
  await rig.until(() => job().steady?.stopAt === 9);
  await delay(650);
  expect(starts()).toBe(1);
});

test('Preserve inspection costs after restart', async () => {
  await make(20, 40);
  await start();
  await rig.until(() => (job().steady?.usd ?? 0) >= .01);
  const usd = job().steady?.usd ?? 0;
  await rig.b.close('quit');
  rig.open();
  await rig.until(() => starts() >= 2);
  await delay(80);
  expect(job().steady?.usd).toBeGreaterThanOrEqual(usd);
});
for (const settled of [null, .10]) test(`Count interrupted inspections once using ${settled === null ? "saved" : "settled"} costs`, async () => {
  await make(100, 40);
  let holder = '';
  const look = Boss.prototype.steady, gate = Promise.withResolvers<void>();
  vi.spyOn(Boss.prototype, 'steady').mockImplementationOnce(async function (this: Boss, q) {
    const reply = await look.call(this, q);
    await gate.promise;
    return reply;
  });
  const used = rig.relay.used.bind(rig.relay);
  rig.relay.used = h => {
    const one = used(h);
    if (!h.startsWith('boss/watch-') || !one.calls) return one;
    holder = h;
    return { ...one, usd: .25 };
  };
  try {
    await start();
    await rig.until(() => job().steady?.usd === .25);
    await rig.b.close('quit');
    const relay = new FakeRelay(rig.w.url);
    if (settled !== null) relay.spend(holder, { calls: 1, usd: settled, unpriced: 0, over: null });
    rig.more = { relay, pace: 20 };
    rig.open();
    await rig.until(() => starts() >= 2);
    await delay(120);
    expect(job().steady?.usd).toBe(settled ?? .25);
  } finally { gate.resolve(); }
});
async function events(fn: (e: HandsEvent) => HandsEvent) {
  const real = rig.hands.watch;
  await rig.b.call('shutDown', pc);
  await rig.until(() => rig.b.state.computers[0]?.state === 'off');
  rig.hands.watch = (a, after, got) => real(a, after, (e) => { got(fn(e)); });
  await rig.b.call('start', pc);
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
}

test('Keep inspection read-only after extending a limit', async () => {
  await make(20, 30);
  const old = rig.hands.start;
  const looks: (boolean | undefined)[] = [];
  rig.hands.start = (a, o) => { looks.push(o.look); return old(a, o); };
  await events(e => e.type === 'state' && e.state === 'done' && e.job.endsWith('-2') ? { ...e, state: 'failed', why: 'budget', detail: '' } : e);
  await rig.tell('Handle: Apply, Unclear result');
  await rig.until(rig.is('Apply', 'asking'));
  const task = rig.task('Apply') ?? job();
  await rig.b.call('retry', { task: task.id });
  await rig.until(() => starts() >= 3);
  await delay(360);
  expect(looks.at(-1)).toBe(true);
});

test('Keep approval pending across takeover', async () => {
  await make(20, 60);
  const old = rig.hands.start;
  let n = 0;
  rig.hands.start = (a, o) => old(a, ++n === 1 ? { ...o, text: 'Send email' } : o);
  await rig.tell('Keep going: Run levels');
  await rig.until(rig.is('Run', 'asking'));
  const task = job().id;
  await rig.b.call('takeOver', pc);
  await rig.b.call('handBack', pc);
  await delay(140);
  expect(job().question?.text).toContain('Send');
  expect(starts()).toBe(1);
  await rig.b.call('answer', { task, text: 'Allow' });
  await rig.until(() => starts() >= 2);
  await rig.b.call('cancel', { task });
  await rig.until(rig.is('Run', 'done'));
  expect(starts()).toBe(2);
});

test('Exclude pauses and retain notes for future rounds', async () => {
  await make(20, 50);
  const old = rig.hands.start;
  const texts: string[] = [];
  rig.hands.start = (a, o) => { texts.push(o.text); return old(a, o); };
  await start('Keep going: Run levels');
  await rig.b.call('pause', pc);
  const before = clock().spent;
  await delay(400);
  expect(clock().since).toBeNull();
  await rig.b.call('resume', pc);
  expect(clock().spent).toBeLessThan(before + 200);
  await rig.tell('Update Run levels: Attack the one on the left');
  await rig.until(() => starts() >= 4);
  expect(texts.at(-1)).toContain('Attack the one on the left');
});

test('Retain takeover notes across rounds', async () => {
  await make(20, 60);
  const old = rig.hands.start;
  const texts: string[] = [];
  rig.hands.start = (a, o) => { texts.push(o.text); return old(a, o); };
  await start('Keep going: Run levels');
  await rig.b.call('takeOver', pc);
  await rig.tell('From now on, attack the one on the left', { to: pc.computer, task: job().id });
  await rig.b.call('handBack', pc);
  await rig.until(() => starts() >= 4);
  expect(texts.at(-1)).toContain('From now on, attack the one on the left');
});

test('Discard inspection results after stop', async () => {
  await make(200, 50);
  const began = Promise.withResolvers<undefined>(), gate = Promise.withResolvers<undefined>();
  vi.spyOn(Boss.prototype, 'steady').mockImplementationOnce(async () => { began.resolve(undefined); await gate.promise; return { seen: 'Before', result: 'reached', kind: 'none', hint: '', same_as: 0, tell: '', far: 'Stale', news: 'Stale' } satisfies SteadyLook; });
  await start('Run 200 times: Run levels (Long run)');
  await began.promise;
  await rig.b.call('cancel', { task: job().id });
  await rig.until(rig.is('Run', 'done'));
  gate.resolve(undefined);
  await delay(160);
  expect(job().state).toBe('done');
  expect(job().result?.summary).not.toContain('Stale');
  expect(starts()).toBe(1);
});

test('Continue on another computer after failure', async () => {
  await make(20, 45, 2);
  await start('Keep going: Run levels (Long run)');
  expect((await rig.b.call('remove', pc)).ok).toBe(false);
  rig.w.breakMachine(pc.computer, 'failed');
  await rig.until(() => job().computer === 'pc-2' && starts() >= 2);
  expect((await rig.b.call('remove', pc)).ok).toBe(true);
  await delay(250);
  expect(job().state).toBe('working');
  expect(starts()).toBe(2);
});

test('Check limits after restart even on static frames', async () => {
  await make(220, 40);
  await start();
  rig.w.speed = 0;
  await delay(300);
  await rig.crash();
  rig.open();
  spend(5.1);
  await delay(1400);
  expect(job().question?.kind).toBe('limit');
});

test('Honor updated stop conditions during inspection', async () => {
  await make(150, 75);
  const began = Promise.withResolvers<undefined>(), gate = Promise.withResolvers<undefined>();
  vi.spyOn(Boss.prototype, 'steady').mockImplementationOnce(async () => { began.resolve(undefined); await gate.promise; return { seen: 'Original request', result: 'reached', kind: 'none', hint: '', same_as: 0, tell: '', far: '2 runs', news: '' } satisfies SteadyLook; });
  await start('Run 2 times: Run levels (Long run)');
  await began.promise;
  await rig.tell('Update Run levels (Long run): Run 20 times');
  await rig.until(() => rig.b.state.talk.some(m => m.text.includes('I passed')));
  gate.resolve(undefined);
  await delay(400);
  expect(job().state).toBe('working');
});

test('Discard inspections from previous rounds', async () => {
  await make(750, 205);
  const old = rig.hands.start;
  let n = 0;
  rig.hands.start = (a, o) => old(a, ++n === 1 ? { ...o, text: 'Ongoing task. Run levels' } : o);
  const began = Promise.withResolvers<undefined>(), gate = Promise.withResolvers<undefined>();
  vi.spyOn(Boss.prototype, 'steady').mockImplementationOnce(async () => { began.resolve(undefined); await gate.promise; return { seen: 'Original request', result: 'reached', kind: 'none', hint: '', same_as: 0, tell: '', far: 'Stale', news: 'Stale' } satisfies SteadyLook; });
  await start('Run 200 times: Run levels (Long run)');
  await began.promise;
  await rig.until(() => starts() > 1);
  gate.resolve(undefined);
  await delay(250);
  expect(job().state).toBe('working');
  expect(rig.b.state.talk.some(m => m.text.includes('Stale'))).toBe(false);
});

test('Stop before another round when final inspection exhausts the budget', async () => {
  await make(20, 70);
  await start('Keep going: Run levels');
  spend(4.999, 10);
  await rig.until(rig.is('Run', 'asking'));
  await delay(360);
  expect(starts()).toBe(1);
});

test('Request more budget after pending approval', async () => {
  await make(20, 160);
  const old = rig.hands.start;
  let n = 0;
  rig.hands.start = (a, o) => old(a, ++n === 1 ? { ...o, text: 'Send email' } : o);
  await rig.tell('Keep going: Run levels');
  await rig.until(rig.is('Run', 'asking'));
  spend(5);
  await delay(200);
  expect(job().question?.text).toContain('Send');
  await rig.b.call('answer', { task: job().id, text: 'Allow' });
  await rig.until(() => job().question?.kind === 'limit');
  expect(starts()).toBe(1);
});

test('Restore limit questions after restart', async () => {
  await make(20, 60);
  await start();
  spend(5.2);
  await rig.until(rig.is('Run', 'asking'));
  const n = starts();
  await rig.b.close('quit');
  rig.open();
  spend(5.2);
  await rig.until(() => job().question?.kind === 'failed');
  await delay(200);
  expect(starts()).toBe(n);
  await rig.b.call('retry', { task: job().id });
  await rig.until(() => starts() > n);
  await delay(300);
  expect(job().steady?.stopAt).toBeCloseTo(10.2);
  expect(job().state).toBe('working');
  expect(starts()).toBe(n + 1);
});

test('Complete legacy records', async () => {
  await make(20, 55);
  rig.w.speed = 0;
  await rig.tell('Prepare Regular task');
  await rig.until(rig.is('Regular task', 'working'));
  await rig.b.close('quit');
  const { Store } = await import('../../src/backend/real/store.ts');
  const db = new Store(`${rig.dir}/data`), all = db.read();
  for (const [k, v] of all)
    if (k.startsWith('job/')) {
      const j = v as Record<string, unknown> & { task: Record<string, unknown> };
      for (const t of ['run', 'where', 'learns', 'follows', 'said', 'sends', 'showed', 'blind'])
        delete j[t];
      delete j.task.steady;
      delete j.task.leaves;
    }
  db.save(all);
  db.close();
  rig.w.speed = 20;
  rig.open();
  const limit: number[][] = [];
  const issue = rig.relay.issue.bind(rig.relay);
  rig.relay.issue = g => { if (g.holder.startsWith('t-'))
    limit.push([g.calls, g.usd]); return issue(g); };
  await rig.until(rig.is('Regular task', 'done'));
  expect(rig.task('Regular task')?.files[0]?.name).toBe('Regular task.docx');
  expect(limit[0]).toEqual([150, 1]);
});

test('Move work after confirmation when the computer fails at the limit', async () => {
  await make(20, 40, 2);
  await start();
  spend(5.20);
  await rig.until(rig.is('Run', 'asking'));
  rig.w.breakMachine('pc-1', 'failed');
  await rig.until(() => job().question?.kind === 'failed');
  await delay(150);
  expect(starts()).toBe(1);
  await rig.b.call('retry', { task: job().id });
  await rig.until(() => starts() >= 2);
  await delay(240);
  expect(starts()).toBe(2);
  expect(job().steady?.stopAt).toBeCloseTo(10.2);
  expect(job().computer).toBe('pc-2');
  expect(job().state).toBe('working');
});

const sent = () => rig.w.log.filter((l) => l.startsWith('submit '));
function looks(): (boolean | undefined)[] {
  const all: (boolean | undefined)[] = [], { start: old } = rig.hands;
  rig.hands.start = (a, o) => { all.push(o.look); return old(a, o); };
  return all;
}

test.each(['offline', 'key'] as const)('Keep inspection read-only after recovery from %s', async (kind) => {
  await make(20, 30);
  const all = looks();
  await events((e) => {
    if (e.type !== 'state' || e.state !== 'done' || !e.job.endsWith('-2')) return e;
    rig.relay.onTrouble(kind === 'key' ? { kind, provider: 'openrouter' } : { kind });
    setTimeout(() => { if (kind === 'key') void rig.b.call('setKey', { provider: 'openrouter', key: KEY }); rig.relay.onTrouble(null); }, 140);
    return { ...e, state: 'failed', why: 'model', detail: 'offline' };
  });
  await rig.tell('Handle: Apply, Unclear result');
  await rig.until(() => all.length >= 3);
  await rig.until(() => rig.is('Apply', 'done')() || rig.is('Apply', 'asking')());
  expect(sent()).toHaveLength(1);
  expect(all.slice(1).every((x) => x === true)).toBe(true);
});

test('Discard stale revision requests after manual fixes', async () => {
  await make(20, 30);
  const before = Promise.withResolvers<undefined>(), gate = Promise.withResolvers<undefined>(), real = Boss.prototype.review;
  vi.spyOn(Boss.prototype, 'review').mockImplementationOnce(async function (this: Boss, q) {
    const v = await real.call(this, q);
    before.resolve(undefined);
    await gate.promise;
    return v;
  });
  await rig.tell('Handle: Log two cars');
  await before.promise;
  await rig.b.call('takeOver', pc);
  if (rig.w.page) rig.w.page.text += '\nCA22222 registered';
  await rig.b.call('handBack', pc);
  gate.resolve(undefined);
  await rig.until(() => rig.is('Log two cars', 'done')() || rig.is('Log two cars', 'asking')());
  expect(sent()).toHaveLength(1);
});

test('Cancel during preparation before dispatch', async () => {
  await make(20, 15);
  const began = Promise.withResolvers<undefined>(), gate = Promise.withResolvers<undefined>(), { tidy } = rig.hands;
  rig.hands.tidy = async (a) => { began.resolve(undefined); await gate.promise; return tidy(a); };
  await rig.tell('Keep going: Run levels');
  await began.promise;
  await rig.b.call('cancel', { task: job().id });
  gate.resolve(undefined);
  await rig.until(rig.is('Run', 'done'));
  await delay(200);
  expect(starts()).toBe(0);
});

test.each(['Stop', 'Please stop'])('Stop selected work on %s without waiting for the captain', async (words) => {
  await make(20, 45);
  await start();
  const plan = vi.spyOn(Boss.prototype, 'plan').mockRejectedValue(new Error('no response'));
  await rig.tell(words, { task: job().id });
  await rig.until(() => rig.w.log.some((l) => l.startsWith('stop ')), 400);
  await rig.until(rig.is('Run', 'done'));
  expect(plan).not.toHaveBeenCalled();
});

test.each([
  ['Please stop now, then check the time.', true],
  ['Don’t stop, go faster.', false],
  ['Stop after another ten runs.', false],
] as const)('Handle “%s” if the captain cannot respond', async (words, stops) => {
  await make(20, 45);
  await start();
  const plan = vi.spyOn(Boss.prototype, 'plan').mockRejectedValue(new Error('no response'));
  await rig.tell(words, { task: job().id });
  await rig.until(() => plan.mock.calls.length > 0);
  if (stops) {
    await rig.until(rig.is('Run', 'done'));
    expect(rig.b.state.talk.map((m) => m.text).join()).toContain('I’ve stopped “Run levels (Long run)”.');
  } else {
    await delay(250);
    expect(job().state).toBe('working');
  }
});

test('Avoid charging twice for repeated final inspections', async () => {
  await make(20, 120);
  const seen = Promise.withResolvers<undefined>(), gate = Promise.withResolvers<undefined>(), real = Boss.prototype.steady, used = rig.relay.used.bind(rig.relay);
  rig.relay.used = (h) => { const cost = used(h); return h.startsWith('t-') ? { ...cost, usd: 4.94, calls: 10 } : h.startsWith('boss/c-') ? { ...cost, usd: 0.025 * cost.calls } : cost; };
  vi.spyOn(Boss.prototype, 'steady').mockImplementationOnce(async function (this: Boss, q) { const v = await real.call(this, q); seen.resolve(undefined); await gate.promise; return v; });
  await rig.tell('Keep going: Run levels');
  await seen.promise;
  await rig.b.call('takeOver', pc);
  await rig.b.call('handBack', pc);
  gate.resolve(undefined);
  await rig.until(() => job().state === 'asking' || starts() > 1);
  expect(job().state).toBe('working');
});

test('Check budget before resuming after drift', async () => {
  await make(100, 55);
  await start('Keep going: Run levels, Visit shop');
  await rig.until(rig.is('Run', 'asking'));
  expect(job().question?.text).toContain('visiting the shop');
  spend(5);
  const n = starts(), before = text();
  await rig.b.call('answer', { task: job().id, text: 'Continue' });
  await delay(220);
  expect(job().question?.kind).toBe('limit');
  expect([starts(), text()]).toEqual([n, before]);
});

test('Allow takeover after extending the budget during inspection', async () => {
  await make(20, 70);
  const began = Promise.withResolvers<undefined>(), gate = Promise.withResolvers<undefined>(), real = Boss.prototype.steady, { start: old } = rig.hands;
  vi.spyOn(Boss.prototype, 'steady').mockImplementationOnce(async function (this: Boss, q) { const v = await real.call(this, q); began.resolve(undefined); await gate.promise; return v; });
  let n = 0;
  rig.hands.start = (a, o) => old(a, ++n === 1 ? o : { ...o, text: `${o.text} Run levels (Long run)` });
  await rig.tell('Keep going: Run levels');
  await began.promise;
  spend(5);
  await rig.until(() => job().question?.kind === 'limit');
  await rig.b.call('retry', { task: job().id });
  await rig.until(() => starts() === 2 && !!text()?.includes('3 runs'));
  expect((await rig.b.call('takeOver', pc)).ok).toBe(true);
  const before = text();
  await delay(300);
  gate.resolve(undefined);
  expect(text()).toBe(before);
});

test('Resume when the limit rises during a stop', async () => {
  await make(10, 70);
  const { start: old, pause } = rig.hands, began = Promise.withResolvers<undefined>(), gate = Promise.withResolvers<undefined>();
  let n = 0;
  rig.hands.start = (a, o) => old(a, ++n === 1 ? { ...o, text: 'Endless' } : o);
  rig.hands.pause = async (...args) => { began.resolve(undefined); await gate.promise; return pause(...args); };
  await events((e) => { if (e.type === 'state' && e.state === 'failed' && e.why === 'budget') spend(5); return e; });
  await rig.tell('Keep going: Run levels');
  await began.promise;
  await rig.tell('Ask at $9 instead');
  await rig.until(() => job().steady?.stopAt === 9);
  gate.resolve(undefined);
  await rig.until(() => starts() > 1);
  expect(job().state).toBe('working');
});

test('Skip paid inspections while waiting for approval', async () => {
  await make(20, 70);
  const began = Promise.withResolvers<undefined>(), gate = Promise.withResolvers<undefined>(), real = Boss.prototype.steady;
  const steady = vi.spyOn(Boss.prototype, 'steady').mockImplementationOnce(async function (this: Boss, q) { const v = await real.call(this, q); began.resolve(undefined); await gate.promise; return v; });
  await rig.tell('Keep going: Run levels');
  await began.promise;
  spend(5);
  await rig.until(() => job().question?.kind === 'limit');
  await rig.tell('Update Run levels: Leave the chests closed');
  await rig.until(() => rig.b.state.talk.some((m) => m.text.includes('I passed')));
  gate.resolve(undefined);
  await delay(250);
  expect(steady).toHaveBeenCalledTimes(1);
});

test('Wait for stop confirmation before reporting success', async () => {
  await make(20, 45);
  await start();
  const { stop } = rig.hands, gate = Promise.withResolvers<undefined>();
  rig.hands.stop = async (...args) => { await gate.promise; return stop(...args); };
  await rig.b.call('cancel', { task: job().id });
  await delay(600);
  expect([job().state, job().line]).toEqual(['working', 'Stopping']);
  gate.resolve(undefined);
  await rig.until(rig.is('Run', 'done'));
});

test('Discard stale file inventories after manual fixes', async () => {
  await make(20, 0);
  const { files } = rig.hands, seen = Promise.withResolvers<undefined>(), gate = Promise.withResolvers<undefined>();
  let k = 0;
  await rig.tell('Prepare Unsaved file');
  await rig.until(() => starts() > 0);
  rig.hands.files = async (a) => { const list = await files(a); if (++k === 1) { seen.resolve(undefined); await gate.promise; } return list; };
  rig.w.speed = 20;
  await seen.promise;
  await rig.b.call('takeOver', pc);
  const file = join(rig.dir, 'world', 'vm', pc.computer, 'work', 'Unsaved file.docx');
  writeFileSync(file, 'User note');
  await rig.b.call('handBack', pc);
  gate.resolve(undefined);
  await rig.until(rig.is('Unsaved file', 'done'));
  expect(k).toBeGreaterThan(1);
  expect(readFileSync(file, 'utf8')).toBe('User note');
  expect(starts()).toBe(1);
});

test.each(['computer failure', 'restart', 'three minutes offline'])('Keep retries read-only after %s', async (how) => {
  const deaf = how === 'three minutes offline';
  await make(deaf ? 600 : 20, 60);
  const all = looks(), { now } = rig.hands;
  let gone = false;
  rig.hands.now = (a) => gone ? Promise.reject(new HandsError('offline')) : now(a);
  await rig.tell('Handle: No evidence, Unclear result');
  await rig.until(() => all.length === 2);
  rig.w.speed = 0;
  let later = all;
  if (how === 'computer failure') { rig.w.breakMachine('pc-1', 'failed'); await delay(200); await rig.b.call('start', pc); }
  if (how === 'restart') { await rig.b.close('quit'); rig.open(); later = looks(); }
  if (deaf) gone = true;
  await rig.until(rig.is('No evidence', 'asking'), 9000);
  gone = false;
  rig.w.speed = 30;
  const n = later === all ? 2 : 0;
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  expect((await rig.b.call('retry', { task: rig.task('No evidence')?.id ?? '' })).ok).toBe(true);
  await rig.until(() => later.length > n, 9000);
  await delay(200);
  expect(later.slice(n).every((x) => x === true)).toBe(true);
  expect(sent()).toHaveLength(1);
});
