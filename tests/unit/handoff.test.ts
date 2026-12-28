import { afterEach, expect, test, vi } from 'vitest';
import { Boss } from '../../src/backend/boss/boss.ts';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { Rig } from '../fake/start.ts';
import * as worker from '../fake/deeds.ts';
import { HandsError, type Hands } from '../../src/backend/hands/index.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); });
async function make(change: (h: Hands) => Partial<Hands>, pace = 20) {
  rig = await Rig.make(1);
  await rig.crash();
  const { hands } = fakeParts(rig.w.url);
  rig.more = { pace, hands: { ...hands, ...change(hands) } };
  await open();
}
async function open() {
  const hands = rig.more.hands ?? fakeParts(rig.w.url).hands;
  const connected = Promise.withResolvers<void>();
  rig.more.hands = { ...hands, last: a => { connected.resolve(); return hands.last(a); } };
  rig.open();
  await connected.promise;
}
const job = () => rig.w.machines.get(rig.b.state.computers[0]!.id)!.job!;
const pc = () => rig.b.state.computers[0]!;

test('Send supplemental instructions separately after approval', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Send an email to the team.', 'Send email');
  await rig.until(() => t.state === 'asking');
  rig.w.speed = 0;
  await rig.tell('Update Send email: Use a bold heading');
  await rig.until(() => !rig.b.state.thinking);
  expect(rig.w.log.some(x => x.startsWith('hint '))).toBe(false);
  expect((await rig.b.call('answer', { task: t.id, text: 'Allow' })).ok).toBe(true);
  expect(rig.w.log.filter(x => /^(answer|hint) /.test(x))).toEqual([
    expect.stringMatching(/^answer .*"allow":true/), expect.stringMatching(/^hint .*Use a bold heading/),
  ]);
});

test('Drop stale questions and deliver pending notes on handback', async () => {
  await make(() => ({}));
  const t = await rig.add('Draft a note for our contact.', 'Contact question');
  await rig.until(() => t.state === 'asking');
  rig.w.speed = 0;
  await rig.tell('Update Contact question: Use a bold heading');
  await rig.until(() => !rig.b.state.thinking);
  const vm = rig.w.machines.get(pc().id)!;
  await rig.more.hands!.hint(vm.agent!, job().order.id, 'My earlier reply');
  await rig.until(() => job().state === 'working');
  const computer = pc().id;
  expect((await rig.b.call('takeOver', { computer })).ok).toBe(true);
  expect(t.question).toBeNull();
  expect((await rig.b.call('handBack', { computer })).ok).toBe(true);
  expect(rig.w.log.find(x => x.startsWith('resume '))).toContain('Use a bold heading');
});

test('End takeover after three minutes without a stop response', async () => {
  const release = Promise.withResolvers<'paused'>();
  let mute = false;
  await make(h => ({
    pause: () => { mute = true; return release.promise; },
    now: a => mute ? Promise.reject(new HandsError('offline')) : h.now(a),
  }), 200);
  rig.w.speed = 0;
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => job()?.state === 'working');
  const hold = rig.b.call('takeOver', { computer: pc().id });
  try {
    await rig.until(() => t.state === 'asking', 1800);
    expect(t.question?.text).toContain('hasn’t responded for three minutes');
    expect(await Promise.race([hold, new Promise(ok => setTimeout(ok, 200))])).toEqual({ ok: false, why: 'not-now' });
    expect(pc().control).toBe('ai');
    expect(rig.b.state.talk.at(-1)?.text).toMatch(/Office 1.*can’t tell.*take over.*Trying the task again.*cancel/);
  } finally { release.resolve('paused'); await hold; }
});

