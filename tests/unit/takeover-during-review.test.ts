import { afterEach, expect, test, vi } from 'vitest';
import { Boss } from '../../src/backend/boss/boss.ts';
import { fakeParts } from '../../src/backend/fake/index.ts';
import type { Hands } from '../../src/backend/hands/index.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); });
const next = () => new Promise<void>(ok => setImmediate(ok));
const pc = () => rig.b.state.computers[0]!;
const job = () => rig.w.machines.get(pc().id)!.job!;
const hold = () => rig.b.call('takeOver', { computer: pc().id });
const back = () => rig.b.call('handBack', { computer: pc().id });
async function make(change: (h: Hands) => Partial<Hands>, pace = 20) {
  rig = await Rig.make(1);
  await rig.crash();
  const { hands } = fakeParts(rig.w.url);
  rig.more = { hands: { ...hands, ...change(hands) }, pace };
  rig.open();
}
async function working() {
  rig.w.speed = 0;
  await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => job()?.state === 'working');
}

test('Discard frames captured during takeover', async () => {
  const shooting = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  const watch = vi.spyOn(Boss.prototype, 'watch');
  await make(h => ({ shot: async (...a) => { const image = await h.shot(...a); shooting.resolve(); await go.promise; return image; } }), 200);
  rig.w.speed = 60;
  await rig.add('Prepare Long draft A', 'Long draft A');
  await shooting.promise;
  expect(await hold()).toEqual({ ok: true });
  go.resolve();
  await next();
  expect(pc().control).toBe('you');
  expect(watch).not.toHaveBeenCalled();
});

test.each(['Draft A', 'Bad totals'])('Review after handback with notes for %s', async title => {
  const reading = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  const review = vi.spyOn(Boss.prototype, 'review');
  await make(h => ({ read: async (...args) => { const file = await h.read(...args); reading.resolve(); await go.promise; return file; } }));
  const t = await rig.add('Prepare ' + title, title);
  await reading.promise;
  expect(await hold()).toEqual({ ok: true });
  await rig.tell('I changed the title', { to: pc().id });
  go.resolve();
  await next();
  expect([pc().control, t.state, review.mock.calls.length]).toEqual(['you', 'working', 0]);
  await back();
  if (title === 'Draft A') {
    await rig.until(rig.is(title, 'done'));
    expect(review).toHaveBeenCalledTimes(1);
  } else {
    await rig.until(() => job().order.id !== t.id + '-1');
    expect(job().order.text).toContain('The user just took over');
    expect(job().order.text).toContain('I changed the title');
  }
});

test('Delay result reads after takeover', async () => {
  const read = vi.fn<Hands['read']>();
  await make(h => ({ read: read.mockImplementation(h.read) }), 5);
  rig.w.showing = true;
  await working();
  expect(await hold()).toEqual({ ok: true });
  expect([pc().control, job().state, read.mock.calls.length]).toEqual(['you', 'done', 0]);
  rig.w.showing = false;
  await back();
  await rig.until(rig.is('Long draft A', 'done'));
  expect(read).toHaveBeenCalled();
});

test.each([true, false])('Respect the latest control request during %s', async again => {
  const pausing = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  await make(h => ({ pause: async (...args) => { pausing.resolve(); await go.promise; return h.pause(...args); } }));
  await working();
  const first = hold();
  await pausing.promise;
  const all = [first, back()];
  if (again) all.push(hold());
  go.resolve();
  for (const answer of await Promise.all(all)) expect(answer).toEqual({ ok: true });
  expect([pc().control, job().state]).toEqual(again ? ['you', 'paused'] : ['ai', 'working']);
  if (!again) { rig.w.speed = 10; await rig.until(rig.is('Long draft A', 'done')); }
});

test('Wait for delegated replies and pause before takeover', async () => {
  const sent = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  await make(h => ({ answer: async (...args) => { sent.resolve(); await go.promise; return h.answer(...args); } }));
  await rig.add('Draft a note for our contact in Chinese.', 'Contact question');
  await sent.promise;
  const taking = hold();
  await next();
  const before = pc().control;
  go.resolve();
  expect(await taking).toEqual({ ok: true });
  expect([before, pc().control, job().state]).toEqual(['ai', 'you', 'paused']);
});

test('Keep takeover paused when connectivity returns', async () => {
  const pausing = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  const resume = vi.fn<Hands['resume']>();
  let turn: Promise<unknown> = Promise.resolve();
  const line = <T,>(doing: () => Promise<T>): Promise<T> => { const mine = turn.then(doing); turn = mine.catch(() => {}); return mine; };
  await make(h => ({
    pause: (a, id) => line(async () => {
      pausing.resolve();
      await go.promise;
      return (await h.now(a))?.state === 'paused' ? 'paused' : h.pause(a, id);
    }),
    resume: resume.mockImplementation((...args) => line(() => h.resume(...args))),
    hint: (...args) => line(() => h.hint(...args)),
  }));
  await working();
  rig.w.provider = 'offline';
  const offline = rig.b.call('checkAgain', {});
  await pausing.promise;
  const taking = hold();
  rig.w.provider = 'ok';
  const online = rig.b.call('checkAgain', {});
  await rig.until(() => !rig.b.state.trouble);
  go.resolve();
  await Promise.all([offline, online]);
  expect(await taking).toEqual({ ok: true });
  expect([pc().control, job().state, resume.mock.calls.length]).toEqual(['you', 'paused', 0]);
});

test('Pause after network recovery', async () => {
  await make(() => ({}));
  await working();
  rig.w.provider = 'offline';
  await rig.b.call('checkAgain', {});
  await rig.until(() => job().state === 'paused');
  rig.w.provider = 'ok';
  await rig.b.call('checkAgain', {});
  await rig.until(() => job().state === 'working');
  expect(await hold()).toEqual({ ok: true });
  expect([pc().control, job().state]).toEqual(['you', 'paused']);
});
