import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { HandsError, type Hands } from '../../src/backend/hands/index.ts';
import { modelInfo } from '../../src/backend/models.ts';
import { controlled } from '../../src/backend/boss/states-zh.ts';
import { Ledger } from '../../src/backend/relay/ledger.ts';
import { settle } from '../../src/backend/boss/boss.ts';
import { words } from '../../src/backend/real/words.ts';
import { textIn } from '../../src/text/index.ts';
import { createRelay } from '../../src/backend/relay/relay.ts';
import * as fake from '../fake/model.ts';
import * as worker from '../fake/deeds.ts';
import { Rig } from '../fake/start.ts';

vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(), useSyncExternalStore: (_s: unknown, read: () => unknown) => read() }));
let rig: Rig;
beforeEach(() => {
  vi.stubGlobal('window', { deskmuster: {} });
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  vi.stubGlobal('localStorage', { getItem: () => null });
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllGlobals(); await rig?.end(); });
const rest = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const log = (what: string) => rig.w.log.filter((l) => l.startsWith(what));

async function hands(change: (real: Hands) => Partial<Hands>, count = 1, pace = 20): Promise<void> {
  rig = await Rig.make(count);
  await rig.crash();
  const { hands: real } = fakeParts(rig.w.url);
  rig.more = { hands: { ...real, ...change(real) }, pace };
  rig.open();
  await rig.until(() => rig.b.state.computers.every((c) => c.state === 'on'));
}

async function side(title: string) {
  const { backend, view } = await import('../../src/ui/model.ts');
  const { Side } = await import('../../src/ui/side.tsx');
  rig = await Rig.make(1);
  const t = await rig.add('Prepare ' + title, title);
  await rig.until(rig.is(title, 'asking'));
  backend.set({ state: rig.b.state });
  const show = (at: object) => { view.set({ at: at as never }); return renderToStaticMarkup(createElement(Side)); };
  return { t, closed: show({ kind: 'all' }), open: show({ kind: 'task', id: t.id }), question: t.question! };
}

test('Remove questions and buttons after answering', async () => {
  const { t, closed, open, question } = await side('Send email');
  for (const seen of [closed, open]) for (const x of [question.text, ...question.options]) expect(seen).toContain(x);
  expect(t.steps.find((s) => s.state === 'asking')?.note).toBe(question.text);
  await rig.b.call('answer', { task: t.id, text: 'Allow' });
  expect(t.steps.some((s) => s.state === 'asking' || s.note === question.text)).toBe(false);
});

test('Remove temporary waiting steps after acceptance', async () => {
  const { t, closed, open, question } = await side('Bad totals');
  for (const seen of [closed, open]) for (const x of [question.text, ...question.options]) expect(seen).toContain(x);
  expect(t.steps.at(-1)).toEqual({ text: 'Needs your input', state: 'asking', note: question.text });
  await rig.b.call('answer', { task: t.id, text: 'Accept as is' });
  expect([t.state, t.steps.some((s) => s.text === 'Needs your input')]).toEqual(['done', false]);
});

test('Clear waiting steps on revision', async () => {
  const { t } = await side('Bad totals');
  rig.w.speed = 0;
  await rig.b.call('answer', { task: t.id, text: 'Send it back' });
  expect([t.state, t.steps.some((s) => s.text === 'Needs your input' || s.state === 'asking')]).toEqual(['working', false]);
});

test('Clear temporary steps after answering on restart', async () => {
  const { t, question } = await side('Bad totals');
  await rig.b.close('quit');
  rig.open();
  await rig.until(rig.is(t.title, 'asking'));
  const saved = rig.task(t.title)!;
  expect(saved.steps.at(-1)).toEqual({ text: 'Needs your input', state: 'asking', note: question.text });
  expect(await rig.b.call('answer', { task: t.id, text: 'Accept as is' })).toEqual({ ok: true });
  expect(saved.state).toBe('done');
  expect(saved.steps.some((s) => s.text === 'Needs your input' || s.state === 'asking')).toBe(false);
});