test('Wait for cancellation even before the start acknowledgment', async () => {
  const release = Promise.withResolvers<void>();
  await make(h => ({ watch: () => () => {}, start: async (...args) => { await h.start(...args); await release.promise; } }));
  vi.spyOn(worker, 'deeds').mockReturnValueOnce([{ text: 'Fill out the form' }, { text: 'Submit', submits: 'Test registration' }]);
  rig.w.speed = 200;
  const t = await rig.add('Register a visitor.', 'Register');
  const vm = rig.w.machines.get(pc().id)!;
  await rig.until(() => vm.events.some(e => e.type === 'action'));
  await rig.b.call('cancel', { task: t.id });
  const hold = rig.b.call('takeOver', { computer: pc().id });
  try {
    await rig.until(() => job().state === 'stopped', 1000);
    expect(pc().control).toBe('ai');
  } finally { release.resolve(); await hold; }
  expect(pc().control).toBe('you');
  const steps = vm.events.length;
  await new Promise(ok => setTimeout(ok, 250));
  expect(vm.events).toHaveLength(steps);
  expect(rig.w.log.some(l => l.startsWith('submit '))).toBe(false);
});

test('Block takeover and dispatch until cancellation settles', async () => {
  const giving = Promise.withResolvers<void>(), delivered = Promise.withResolvers<void>();
  const stopped = Promise.withResolvers<void>();
  let calls = 0;
  await make(h => ({
    start: async (...args) => { giving.resolve(); await delivered.promise; await h.start(...args); },
    stop: async (...args) => { if (++calls === 2) { await stopped.promise; } await h.stop(...args); },
  }));
  const first = await rig.add('Prepare Long draft A', 'Long draft A');
  await giving.promise;
  const next = await rig.add('Prepare Draft B', 'Draft B');
  await rig.b.call('cancel', { task: first.id });
  const before = [next.state, calls];
  delivered.resolve();
  await rig.until(() => calls >= 2);
  const during = next.state;
  stopped.resolve();
  expect([before, during]).toEqual([['queued', 1], 'queued']);
  await rig.until(rig.is('Draft B', 'done'));
  expect(rig.w.log.filter(l => l.startsWith('start '))).toHaveLength(2);
  expect(calls).toBe(2);
});

test('Finish file transfer before clearing the desktop', async () => {
  const sent = Promise.withResolvers<void>();
  let sending = false, cleared = 0;
  await make(h => ({
    put: async (...args) => { sending = true; await sent.promise; await h.put(...args); },
    tidy: async (...args) => { cleared++; await h.tidy(...args); },
  }));
  await rig.tell('Prepare for 20 visiting clients using the attachment.', { files: [rig.file('Clients.xlsx')] });
  await rig.until(() => sending);
  const next = await rig.add('Prepare Draft B', 'Draft B');
  await rig.b.call('cancel', { task: rig.task('Remove duplicates')!.id });
  try {
    await new Promise(ok => setTimeout(ok, 80));
    expect([next.state, cleared]).toEqual(['queued', 1]);
  } finally { sent.resolve(); }
  await rig.until(rig.is('Draft B', 'done'));
});

test.each(['failed', 'off'] as const)('Show %s while waiting for the previous task to stop', async state => {
  const back = Promise.withResolvers<void>();
  let called = false;
  await make(() => ({ stop: async () => { called = true; await back.promise; } }));
  rig.w.speed = 0;
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => job()?.state === 'working');
  await rig.b.call('cancel', { task: t.id });
  await rig.until(() => called);
  rig.w.breakMachine(pc().id, state);
  try { await rig.until(() => pc().state === state, 600); }
  finally { back.resolve(); }
});

test('Block takeover while the guest is active or unreachable', async () => {
  let tries = 0;
  await make(h => ({
    stop: async (...args) => { if (++tries <= 2) throw new HandsError('unknown'); await h.stop(...args); },
    now: async a => { if (tries === 1) throw new HandsError('offline'); return h.now(a); },
  }));
  rig.w.speed = 0;
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => job()?.state === 'working');
  await rig.b.call('cancel', { task: t.id });
  await rig.b.call('takeOver', { computer: pc().id });
  expect([pc().control, job().state]).toEqual(['you', 'stopped']);
});

