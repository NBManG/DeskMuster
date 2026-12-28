import { afterEach, expect, test } from 'vitest';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { HandsError, type Hands } from '../../src/backend/hands/index.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { await rig.end(); });
const offline = (): Promise<never> => Promise.reject(new HandsError('offline'));
async function hands(change: (h: Hands) => Partial<Hands>): Promise<void> {
  rig = await Rig.make(1);
  await rig.crash();
  const { hands: h } = fakeParts(rig.w.url);
  rig.more = { hands: { ...h, ...change(h) }, pace: 200 };
  rig.open();
  await rig.until(() => rig.b.state.computers.every((c) => c.state === 'on' && c.screen !== null), 8000);
}
const log = (s: string) => rig.w.log.filter((l) => l.startsWith(s));

test('Retain takeover notes after failed answers', async () => {
  let first = true;
  await hands((h) => ({ answer: (...a) => { if (first) { first = false; return offline(); } return h.answer(...a); } }));
  const t = await rig.add('Send an email to the team.', 'Send email');
  await rig.until(rig.is('Send email', 'asking'));
  const computer = rig.b.state.computers[0]!.id;
  await rig.b.call('takeOver', { computer });
  await rig.tell('I changed row three', { to: computer, task: t.id });
  expect((await rig.b.call('answer', { task: t.id, text: 'Allow' })).ok).toBe(false);
  expect((await rig.b.call('answer', { task: t.id, text: 'Allow' })).ok).toBe(true);
  expect(log('answer ').join()).toContain('row three');
});

test('Keep notes across handback and a second takeover', async () => {
  await hands(() => ({}));
  const t = await rig.add('Send an email to the team.', 'Send email');
  await rig.until(rig.is('Send email', 'asking'));
  const computer = rig.b.state.computers[0]!.id;
  await rig.b.call('takeOver', { computer });
  await rig.tell('I changed row three', { to: computer, task: t.id });
  await rig.b.call('handBack', { computer });
  await rig.b.call('takeOver', { computer });
  await rig.tell('I also changed row two', { to: computer, task: t.id });
  expect((await rig.b.call('answer', { task: t.id, text: 'Allow' })).ok).toBe(true);
  expect(log('answer ').join()).toContain('row three');
  expect(log('answer ').join()).toContain('row two');
});

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
async function working(): Promise<{ id: string; computer: string; guest: () => string | undefined }> {
  rig.w.speed = 0;
  const t = await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => log('start ').length > 0 && rig.w.machines.get(rig.b.state.computers[0]!.id)?.job?.state === 'working');
  const computer = rig.b.state.computers[0]!.id;
  return { id: t.id, computer, guest: () => rig.w.machines.get(computer)?.job?.state };
}
const shown = () => [rig.b.state.computers[0]!.control, rig.b.state.tasks[0]!.state];

test.each(['lost reply', 'four-minute timeout'])('Recover a paused takeover after %s', async (how) => {
  let first = true;
  await hands((h) => ({ pause: async (...a) => { const got = await h.pause(...a); if (first) { first = false; throw new HandsError(how === 'lost reply' ? 'offline' : 'unknown'); } return got; } }));
  const { computer, guest } = await working();
  const got = await rig.b.call('takeOver', { computer });
  expect(got.ok).toBe(false);
  await rig.until(() => guest() === 'working');
  expect(shown()).toEqual(['ai', 'working']);
});

test('Recover a lost network pause acknowledgment', async () => {
  let first = true;
  await hands((h) => ({ pause: async (...a) => { const got = await h.pause(...a); if (first) { first = false; return offline(); } return got; } }));
  const { guest } = await working();
  rig.w.provider = 'offline'; await rig.b.call('checkAgain', {}); await wait(50);
  rig.w.provider = 'ok'; await rig.b.call('checkAgain', {}); await rig.until(() => guest() === 'working');
  expect(shown()).toEqual(['ai', 'working']);
});

test('Resume after crashing during pause', async () => {
  let hang = true;
  await hands((h) => ({ pause: async (...a) => { const got = await h.pause(...a); if (hang) return new Promise<never>(() => {}); return got; } }));
  const { computer, guest } = await working();
  void rig.b.call('takeOver', { computer }).catch(() => {});
  await rig.until(() => guest() === 'paused');
  hang = false;
  await rig.crash(); rig.open();
  await rig.until(() => rig.b.state.computers.every((c) => c.state === 'on' && c.screen !== null), 8000);
  await rig.until(() => guest() === 'working');
  expect(shown()).toEqual(['ai', 'working']);
});