test('Keep takeover notes separate from approval', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Send email', 'Send email');
  await rig.until(rig.is('Send email', 'asking'));
  const pc = rig.b.state.computers[0]!;
  await rig.b.call('takeOver', { computer: pc.id });
  expect(await rig.tell('I changed the title', { to: pc.id, task: t.id })).toEqual({ ok: true });
  expect([pc.control, t.state, log('answer ')]).toEqual(['you', 'asking', []]);
  await rig.b.call('answer', { task: t.id, text: 'Allow' });
  expect(log('answer ')[0]).toContain('"allow":true');
  expect(log('answer ')[0]).toContain('I changed the title');
});

test('Include manual changes in subsequent revision requests', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Bad totals', 'Bad totals');
  await rig.until(rig.is('Bad totals', 'asking'));
  const pc = rig.b.state.computers[0]!;
  await rig.b.call('takeOver', { computer: pc.id });
  await rig.tell('I fixed the title', { task: t.id });
  expect([pc.control, t.state]).toEqual(['you', 'asking']);
  await rig.b.call('handBack', { computer: pc.id });
  await rig.b.call('answer', { task: t.id, text: 'Send it back' });
  await rig.until(() => log('start ').length === 4);
  expect(rig.w.machines.get(pc.id)!.job!.order.text).toContain('I fixed the title');
});

test('Forward initial answer attachments', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Ask me before preparing Notice', 'Notice');
  await rig.until(rig.is('Notice', 'asking'));
  expect(await rig.tell('Use the contact listed in the attachment', { task: t.id, files: [rig.file('Contact.xlsx')] })).toEqual({ ok: true });
  const vm = rig.w.machines.get(rig.b.state.computers[0]!.id)!;
  await rig.until(() => vm.job?.order.id.startsWith(t.id + '-') === true);
  expect(vm.job!.order.files).toContain('Contact.xlsx');
  expect(vm.job!.order.text).toContain('Contact.xlsx');
});

test('Deliver renamed files before sending mid-task answers', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Contact question', 'Contact question');
  await rig.until(rig.is('Contact question', 'asking'));
  rig.w.speed = 0;
  expect(await rig.tell('Use the attachment', { task: t.id, files: [rig.file('Contact question.docx', 'User copy')] })).toEqual({ ok: true });
  const vm = rig.w.machines.get(rig.b.state.computers[0]!.id)!;
  expect(readFileSync(join(vm.keep, 'work', 'Contact question (2).docx'), 'utf8')).toBe('User copy');
  expect(log('answer ')[0]).toContain('Contact question (2).docx');
  expect(existsSync(join(vm.keep, 'work', 'Contact question.docx'))).toBe(false);
});

test('Include acceptance attachments on revision', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Bad totals', 'Bad totals');
  await rig.until(rig.is('Bad totals', 'asking'));
  rig.w.speed = 0;
  await rig.tell('Match the attachment', { task: t.id, files: [rig.file('Example.xlsx')] });
  await rig.until(() => log('start ').length === 4);
  expect(rig.w.machines.get(rig.b.state.computers[0]!.id)!.job!.order.files).toContain('Example.xlsx');
});

test('Keep questions pending after failed uploads', async () => {
  await hands(() => ({ put: () => Promise.reject(new HandsError('unknown')) }));
  const t = await rig.add('Prepare Contact question', 'Contact question');
  await rig.until(rig.is('Contact question', 'asking'));
  expect((await rig.tell('Use the attachment', { task: t.id, files: [rig.file('Contact.xlsx')] })).ok).toBe(false);
  expect([t.state, log('answer ')]).toEqual(['asking', []]);
  expect(rig.b.state.headline?.text).toContain('Contact.xlsx');
});

test('Queue notes during delegated answers and forward on handback', async () => {
  rig = await Rig.make(1);
  rig.w.think = 800;
  await rig.add('Prepare Contact question in Chinese', 'Contact question');
  await rig.until(() => rig.w.asked.some((q) => q.tools[0]?.function.name === 'known'));
  const pc = rig.b.state.computers[0]!;
  await rig.b.call('takeOver', { computer: pc.id });
  await rig.tell('Update Contact question: Use a bold heading');
  await rig.until(() => !rig.b.state.thinking);
  await rest(80);
  expect([pc.control, rig.w.machines.get(pc.id)!.job!.state, log('hint ')]).toEqual(['you', 'asking', []]);
  rig.w.think = 0;
  await rig.b.call('handBack', { computer: pc.id });
  await rig.until(() => log('answer ').length === 1);
  expect(log('answer ')[0]).toContain('Use a bold heading');
});