test('Wait for cancellation after a late pause response', async () => {
  const pause = Promise.withResolvers<void>(), stop = Promise.withResolvers<void>();
  let pausing = false;
  await make(h => ({
    pause: async (...args) => { pausing = true; await pause.promise; return h.pause(...args); },
    stop: async (...args) => { await stop.promise; await h.stop(...args); },
  }));
  rig.w.speed = 0;
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => job()?.state === 'working');
  const hold = rig.b.call('takeOver', { computer: pc().id });
  await rig.until(() => pausing);
  await rig.b.call('cancel', { task: t.id });
  pause.resolve();
  try {
    await rig.until(() => job().state === 'paused');
    await new Promise(ok => setTimeout(ok, 30));
    expect(pc().control).toBe('ai');
  } finally { stop.resolve(); await hold; }
  expect([pc().control, job().state]).toEqual(['you', 'stopped']);
});

test.each(['stopped', 'absent'] as const)('Allow takeover after confirming %s despite a lost reply', async how => {
  let calls = 0;
  await make(h => ({
    stop: async (...args) => { calls++; await h.stop(...args); throw new HandsError('offline'); },
    now: async a => how === 'absent' && calls ? null : h.now(a),
  }));
  rig.w.speed = 0;
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => job()?.state === 'working');
  await new Promise(ok => setTimeout(ok, 20));
  await rig.b.call('cancel', { task: t.id });
  await rig.b.call('takeOver', { computer: pc().id });
  expect([pc().control, calls]).toEqual(['you', 1]);
});

test('Ignore stale stop replies after restart', async () => {
  const one = Promise.withResolvers<void>(), two = Promise.withResolvers<void>();
  let count = 0;
  await make(h => ({
    stop: async (...args) => { await h.stop(...args); await (++count === 1 ? one : two).promise; },
  }));
  rig.w.speed = 0;
  const a = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => job()?.state === 'working');
  await new Promise(ok => setTimeout(ok, 30));
  await rig.b.call('cancel', { task: a.id });
  await rig.until(() => count === 1);
  const computer = pc().id;
  await rig.b.call('shutDown', { computer });
  await rig.b.call('start', { computer });
  await rig.until(() => pc().state === 'on');
  const b = await rig.add('Prepare Draft B', 'Draft B');
  await rig.until(() => job()?.state === 'working');
  await new Promise(ok => setTimeout(ok, 30));
  await rig.b.call('cancel', { task: b.id });
  await rig.until(() => count === 2);
  const c = await rig.add('Prepare Draft C', 'Draft C');
  one.resolve();
  await new Promise(ok => setTimeout(ok, 40));
  try { expect(c.state).toBe('queued'); }
  finally { two.resolve(); }
  await rig.until(() => c.state === 'working');
});

test.each([true, false])('Confirm the stop after a note resumes work in %s', async stopped => {
  const release = Promise.withResolvers<void>();
  let pending = false;
  await make(h => ({
    pause: async (...args) => { if (!stopped) throw new HandsError('not-now'); return h.pause(...args); },
    hint: async (agent, id, text) => {
      pending = true;
      await release.promise;
      await h.hint(agent, id, text);
      throw new HandsError('offline');
    },
  }));
  rig.w.speed = 0;
  await rig.add('Draft a note for our contact.', 'Contact question');
  await rig.until(() => job()?.state === 'working');
  await rig.tell('Update Contact question: Use a bold heading');
  await rig.until(() => pending);
  rig.w.speed = 10;
  await rig.until(rig.is('Contact question', 'asking'));
  rig.w.speed = 0;
  release.resolve();
  await rig.until(() => job().state === 'working');
  expect(rig.b.state.headline?.about).toBe(rig.task('Contact question')!.id);
  expect((await rig.b.call('takeOver', { computer: pc().id })).ok).toBe(stopped);
  if (!stopped) {
    expect([pc().control, job().state]).toEqual(['ai', 'working']);
    return;
  }
  expect([pc().control, job().state]).toEqual(['you', 'paused']);
  const t = rig.task('Contact question')!;
  expect([t.state, t.question]).toEqual(['working', null]);
  expect(rig.b.state.headline).toBeNull();
  const doing = t.steps.find((x) => x.state === 'doing')?.text;
  expect([!!doing, t.line]).toEqual([true, doing]);
  await rig.b.call('handBack', { computer: pc().id });
  expect(job().state).toBe('working');
});