test('Ignore late answer acknowledgments after review', async () => {
  const release = Promise.withResolvers<void>();
  await hands(h => ({ answer: async (...a) => { await h.answer(...a); await release.promise; } }));
  const t = await rig.add('Send an email to the team.', 'Send email');
  await rig.until(rig.is('Send email', 'asking'));
  const answer = rig.b.call('answer', { task: t.id, text: 'Allow' });
  try { await rig.until(() => t.state === 'done'); } finally { release.resolve(); await answer; }
  expect(t.state).toBe('done');
});

test.each([true, false])('Check actual activity after resume errors in %s', async moved => {
  let calls = 0;
  await hands(h => ({
    resume: async (...args) => {
      if (++calls > 1 || moved) await h.resume(...args);
      if (calls === 1) throw new HandsError('unknown');
    },
  }));
  const { computer, guest } = await working();
  rig.w.machines.get(computer)!.job!.state = 'paused';
  await rig.until(() => calls > 0 && guest() === 'working');
  expect(calls).toBe(moved ? 1 : 2);
  expect((await rig.b.call('takeOver', { computer })).ok).toBe(true);
  expect(guest()).toBe('paused');
});

test.each(['takeOver', 'pause', 'offline', 'asking'] as const)('Stay paused during %s', async how => {
  let calls = 0;
  await hands(() => ({ resume: async () => { calls++; } }));
  if (how === 'asking') {
    await rig.add('Send an email to the team.', 'Send email');
    await rig.until(rig.is('Send email', 'asking'));
    rig.w.machines.get(rig.b.state.computers[0]!.id)!.job!.state = 'paused';
  } else {
    const { computer, guest } = await working();
    if (how === 'offline') { rig.w.provider = 'offline'; await rig.b.call('checkAgain', {}); }
    else await rig.b.call(how, { computer });
    await rig.until(() => guest() === 'paused');
  }
  await wait(300);
  expect(calls).toBe(0);
});

test('Require two matching pause checks and avoid duplicate resumes', async () => {
  const release = Promise.withResolvers<void>();
  let polls = 0, calls = 0;
  const when: number[] = [];
  await hands(h => ({
    now: async a => {
      const n = await h.now(a);
      if (n?.state !== 'paused') return n;
      polls++;
      if (polls === 2) return { job: 'Another task', state: 'paused' };
      if (polls === 4) return { ...n, state: 'working' };
      if (polls === 6) return offline();
      return n;
    },
    resume: async (...args) => { calls++; when.push(polls); await release.promise; await h.resume(...args); },
  }));
  const { computer } = await working();
  rig.w.machines.get(computer)!.job!.state = 'paused';
  try {
    await rig.until(() => calls > 0);
    await wait(220);
    expect([calls, when, polls]).toEqual([1, [8], 8]);
  } finally { release.resolve(); }
});

test('Ignore stale pause checks during takeover', async () => {
  const release = Promise.withResolvers<void>();
  let polls = 0, calls = 0;
  await hands(h => ({
    now: async a => { const n = await h.now(a); if (n?.state === 'paused' && ++polls === 2) await release.promise; return n; },
    resume: async () => { calls++; },
  }));
  const { computer } = await working();
  rig.w.machines.get(computer)!.job!.state = 'paused';
  await rig.until(() => polls === 2);
  await rig.b.call('takeOver', { computer });
  expect(shown()).toEqual(['you', 'working']);
  release.resolve();
  await wait(50);
  expect(calls).toBe(0);
});

test('Avoid redispatch before startup acknowledgment', async () => {
  const release = Promise.withResolvers<void>();
  let starts = 0, polls = 0;
  await hands(h => ({
    watch: () => () => {},
    start: async (...args) => { starts++; await h.start(...args); await release.promise; },
    now: async a => { const n = await h.now(a); if (n?.state === 'paused') polls++; return n; },
  }));
  const { computer } = await working();
  rig.w.machines.get(computer)!.job!.state = 'paused';
  try { await rig.until(() => polls >= 7 || log('resume ').length > 0); expect(log('resume ')).toEqual([]); expect(starts).toBe(1); }
  finally { release.resolve(); }
});

test('Recheck activity after failed recovery before takeover', async () => {
  let calls = 0;
  await hands(h => ({
    resume: async (...args) => { if (++calls === 2) await h.resume(...args); throw new HandsError('unknown'); },
  }));
  const { computer, guest } = await working();
  rig.w.provider = 'offline';
  await rig.b.call('checkAgain', {});
  await rig.until(() => guest() === 'paused' && log('pause ').length > 0);
  await wait(30);
  rig.w.provider = 'ok';
  await rig.b.call('checkAgain', {});
  await rig.until(() => calls === 2 && guest() === 'working');
  expect((await rig.b.call('takeOver', { computer })).ok).toBe(true);
  expect(guest()).toBe('paused');
});