test('Pause after a late network recovery acknowledgment', async () => {
  const sent = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  await hands((real) => ({ resume: async (...a) => { sent.resolve(); await go.promise; return real.resume(...a); } }));
  rig.w.speed = 0;
  await rig.add('Prepare Long job', 'Long job');
  const pc = rig.b.state.computers[0]!, job = () => rig.w.machines.get(pc.id)?.job;
  await rig.until(() => job()?.state === 'working');
  rig.w.provider = 'offline';
  await rig.b.call('checkAgain', {});
  await rig.until(() => job()?.state === 'paused');
  rig.w.provider = 'ok';
  void rig.b.call('checkAgain', {});
  await sent.promise;
  const hold = rig.b.call('takeOver', { computer: pc.id });
  await rest(50);
  go.resolve();
  expect(await hold).toEqual({ ok: true });
  const { step } = job()!;
  rig.w.speed = 20;
  await rest(120);
  expect([pc.control, job()!.state, job()!.step]).toEqual(['you', 'paused', step]);
});

async function provider(reply: () => Response, pace = 500) {
  rig = await Rig.make();
  await rig.crash();
  const relay = createRelay({ ledger: join(rig.dir, 'ledger'), url: () => rig.w.url, route: modelInfo });
  vi.spyOn(relay, 'probeModel').mockResolvedValue('pixels');
  const raw = fetch, calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url === rig.w.url + '/key') return Response.json({ data: {} });
    if (url === rig.w.url + '/chat/completions') { calls.push(String((JSON.parse(String(init.body)) as { messages: { content: string }[] }).messages[1]?.content).split('User request:\n').at(-1) ?? ''); return reply(); }
    return raw(url, init);
  });
  rig.more = { relay, pace };
  rig.open();
  await rig.key();
  return calls;
}
const settled = () => rig.until(() => !rig.b.state.thinking, 20_000);

test('Report explicit provider rejections without retry', async () => {
  const calls = await provider(() => Response.json({}, { status: 400 }));
  await rig.tell('Prepare Notice');
  await settled();
  expect(calls).toHaveLength(1);
  expect(rig.b.state.headline?.text).toMatch(/model rejected.*400/);
});

test('Explain oversized messages and process subsequent requests', async () => {
  rig = await Rig.make(1, { pace: 500 });
  const raw = fetch, asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/v1/chat/completions')) {
      const now = String((JSON.parse(String(init.body)) as { messages: { content: string }[] }).messages[1]?.content).split('User request:\n').at(-1) ?? '';
      asked.push(now);
      if (now === 'Prepare Notice') return Response.json({ error: { code: 'too_large' } }, { status: 413 });
    }
    return raw(url, init);
  });
  await rig.tell('Prepare Notice');
  await rig.tell('Prepare Invitation');
  await rig.until(() => !!rig.task('Invitation'));
  expect(asked.filter((x) => x === 'Prepare Notice')).toHaveLength(1);
  expect(rig.b.state.talk.some((m) => m.from === 'boss' && m.text.includes('too long'))).toBe(true);
});

test('Report ledger failures without sending or retrying', async () => {
  const calls = await provider(() => Response.json({}));
  const reserve = vi.spyOn(Ledger.prototype, 'reserve').mockImplementation(() => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); });
  await rig.tell('Prepare Notice');
  await settled();
  expect([calls.length, reserve.mock.calls.length]).toEqual([0, 1]);
  expect(rig.b.state.headline?.text).toContain('disk is full');
});

test('Back off for five minutes on persistent server errors and process later work', async () => {
  let bad = true;
  const calls = await provider(() => bad ? Response.json({}, { status: 503 }) : Response.json(fake.answer({ messages: [{ role: 'system', content: '' }, { role: 'user', content: 'Current state:\n{"tasks":[],"attachments":[]}\n\nConversation:\nNone\n\nUser request:\nPrepare Invitation' }], tools: [{ function: { name: 'arrange' } }] })), 100);
  await rig.tell('Prepare Notice');
  await rig.tell('Prepare Invitation');
  await rig.until(() => rig.b.state.talk.some((m) => m.from === 'boss' && m.text.includes('never responded')), 20_000);
  bad = false;
  await rig.until(() => !!rig.task('Invitation'), 20_000);
  const first = calls.filter((x) => x === 'Prepare Notice').length;
  expect(first).toBeGreaterThan(3);
  expect(first).toBeLessThan(40);
}, 45_000);