test('Stop retrying after shutdown', async () => {
  let calls = 0;
  await make(() => ({ stop: async () => { calls++; throw new HandsError('offline'); } }));
  rig.w.speed = 0;
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => job()?.state === 'working');
  await rig.b.call('cancel', { task: t.id });
  await rig.until(() => calls >= 2);
  await rig.b.call('shutDown', { computer: pc().id });
  const before = calls;
  await new Promise(ok => setTimeout(ok, 130));
  expect(calls).toBe(before);
});

test('Discard questions resolved while the captain was thinking', async () => {
  await make(() => ({}));
  vi.spyOn(Boss.prototype, 'reply').mockImplementationOnce(async () => {
    rig.w.speed = 0;
    job().waiting?.({ text: 'I already sent that detail' });
    await rig.until(() => job().state === 'working');
    return null;
  });
  const task = await rig.add('Draft a note for our contact.', 'Contact question');
  await rig.until(() => job()?.hints.length > 0);
  await new Promise(ok => setTimeout(ok, 80));
  expect([task.state, task.question]).toEqual(['working', null]);
});

test('Restart the computer after a three-minute cancellation timeout', async () => {
  let dead = '';
  await make(h => ({
    stop: async (a, id) => {
      dead ||= a.token;
      if (dead === a.token) return new Promise<void>(() => {});
      await h.stop(a, id);
    },
  }), 200);
  rig.w.speed = 0;
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => job()?.state === 'working');
  const next = await rig.add('Prepare Draft B', 'Draft B');
  const time = Date.now();
  await rig.b.call('cancel', { task: t.id });
  await rig.until(() => rig.w.log.includes('off ' + pc().id), 2000);
  expect(Date.now() - time).toBeGreaterThanOrEqual(900);
  rig.w.speed = 10;
  await rig.until(() => next.state === 'done');
  expect(rig.w.log.filter(l => l.startsWith('boot '))).toHaveLength(2);
});

test.each(['resume', 'hand back', 'add a note'])('Reassess questions raised during stop on %s', async how => {
  await make(() => ({}));
  vi.spyOn(worker, 'deeds').mockReturnValueOnce([{ text: 'Ask', acts: 1, ask: { kind: 'ask', text: 'Who is the contact?' } }]);
  rig.w.speed = 120;
  rig.w.settle = 180;
  const t = await rig.add('Draft a note for our contact.', 'Contact question');
  const computer = pc().id, vm = rig.w.machines.get(computer)!;
  const asks = () => vm.events.filter(e => e.type === 'state' && e.state === 'asking');
  await rig.until(() => vm.events.some(e => e.type === 'action'));
  await rig.b.call(how === 'hand back' ? 'takeOver' : 'pause', { computer });
  expect(job().state).toBe('paused');
  expect(asks()).toHaveLength(0);
  if (how === 'add a note') await rig.more.hands!.hint(vm.agent!, job().order.id, 'The contact is Jordan');
  await rig.b.call(how === 'hand back' ? 'handBack' : 'resume', { computer });
  if (how === 'resume') {
    await rig.until(() => t.state === 'asking');
    expect((await rig.b.call('answer', { task: t.id, text: 'Jordan' })).ok).toBe(true);
  }
  await rig.until(() => job().state === 'done');
  expect(asks()).toHaveLength(how === 'resume' ? 1 : 0);
});