test.each([{}, { function: null }, { id: 'c', function: { name: 'arrange' } }, null])('Limit malformed tool call corrections to two for %j', async (call) => {
  const calls = await provider(() => Response.json({ choices: [{ message: { tool_calls: [call] } }], usage: { cost: 0.003 } }));
  await rig.tell('Prepare Notice');
  await settled();
  expect(calls).toHaveLength(3);
  expect(rig.b.state.headline?.text).toContain('didn’t quite get');
});

test('Recover from server errors without spurious limit warnings', async () => {
  let n = 0;
  await provider(() => ++n < 8 ? Response.json({}, { status: 502 }) : Response.json({ choices: [{ message: { tool_calls: [{ id: 'c', function: { name: 'arrange', arguments: JSON.stringify({ computers: [], tasks: [], changes: [], power: [], say: 'Done.' }) } }] } }], usage: { cost: 0.001 } }), 200);
  const { boss } = rig.b.state.choices;
  await rig.b.call('setModel', { role: 'boss', model: boss.find((m) => m.name === 'GPT-6.3 Astra')!.id });
  await rig.tell('Hello');
  await settled();
  expect(rig.b.state.headline?.text).toBe('Done.');
}, 25_000);

test('Restart an unresponsive guest before retry after three minutes', async () => {
  let deaf = true;
  await hands((real) => ({ now: (a) => deaf && rig.b.state.computers[0]?.task ? Promise.reject(new HandsError('offline')) : real.now(a), shot: () => Promise.reject(new HandsError('offline')) }), 1, 200);
  const t = await rig.add('Prepare Notice', 'Notice');
  await rig.until(rig.is('Notice', 'asking'), 20_000);
  expect(rig.w.asked.filter((q) => q.tools[0]!.function.name === 'look')).toHaveLength(0);
  expect([log('start '), t.question?.kind]).toEqual([[], 'failed']);
  expect(t.question?.text).toContain('Office 1');
  deaf = false;
  const boots = log('boot ').length, offs = log('off ').length;
  expect(await rig.b.call('retry', { task: t.id })).toEqual({ ok: true });
  await rig.until(rig.is('Notice', 'done'));
  expect([log('off ').length, log('boot ').length]).toEqual([offs + 1, boots + 1]);
}, 45_000);

test('Distinguish temporary and persistent disconnects during work', async () => {
  let deaf = false;
  await hands((real) => ({ now: (a) => deaf ? Promise.reject(new HandsError('offline')) : real.now(a) }), 1, 200);
  rig.w.speed = 0;
  const t = await rig.add('Prepare Long job', 'Long job');
  await rig.until(() => log('start ').length === 1);
  deaf = true; await rest(300); deaf = false; await rest(300);
  expect(t.state).toBe('working');
  deaf = true;
  await rig.until(rig.is('Long job', 'asking'), 5000);
  expect(t.question?.kind).toBe('failed');
});

test('Check memory before restoring computers', async () => {
  rig = await Rig.make(2);
  await rig.b.close('quit');
  Object.assign(rig.w, { total: 40, others: 35 });
  rig.open();
  await rig.until(() => rig.b.state.computers.some((c) => c.state === 'on') && rig.b.state.computers.some((c) => c.state === 'off'));
  await rest(100);
  expect([...rig.w.machines.values()].filter((c) => c.state === 'on')).toHaveLength(1);
  expect(rig.b.state.headline?.text).toMatch(/enough memory.*Office 2/);
});

test('Restore both computers when memory allows', async () => {
  rig = await Rig.make(2);
  await rig.b.close('quit');
  rig.open();
  await rig.until(() => rig.b.state.computers.every((c) => c.state === 'on') && rig.b.state.computers.length === 2);
});

test('Rename duplicate computers automatically', async () => {
  rig = await Rig.make(1);
  const [first] = rig.b.state.computers;
  for (const count of [1, 2]) await rig.b.call('createComputers', { name: first!.name, count, flag: first!.flag, spec: { ...first!.spec, memory: 2 }, image: null });
  expect(rig.b.state.computers.map((c) => c.name)).toEqual(['Office 1', 'Office 2', 'Office 3', 'Office 4']);
});

test('Stop model requests after cancellation', async () => {
  rig = await Rig.make(1);
  const { answer } = fake;
  let calls = 0, gone: Promise<unknown> | undefined;
  vi.spyOn(fake, 'answer').mockImplementation((q) => {
    if (q.tools[0]?.function.name !== 'verdict') return answer(q);
    if (++calls === 1) gone = rig.b.call('cancel', { task: rig.task('Notice')!.id });
    return { choices: [], usage: { cost: 0.001 } };
  });
  await rig.add('Prepare Notice', 'Notice');
  await rig.until(() => gone !== undefined);
  await rest(250);
  expect([rig.b.state.tasks.length, calls]).toEqual([0, 1]);
});

test.each([[0.11, 3], [0.001, 12], [0.06, 5], [0.075, 4]])('Limit failed calls costing %s to %i attempts across rounds', async (cost, limit) => {
  const calls = await provider(() => Response.json({ error: { message: 'failed' }, usage: { cost } }));
  await rig.tell('Prepare Notice');
  await settled();
  expect(calls).toHaveLength(limit);
  expect(rig.b.state.headline?.text).toContain('spending limit');
});

const offline = () => Promise.reject(new HandsError('offline'));
test.each(['disconnect', 'failure'])('Require user confirmation after submission and %s', async why => {
  let deaf = false;
  await hands(real => ({ now: a => deaf ? offline() : real.now(a) }), 2, 300);
  const deeds = worker.deeds;
  if (why === 'failure') vi.spyOn(worker, 'deeds').mockImplementationOnce(order =>
    [...deeds(order).slice(0, 2), { text: 'Save receipt', fails: { why: 'stuck', detail: 'Receipt failed.' } }]);
  rig.w.speed = 70;
  const t = await rig.add('Prepare Parking', 'Parking');
  await rig.until(() => log('submit ').length === 1);
  if (why === 'disconnect') { rig.w.speed = 0; deaf = true; }
  await rig.until(rig.is('Parking', 'asking'));
  const original = fake.answer;
  vi.spyOn(fake, 'answer').mockImplementation(q => {
    if (q.tools[0]?.function.name !== 'arrange') return original(q);
    const changes = [{ do: 'retry', task: t.id, computer: '', text: '' }];
    const args = { computers: [], tasks: [], power: [], changes, say: 'Here’s the current progress.' };
    return { choices: [{ message: { tool_calls: [{ function: { name: 'arrange', arguments: JSON.stringify(args) } }] } }] };
  });
  deaf = false;
  await rig.tell('Give me a progress update');
  await settled();
  rig.w.speed = 25;
  await rest(300);
  expect(log('submit ')).toHaveLength(1);
  expect(rig.b.state.headline?.text).toContain('Open the task to answer');
  expect(t.question?.kind).toBe('again');
  expect(t.question?.text).toContain(why === 'disconnect' ? 'three minutes' : 'Receipt failed');
  expect(t.question?.text).toContain('The AI may already have done this: Parking registration. Trying again could do it twice');
  expect(await rig.b.call('retry', { task: t.id })).toEqual({ ok: true });
  await rig.until(() => log('submit ').length === 2);
  expect(rig.b.state.computers.filter(c => c.task === t.id)).toHaveLength(1);
  await rig.until(rig.is('Parking', 'done'));
  expect(rig.b.state.computers.every(c => !c.task)).toBe(true);
  expect(log('off ')).toHaveLength(why === 'disconnect' ? 1 : 0);
});

test('Restart after cancelling disconnected work', async () => {
  let deaf = true;
  await hands(real => ({ now: a => deaf && rig.b.state.computers[0]?.task ? offline() : real.now(a) }), 1, 1000);
  const t = await rig.add('Prepare Notice', 'Notice');
  await rig.until(rig.is('Notice', 'asking'));
  deaf = false;
  await rig.b.call('cancel', { task: t.id });
  await rig.add('Prepare Invitation', 'Invitation');
  await rig.until(rig.is('Invitation', 'done'));
  expect(log('off ')).toHaveLength(1);
  expect(log('boot ')).toHaveLength(2);
});