test.each(['files', 'fetch'] as const)('Suspend review reads on takeover during %s', async stage => {
  const back = Promise.withResolvers<void>();
  let waiting = false;
  const during: string[] = [];
  const hold = async () => { waiting = true; await back.promise; };
  await make(h => ({
    files: async a => { const list = await h.files(a); if (stage === 'files') await hold(); return list; },
    fetch: async (...args) => { if (pc().control === 'you') during.push('fetch'); await h.fetch(...args); if (stage === 'fetch') await hold(); },
    read: async (...args) => { if (pc().control === 'you') during.push('read'); return h.read(...args); },
  }));
  const task = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => waiting);
  await rig.b.call('takeOver', { computer: pc().id });
  expect(pc().control).toBe('you');
  back.resolve();
  await new Promise(ok => setTimeout(ok, 80));
  expect(during).toEqual([]);
  await rig.b.call('handBack', { computer: pc().id });
  await rig.until(() => task.state === 'done');
});

test('Log other stop errors and retry until idle', async () => {
  const said = vi.spyOn(console, 'error').mockImplementation(() => {});
  let calls = 0;
  await make(h => ({ stop: async (...args) => { if (++calls < 2) throw new HandsError('unknown', 'Simulated failure'); await h.stop(...args); } }));
  rig.w.speed = 0;
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => job()?.state === 'working');
  await new Promise(ok => setTimeout(ok, 30));
  await rig.b.call('cancel', { task: t.id });
  await rig.until(() => job().state === 'stopped');
  expect(calls).toBe(2);
  expect(said.mock.calls.flat().join(' ')).toContain('stop: ');
});

test.each(['takeOver', 'pause'] as const)('Reject %s before reconnection after restart', async action => {
  const began = Promise.withResolvers<void>();
  await make(h => ({ start: async (...args) => {
    await h.start(...args);
    setImmediate(began.resolve);
  } }));
  rig.w.speed = 0;
  await rig.add('Prepare Long draft A', 'Long draft A');
  await began.promise;
  await rig.crash();
  const read = Promise.withResolvers<void>();
  const { secrets } = fakeParts(rig.w.url);
  rig.more = { secrets: { ...secrets, get: async p => { await read.promise; return secrets.get(p); } } };
  const screen = pc().screen;
  const connected = open();
  const computer = pc().id;
  const reply = await rig.b.call(action, { computer });
  read.resolve();
  expect(pc().screen).toEqual(screen);
  expect([reply, pc().control]).toEqual([{ ok: false, why: 'not-now' }, 'ai']);
  await connected;
  expect((await rig.b.call(action, { computer })).ok).toBe(true);
  expect(job().state).toBe('paused');
});

test('Recheck pause state after an unacknowledged handback and crash', async () => {
  await make(h => ({ resume: async (...args) => { await h.resume(...args); return new Promise(() => {}); } }));
  rig.w.speed = 0;
  await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => job()?.state === 'working');
  const computer = pc().id;
  await rig.b.call('takeOver', { computer });
  void rig.b.call('handBack', { computer });
  await rig.until(() => job().state === 'working');
  await rig.crash();
  rig.more = {};
  await open();
  expect((await rig.b.call('takeOver', { computer })).ok).toBe(true);
  expect([pc().control, job().state]).toEqual(['you', 'paused']);
});

test('Resume after confirming a pause on restart', async () => {
  await make(() => ({}));
  rig.w.speed = 0;
  await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => job()?.state === 'working');
  rig.w.provider = 'offline';
  await rig.b.call('checkAgain', {});
  await rig.until(() => job().state === 'paused');
  await rig.crash();
  rig.w.provider = 'ok';
  const { hands } = fakeParts(rig.w.url);
  let seen = 0;
  rig.more = { pace: 40, hands: { ...hands, now: async a => { seen++; return hands.now(a); } } };
  await open();
  await rig.until(() => job().state === 'working');
  expect(seen).toBe(2);
});