test('Block concurrent takeover during disconnected approved actions', async () => {
  let deaf = false;
  await hands(real => ({ now: a => deaf ? offline() : real.now(a), stop: (...args) => deaf ? offline() : real.stop(...args) }), 1, 300);
  const raw = fetch, release = Promise.withResolvers<void>();
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const answer = await raw(url, init);
    if (String(url).endsWith('/v1/models') && answer.ok) { deaf = true; await release.promise; }
    return answer;
  });
  try {
    const t = await rig.add('Prepare Notice', 'Notice');
    await rig.until(rig.is('Notice', 'asking'));
    expect(t.question?.text).toContain('three minutes');
    const pc = rig.b.state.computers[0]!;
    const job = rig.w.machines.get(pc.id)!.job!;
    const before = job.step;
    const { backend, bridge, call, view } = await import('../../src/ui/model.ts');
    backend.set({ state: rig.b.state });
    const old = bridge.call;
    bridge.call = rig.b.call.bind(rig.b);
    try { expect(await call('takeOver', { computer: pc.id })).toBe(false); } finally { bridge.call = old; }
    release.resolve();
    await rig.until(() => job.step > before);
    expect(pc.control).toBe('ai');
    expect(rig.b.state.talk.at(-1)?.text).toMatch(/Office 1.*can’t tell.*take over.*Trying the task again.*canceling it/);
    expect(view.get().fail).toBeNull();
  } finally { release.resolve(); }
});

test('Confirm pause on recovery and defer restart during takeover', async () => {
  let deaf = false;
  await hands(real => ({ now: a => deaf ? offline() : real.now(a) }), 1, 100);
  rig.w.speed = 0;
  const t = await rig.add('Prepare Long job', 'Long job');
  await rig.until(() => log('start ').length === 1);
  deaf = true;
  await rig.until(rig.is('Long job', 'asking'), 15_000);
  deaf = false;
  const pc = rig.b.state.computers[0]!;
  expect(await rig.b.call('takeOver', { computer: pc.id })).toEqual({ ok: true });
  expect(rig.w.machines.get(pc.id)!.job!.state).toBe('stopped');
  await rig.b.call('cancel', { task: t.id });
  expect([pc.control, log('off ')]).toEqual(['you', []]);
}, 25_000);

test('Reserve shutdown of user-controlled computers for the user', async () => {
  rig = await Rig.make(2);
  const [pc, idle] = rig.b.state.computers;
  const computer = pc!.id;
  await rig.b.call('takeOver', { computer });
  let facts = '';
  const power = [pc!, idle!].map(c => ({ computer: c.name, do: 'shut_down' }));
  vi.spyOn(fake, 'answer').mockImplementationOnce(q => {
    facts = String(q.messages[1]?.content);
    const args = { computers: [], tasks: [], changes: [], power, say: 'I shut down the idle computers.' };
    return { choices: [{ message: { tool_calls: [{ function: { name: 'arrange', arguments: JSON.stringify(args) } }] } }] };
  });
  await rig.tell('Shut down the idle computers');
  await settled();
  expect([pc!.control, pc!.state, idle!.state]).toEqual(['you', 'on', 'off']);
  expect(facts).toContain(controlled);
  expect(rig.b.state.headline?.text).toMatch(/You’re using.*Office 1.*left it on/);
  expect(await rig.b.call('shutDown', { computer })).toEqual({ ok: true });
  expect(pc!.state).toBe('off');
});

test.each(['delivered', 'undelivered', 'unreachable'])('Reconcile missing handback replies with %s', async which => {
  let check = false;
  await hands(h => ({
    resume: async (...a) => {
      if (which !== 'undelivered') await h.resume(...a);
      check = true;
      throw new HandsError('offline');
    },
    now: a => check && which === 'unreachable' ? new Promise(() => {}) : h.now(a),
  }));
  rig.w.speed = 0;
  const t = await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => log('start ').length > 0);
  const pc = rig.b.state.computers[0]!, computer = pc.id;
  const job = rig.w.machines.get(computer)!.job!;
  await rig.b.call('takeOver', { computer });
  const reply = await rig.b.call('handBack', { computer });
  if (which === 'unreachable') {
    expect([pc.control, t.question?.kind]).toEqual(['ai', 'failed']);
    expect(t.question?.text).toMatch(/hasn’t responded.*restarts/);
    await rig.b.call('cancel', { task: t.id });
    await rig.until(() => log('off ').length === 1);
  } else if (which === 'undelivered') {
    expect([reply.ok, pc.control, job.state]).toEqual([false, 'you', 'paused']);
  } else {
    expect([reply.ok, pc.control, job.state]).toEqual([true, 'ai', 'working']);
    expect(await rig.b.call('takeOver', { computer })).toEqual({ ok: true });
    expect([pc.control, job.state]).toEqual(['you', 'paused']);
  }
});