test('Cancel leftover work before takeover or dispatch on restart', async () => {
  await make(() => ({ stop: () => new Promise(() => {}) }));
  rig.w.speed = 0;
  const t = await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => job()?.state === 'working');
  await rig.b.call('cancel', { task: t.id });
  await rig.crash();
  const { hands } = fakeParts(rig.w.url);
  const go = Promise.withResolvers<void>();
  let checks = 0, stops = 0;
  rig.more = { hands: { ...hands,
    now: async a => { if (++checks === 1) throw new HandsError('offline'); return hands.now(a); },
    stop: async (...args) => { stops++; await go.promise; return hands.stop(...args); },
  } };
  await open();
  const computer = pc().id;
  const next = await rig.add('Prepare Draft B', 'Draft B');
  const hold = rig.b.call('takeOver', { computer });
  try {
    await rig.until(() => stops > 0 || pc().control === 'you' || next.state !== 'queued');
    expect([pc().control, job().state, next.state, checks, stops]).toEqual(['ai', 'working', 'queued', 2, 1]);
  } finally { go.resolve(); await hold; }
  expect([pc().control, job().state]).toEqual(['you', 'stopped']);
  expect(checks).toBe(2);
  await rig.b.call('handBack', { computer });
  await rig.until(() => job().order.id !== t.id + '-1');
});

test.each([null, 'done', 'failed', 'stopped'] as const)('Skip extra takeover checks on idle restart with %s', async state => {
  let asks = 0, stops = 0;
  await make(() => ({
    now: async () => { asks++; return state && { job: 'old', state }; },
    stop: async () => { stops++; },
  }));
  const computer = pc().id;
  await rig.b.call('takeOver', { computer });
  await rig.b.call('handBack', { computer });
  expect((await rig.b.call('takeOver', { computer })).ok).toBe(true);
  expect([asks, stops]).toEqual([1, 0]);
});

test.each([true, false])('Resume once when startup overlaps handback in %s', async ok => {
  const start = Promise.withResolvers<void>(), back = Promise.withResolvers<void>();
  let resumes = 0;
  await make(h => ({
    start: async (...args) => { await h.start(...args); await start.promise; },
    resume: async (...args) => {
      const first = ++resumes === 1;
      await back.promise;
      if (first && !ok) throw new HandsError('not-now');
      await h.resume(...args);
    },
  }));
  rig.w.speed = 0;
  await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => job()?.state === 'working');
  const computer = pc().id;
  await rig.b.call('takeOver', { computer });
  await rig.tell('I changed the page numbers', { to: computer });
  const reply = rig.b.call('handBack', { computer });
  await rig.until(() => resumes > 0);
  start.resolve();
  await new Promise(ok => setImmediate(ok));
  back.resolve();
  expect((await reply).ok).toBe(ok);
  expect([pc().control, job().state, resumes]).toEqual(ok ? ['ai', 'working', 1] : ['you', 'paused', 1]);
  if (!ok) await rig.b.call('handBack', { computer });
  expect(rig.w.log.filter(s => s.startsWith('resume ')).join()).toContain('I changed the page numbers');
});

test('Save late notes for the next handback', async () => {
  const back = Promise.withResolvers<void>();
  let resumes = 0;
  await make(h => ({ resume: async (...args) => { resumes++; await back.promise; await h.resume(...args); } }));
  rig.w.speed = 0;
  await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => job()?.state === 'working');
  const computer = pc().id;
  rig.w.provider = 'offline';
  await rig.b.call('checkAgain', {});
  await rig.until(() => job().state === 'paused');
  rig.w.provider = 'ok';
  const restore = rig.b.call('checkAgain', {});
  await rig.until(() => resumes === 1);
  pc().control = 'you';
  await rig.tell('I changed the page numbers', { to: computer });
  const reply = rig.b.call('handBack', { computer });
  await rig.until(() => pc().control === 'ai');
  back.resolve();
  await restore;
  expect((await reply).ok).toBe(true);
  expect(resumes).toBe(1);
  await rig.b.call('pause', { computer });
  await rig.b.call('resume', { computer });
  expect(rig.w.log.filter(s => s.startsWith('resume ')).at(-1)).toContain('I changed the page numbers');
  await rig.b.call('pause', { computer });
  await rig.b.call('resume', { computer });
  expect(resumes).toBe(3);
  expect(rig.w.log.filter(s => s.startsWith('resume ')).at(-1)).not.toContain('I changed the page numbers');
});

test('Skip relay requests until credentials load', async () => {
  rig = await Rig.make();
  rig.w.provider = 'offline';
  const { relay } = fakeParts(rig.w.url);
  expect(await relay.check('openrouter')).toBe('bad');
});

test.each(['paused', 'offline', 'other', 'working'] as const)('Resume the confirmed paused task after a delayed handback in %s', async answer => {
  await make(() => ({}));
  rig.w.speed = 0;
  await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => job()?.state === 'working');
  const computer = pc().id;
  await rig.b.call('takeOver', { computer });
  await rig.tell('I changed the page numbers', { to: computer });
  await rig.crash();
  const { hands } = fakeParts(rig.w.url);
  let checks = 0;
  rig.more = { pace: 100, hands: { ...hands, now: a => {
    if (++checks === 2) {
      if (answer === 'offline') return new Promise(() => {});
      if (answer === 'other') return Promise.resolve({ job: 'Another task', state: 'paused' });
      if (answer === 'working') return Promise.resolve({ job: job().order.id, state: 'working' });
    }
    return hands.now(a);
  } } };
  await open();
  await rig.until(() => checks === 1);
  await new Promise(ok => setTimeout(ok, 650));
  expect([pc().control, job().state]).toEqual(['you', 'paused']);
  expect((await rig.b.call('handBack', { computer })).ok).toBe(true);
  expect([checks, job().state]).toEqual([2, answer === 'paused' ? 'working' : 'paused']);
  await rig.until(() => job().state === 'working');
  expect(rig.w.log.filter(s => s.startsWith('resume ')).at(-1)).toContain('I changed the page numbers');
});

test('Deliver handback notes after reconnection', async () => {
  await make(() => ({}));
  rig.w.speed = 0;
  await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => job()?.state === 'working');
  const computer = pc().id;
  await rig.b.call('takeOver', { computer });
  await rig.tell('I changed the page numbers', { to: computer });
  await rig.crash();
  const go = Promise.withResolvers<void>();
  const { secrets } = fakeParts(rig.w.url);
  rig.more = { pace: 80, secrets: { ...secrets, get: async p => { await go.promise; return secrets.get(p); } } };
  const connected = open();
  const reply = await rig.b.call('handBack', { computer });
  go.resolve();
  await connected;
  expect(reply).toEqual({ ok: true });
  await rig.until(() => job().state === 'working');
  expect(rig.w.log.filter(s => s.startsWith('resume ')).at(-1)).toContain('I changed the page numbers');
});

test('Wait three minutes before restarting an unresponsive computer with unknown work', async () => {
  let old = '';
  await make(h => ({ now: async a => {
    old ||= a.token;
    if (a.token === old) throw new HandsError('offline');
    return h.now(a);
  } }), 300);
  const next = await rig.add('Prepare Draft B', 'Draft B');
  expect(next.state).toBe('queued');
  await rig.until(() => next.state === 'done');
  const events = rig.w.log.filter(l => /^(boot|off|start) /.test(l)).map(l => l.split(' ')[0]);
  expect(events).toEqual(['boot', 'off', 'boot', 'start']);
  expect(rig.b.state.talk.filter(m => m.text === 'Office 1 didn’t respond for three minutes, so I restarted it.')).toHaveLength(1);
});

test('Defer restart until handback after cancellation times out', async () => {
  const stopped = Promise.withResolvers<void>();
  await make(() => ({ stop: () => stopped.promise }), 300);
  rig.w.speed = 0;
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => job()?.state === 'working');
  const computer = pc().id;
  expect(await rig.b.call('takeOver', { computer })).toEqual({ ok: true });
  await rig.b.call('cancel', { task: t.id });
  try {
    await new Promise(ok => setTimeout(ok, 800));
    expect([pc().control, pc().state, rig.w.log.includes('off ' + computer)]).toEqual(['you', 'on', false]);
    await rig.b.call('handBack', { computer });
    await rig.until(() => rig.w.log.includes('off ' + computer) && pc().state === 'on');
  } finally { stopped.resolve(); }
});