test.each(['delivered', 'undelivered', 'unreachable'])('Reconcile missing approval replies during takeover with %s', async which => {
  let check = false;
  await hands(h => ({
    answer: async (...a) => {
      if (which !== 'undelivered') await h.answer(...a);
      check = true;
      throw new HandsError('offline');
    },
    now: a => check && which === 'unreachable' ? offline() : h.now(a),
  }));
  const t = await rig.add('Prepare Send email', 'Send email');
  await rig.until(rig.is('Send email', 'asking'));
  const pc = rig.b.state.computers[0]!;
  await rig.b.call('takeOver', { computer: pc.id });
  rig.w.speed = 0;
  const reply = await rig.b.call('answer', { task: t.id, text: 'Allow' });
  if (which === 'unreachable') {
    expect([pc.control, t.question?.kind]).toEqual(['ai', 'again']);
    expect(t.question?.text).toMatch(/hasn’t responded.*The AI may already have done this: /);
  } else if (which === 'undelivered') {
    expect([reply.ok, pc.control, t.question?.kind]).toEqual([false, 'you', 'ask']);
  } else {
    expect([reply.ok, pc.control, t.state]).toEqual([true, 'ai', 'working']);
    expect(log('answer ')).toHaveLength(1);
  }
});

test('Exclude unbilled rate limits and retry', async () => {
  let n = 0;
  await provider(() => ++n <= 14 ? Response.json({}, { status: 429 })
    : Response.json({ choices: [{ message: { tool_calls: [{ id: 'c', function: { name: 'arrange', arguments: JSON.stringify({ computers: [], tasks: [], changes: [], power: [], say: 'Done.' }) } }] } }], usage: { cost: 0 } }), 200);
  await rig.tell('Hello');
  await settled();
  expect([n, rig.b.state.headline?.text]).toEqual([15, 'Done.']);
}, 25_000);

test('Count free calls at zero cost', async () => {
  let n = 0;
  await provider(() => ++n % 2 ? Response.json({ choices: [{ message: {} }], usage: { cost: 0 } }) : Response.json({}, { status: 503 }), 1000);
  await rig.tell('Hello');
  await settled();
  expect(n).toBeLessThan(40);
  expect(rig.b.state.headline?.text).toMatch(/spending limit|didn’t quite get/);
}, 25_000);

test.each(['handback', 'answer'])('Keep notes on the current task after disconnect during %s', async (how) => {
  let dead = false, first = true;
  const cut = () => { first = false; dead = true; return offline(); };
  await hands(h => ({ resume: (...a) => first ? cut() : h.resume(...a), answer: (...a) => first ? cut() : h.answer(...a), now: a => dead ? offline() : h.now(a) }), 1, 200);
  const name = how === 'handback' ? 'Long draft A' : 'Send email';
  if (how === 'handback') rig.w.speed = 0;
  const t = await rig.add('Prepare ' + name, name);
  await rig.until(how === 'handback' ? () => log('start ').length > 0 : rig.is(name, 'asking'));
  const pc = rig.b.state.computers[0]!, computer = pc.id;
  await rig.b.call('takeOver', { computer });
  await rig.tell('I edited the third row', { to: computer, task: t.id });
  await (how === 'handback' ? rig.b.call('handBack', { computer }) : rig.b.call('answer', { task: t.id, text: 'Allow' }));
  expect(t.question?.text).toContain('hasn’t responded');
  dead = false;
  rig.w.speed = 0;
  await rig.b.call('retry', { task: t.id });
  await rig.until(() => log('start ').length === 2);
  expect(JSON.stringify(rig.w.machines.get(computer)!.job!.order)).toContain('I edited the third row');
  await rig.b.call('cancel', { task: t.id });
  await rig.add('Prepare Long job', 'Long job');
  await rig.until(() => log('start ').length === 3);
  await rig.b.call('takeOver', { computer });
  await rig.b.call('handBack', { computer });
  expect(log('resume ').join()).not.toContain('third row');
});

test.each([[7, 'you'], [8, 'ai']])('Resolve ownership after %i failed handback checks as %s', async (misses, control) => {
  let n = -1;
  await hands(h => ({ resume: () => { n = 0; return offline(); }, now: a => n >= 0 && n++ < misses ? offline() : h.now(a) }), 1, 200);
  rig.w.speed = 0;
  const t = await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => log('start ').length > 0);
  const pc = rig.b.state.computers[0]!, computer = pc.id;
  await rig.b.call('takeOver', { computer });
  expect((await rig.b.call('handBack', { computer })).ok).toBe(false);
  expect([pc.control, t.state]).toEqual([control, control === 'you' ? 'working' : 'asking']);
});

test('Explain English retry delays and omit review claims after acceptance', () => {
  const w = words('en'), to = { computer: 'Office 2', state: 'off', behind: null, held: false } as const;
  expect(w.assigned('A', to)).toBe('“A” is assigned to Office 2 and will start once it’s on.');
  expect(w.assigned('B', to, 'A')).toBe('“B” is assigned to Office 2 and will start once “A” is done.');
  expect(w.assigned('A', { ...to, state: 'failed' })).toContain('Select Try again on its screen first.');
  expect(w.assigned('A', { ...to, state: 'on' }, null, true)).toContain('once tasks resume.');
  expect(w.acceptedShort(true)).toBe('You accepted this without a check');
  expect(w.allDone(3, [], ['A'])).toBe('All 3 tasks are done. You accepted “A” yourself. I checked the rest.');
  expect(w.moved('Office 2', null)).toBe('Office 2 ran into a problem.');
  expect(w.limitLost(null)).toContain('DeskMuster has restarted');
  expect(w.limitLost('Office 2')).toContain('Office 2 has had a problem');
});

test('Suggest feasible memory actions and separate prior submissions in English', () => {
  const en = textIn('en');
  for (const key of ['no-memory-alone', 'no-memory-new-alone'] as const) expect(en.fail[key]).not.toMatch(/shut down/i);
  for (const key of ['no-memory', 'no-memory-new'] as const) expect(en.fail[key]).toMatch(/shut down/i);
  expect(en.fail['no-measure']).toContain('Couldn’t check');
  expect(words('en').noMeasureAgain(['Office 1', 'Office 2'])).toContain('Office 1 and Office 2');
  expect(en.quit.keep(false, false)).toBe('Your tasks, finished results and files on your computers will be kept.');
  expect(en.quit.keep(false, true)).toContain('you’ll be asked');
  expect(en.quit.keep(true, false)).toContain('Your other tasks');
});

test('Join English lists and preserve links in approval messages', () => {
  const en = textIn('en');
  expect([en.list(['A']), en.list(['A', 'B']), en.list(['A', 'B', 'C'])]).toEqual(['A', 'A and B', 'A, B and C']);
  const checked = settle(['cost', 'date', 'room'], {
    working: '', checks: [{ n: 1, is: 'right', rule: 'cost', found: '$200' }],
    result: 'pass', wrong: '', say: '', options: [], summary: '', unsure: 'time.',
  }, 'en');
  expect(checked.unsure).toBe('time, “date” and “room”');
  expect(words('en').submitted('Allow the AI to click “Pay” on https://a/b?id=3? This may charge your card.')).toContain('click “Pay” on https://a/b?id=3. Trying again');
});

test('Use singular and plural wording for task updates', () => {
  const w = words('en');
  expect(w.askYou(['A'])).toBe('“A” still needs your input, though. Open the task to answer.');
  expect(w.askYou(['A', 'B'], false)).toBe('“A” and “B” still need your input. Open each task to answer.');
  expect(w.alreadyDone(['A', 'B'])).toContain('are already done, though, so I left them as is.');
  expect(w.leftDone(['A'], false)).toBe('“A” is already done, so I left it as is.');
  expect(w.closedToo('Office 2')).toBe('I shut down Office 2 as you asked.');
  expect(w.openedToo('Office 1')).toBe('I started Office 1 as you asked.');
});