test('Discard pending stop replies when the boot token changes', async () => {
  rig = await Rig.make(1);
  await rig.crash();
  const { machines, hands } = fakeParts(rig.w.url);
  const waiting = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>();
  rig.more = { machines, hands: { ...hands, stop: async (...args) => {
    await hands.stop(...args);
    waiting.resolve();
    await reply.promise;
  } } };
  await open();
  rig.w.speed = 0;
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => job()?.state === 'working');
  await rig.b.call('cancel', { task: t.id });
  await waiting.promise;
  try {
    const vm = rig.w.machines.get(pc().id)!;
    vm.agent = { ...vm.agent!, token: 'vm-restarted' };
    machines.onChange(vm);
    expect(await rig.b.call('takeOver', { computer: pc().id })).toEqual({ ok: true });
  } finally { reply.resolve(); }
});

test('Ask the user even if the status check fails', async () => {
  let asking = false;
  await make(h => ({ now: async a => {
    if (asking) throw new HandsError('offline');
    return h.now(a);
  } }));
  vi.spyOn(Boss.prototype, 'reply').mockImplementationOnce(async () => { asking = true; return null; });
  const t = await rig.add('Draft a note for our contact.', 'Contact question');
  await rig.until(() => t.state === 'asking');
  expect(t.question?.text).toBe(job().question?.text);
  expect(t.question?.kind).toBe('ask');
});

test('Wait for handback before restarting an idle computer', async () => {
  rig = await Rig.make(1);
  const computer = pc().id;
  expect(await rig.b.call('takeOver', { computer })).toEqual({ ok: true });
  await rig.crash();
  const { hands } = fakeParts(rig.w.url);
  rig.more = { pace: 300, hands: { ...hands, now: async () => { throw new HandsError('offline'); } } };
  await open();
  await new Promise(ok => setTimeout(ok, 800));
  expect([pc().control, rig.w.log.includes('off ' + computer)]).toEqual(['you', false]);
  await rig.b.call('handBack', { computer });
  await rig.until(() => rig.w.log.includes('off ' + computer) && pc().state === 'on');
});

test('Resume a captain pause after backend restart', async () => {
  rig = await Rig.make(1, { pace: 2000 });
  rig.w.speed = 40;
  const t = await rig.add('Write a short report.', 'Off topic');
  await rig.until(() => t.state === 'asking');
  expect(job().state).toBe('paused');
  rig.w.speed = 0;
  await rig.crash();
  rig.more = { pace: 1 };
  await open();
  expect(await rig.b.call('answer', { task: t.id, text: 'Continue' })).toEqual({ ok: true });
  expect(job().state).toBe('working');
  expect(await rig.b.call('takeOver', { computer: pc().id })).toEqual({ ok: true });
  expect(job().state).toBe('paused');
});

test('Forward offline handback notes on reconnection', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 0;
  const computer = pc().id;
  await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => job()?.state === 'working');
  expect(await rig.b.call('takeOver', { computer })).toEqual({ ok: true });
  await rig.tell('I changed the page numbers', { to: computer });
  await rig.crash();
  rig.w.provider = 'offline';
  const { hands } = fakeParts(rig.w.url);
  const now = vi.fn(hands.now);
  rig.more = { pace: 1, hands: { ...hands, now } };
  await open();
  await rig.b.call('checkAgain', {});
  await rig.until(() => rig.b.state.trouble?.kind === 'offline' && now.mock.calls.length > 0);
  now.mockClear();
  expect(await rig.b.call('handBack', { computer })).toEqual({ ok: true });
  expect(now).not.toHaveBeenCalled();
  expect(job().state).toBe('paused');
  rig.w.provider = 'ok';
  await rig.b.call('checkAgain', {});
  expect(job().state).toBe('working');
  expect(rig.w.log.filter(s => s.startsWith('resume ')).at(-1)).toContain('I changed the page numbers');
});
