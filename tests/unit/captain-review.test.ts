import { afterEach, expect, test, vi } from 'vitest';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { Boss } from '../../src/backend/boss/boss.ts';
import { FakeRelay } from '../../src/backend/fake/relay.ts';
import { Rig } from '../fake/start.ts';
import * as fake from '../fake/model.ts';
import * as worker from '../fake/deeds.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); });

test('Prevent work from resuming under user control after drift', async () => {
  rig = await Rig.make(1, { pace: 2000 });
  rig.w.speed = 40;
  const task = await rig.add('Prepare Off topic', 'Off topic');
  await rig.until(rig.is('Off topic', 'asking'));
  const pc = rig.b.state.computers[0]!;
  const job = rig.w.machines.get(pc.id)!.job!;
  expect(job.state).toBe('paused');
  expect(await rig.b.call('takeOver', { computer: pc.id })).toEqual({ ok: true });
  expect(pc.control).toBe('you');
  const before = job.step;
  expect(await rig.b.call('answer', { task: task.id, text: 'Continue' })).toEqual({ ok: true });
  await new Promise((ok) => setTimeout(ok, 300));
  expect({ control: pc.control, state: job.state, advanced: job.step > before, question: task.question }).toEqual({ control: 'you', state: 'paused', advanced: false, question: null });
  await rig.b.call('handBack', { computer: pc.id });
  await rig.until(() => job.step > before);
  expect(rig.w.log.some((x) => x.startsWith('resume ') && x.includes('true'))).toBe(true);
});

test('Avoid empty results after three missing deliveries', async () => {
  vi.spyOn(worker, 'deeds').mockReturnValue([{ text: 'Finished without saving a file' }]);
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(rig.is('Draft A', 'asking'));
  expect(t.question?.text).toContain('“Draft A.docx” is missing');
  expect(t.question?.options).toEqual(['Send it back', 'Cancel task']);
  await rig.b.call('answer', { task: t.id, text: 'Accept as is' });
  expect([t.state, rig.b.state.headline?.text]).toEqual(['asking', expect.stringContaining('hasn’t produced any files yet')]);
});

test('Reject out-of-range review indexes', async () => {
  const answer = fake.answer;
  vi.spyOn(fake, 'answer').mockImplementation(q => {
    const result = answer(q) as { choices: { message: { tool_calls: { function: { name: string; arguments: string } }[] } }[] };
    const f = result.choices[0]!.message.tool_calls[0]!.function;
    if (f.name === 'verdict') {
      f.arguments = JSON.stringify({ ...JSON.parse(f.arguments), checks: [{ n: 99, rule: 'Signed', found: 'Yes', is: 'right' }] });
    }
    return result;
  });
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Draft B', 'Draft B');
  await rig.until(() => t.state === 'done' || t.state === 'asking');
  expect(t.rules).toEqual(['Complete the request']);
  expect(t.state === 'done' && !t.result?.unsure).toBe(false);
});

test('Require initial confirmation even after repeated omissions', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 0;
  await rig.tell('Prepare Notice, ask me first');
  await rig.until(() => rig.w.log.some(x => x.startsWith('start ')) || rig.b.state.tasks.some(t => t.state === 'asking'));
  expect(rig.w.asked.filter(q => q.tools[0]?.function.name === 'arrange').length).toBeGreaterThan(1);
  expect(rig.b.state.tasks.map(t => t.state)).not.toContain('working');
});

test('Suspend model inspections during takeover', async () => {
  rig = await Rig.make(1, { pace: 2000 });
  rig.w.speed = 40;
  rig.w.think = 400;
  await rig.add('Prepare Contact question in Chinese', 'Contact question');
  await rig.until(() => rig.w.asked.some(q => !['arrange', 'verdict', 'look'].includes(q.tools[0]!.function.name)));
  const pc = rig.b.state.computers[0]!;
  expect(await rig.b.call('takeOver', { computer: pc.id })).toEqual({ ok: true });
  const seen = () => rig.w.asked.filter(q => q.tools[0]?.function.name === 'look').length;
  const before = seen();
  await new Promise(ok => setTimeout(ok, 600));
  expect(pc.control).toBe('you');
  expect(rig.w.machines.get(pc.id)!.job!.state).toBe('asking');
  expect(seen() - before).toBeLessThanOrEqual(1);
});

test('Honor takeover immediately after resume', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 0;
  await rig.add('Prepare Long job', 'Long job');
  const pc = rig.b.state.computers[0]!, computer = pc.id;
  await rig.until(() => rig.w.machines.get(computer)?.job?.state === 'working');
  expect(await rig.b.call('pause', { computer })).toEqual({ ok: true });
  const resume = rig.b.call('resume', { computer });
  const hold = rig.b.call('takeOver', { computer });
  await Promise.all([resume, hold]);
  const job = rig.w.machines.get(computer)!.job!;
  rig.w.speed = 25;
  await new Promise(ok => setTimeout(ok, 120));
  expect([pc.control, job.state, job.step > 0]).not.toEqual(['you', 'working', true]);
});

test('Wait for cancellation to settle before takeover', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 0;
  await rig.crash();
  const { hands } = fakeParts(rig.w.url);
  const stopping = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  rig.more = { hands: { ...hands, stop: async (...args) => {
    stopping.resolve();
    await finish.promise;
    await hands.stop(...args);
  } } };
  rig.open();
  const first = await rig.add('Prepare Long draft A', 'Long draft A');
  const pc = rig.b.state.computers[0]!;
  await rig.until(() => rig.w.machines.get(pc.id)?.job?.state === 'working' && !!rig.task('Long draft A')?.steps.some(s => s.text === 'Paragraph 1'));
  await rig.b.call('cancel', { task: first.id });
  await stopping.promise;
  const hold = rig.b.call('takeOver', { computer: pc.id });
  await new Promise(ok => setTimeout(ok, 80));
  const was = [pc.control, rig.w.machines.get(pc.id)!.job!.state];
  finish.resolve();
  await hold;
  await rig.until(() => rig.w.log.some(l => l.startsWith('stop ')));
  expect(was).not.toEqual(['you', 'working']);
});

test('Ignore takeover replies for previous tasks', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 0;
  await rig.crash();
  const { hands } = fakeParts(rig.w.url);
  const started = Promise.withResolvers<void>(), unblock = Promise.withResolvers<void>();
  rig.more = { hands: { ...hands, pause: async (...args) => {
    started.resolve();
    await unblock.promise;
    return hands.pause(...args);
  } } };
  rig.open();
  const first = await rig.add('Prepare Long draft A', 'Long draft A');
  const pc = rig.b.state.computers[0]!;
  await rig.until(() => rig.w.machines.get(pc.id)?.job?.state === 'working');
  await rig.add('Prepare Long draft B', 'Long draft B');
  const hold = rig.b.call('takeOver', { computer: pc.id });
  await started.promise;
  await rig.b.call('cancel', { task: first.id });
  await new Promise(ok => setTimeout(ok, 200));
  expect(rig.w.log.filter(x => x.startsWith('start ')).length).toBe(1);
  unblock.resolve();
  await hold;
  const job = rig.w.machines.get(pc.id)!.job!;
  rig.w.speed = 25;
  await new Promise(ok => setTimeout(ok, 120));
  expect([pc.control, job.state, job.step > 0]).not.toEqual(['you', 'working', true]);
  await rig.b.call('handBack', { computer: pc.id });
  await rig.until(() => rig.w.log.filter(x => x.startsWith('start ')).length === 2);
});

test('Keep unverified results unchecked after acceptance', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Bad totals', 'Bad totals');
  await rig.until(() => t.state === 'asking');
  expect(t.question?.options).toEqual(['Accept as is', 'Send it back', 'Cancel task']);
  await rig.b.call('answer', { task: t.id, text: 'Accept as is' });
  expect(rig.b.state.headline?.text).toBe('I’ve accepted “Bad totals” as you asked. It didn’t pass my check, so please take a look yourself.');
  expect([t.state, t.files.length, t.result?.unsure?.rules]).toEqual(['done', 1, t.rules.map((_, i) => i)]);
});

test('Allow partial acceptance of delivered files', async () => {
  vi.spyOn(worker, 'deeds').mockReturnValue([{ text: 'Save only one copy', makes: () => ({ 'Draft A.docx': 'Alpha' }) }]);
  rig = await Rig.make(1);
  const { answer } = fake;
  vi.spyOn(fake, 'answer').mockImplementation((q) => {
    const result = answer(q) as { choices: { message: { tool_calls: { function: { name: string; arguments: string } }[] } }[] };
    const f = result.choices[0]!.message.tool_calls[0]!.function;
    if (f.name === 'arrange') { const a = JSON.parse(f.arguments); a.tasks[0].makes.push('Attachment.docx'); f.arguments = JSON.stringify(a); }
    return result;
  });
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => t.state === 'asking');
  expect([t.question?.text.includes('“Attachment.docx” is missing'), t.question?.options[0]]).toEqual([true, 'Accept as is']);
  await rig.b.call('answer', { task: t.id, text: 'Accept as is' });
  expect([t.state, t.files.map((f) => f.name)]).toEqual(['done', ['Draft A.docx']]);
});

test.each(['output', 'source'])('Wait for handback before reviewing %s', async which => {
  const read = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  const review = vi.spyOn(Boss.prototype, 'review');
  rig = await Rig.make(1);
  await rig.crash();
  const { hands } = fakeParts(rig.w.url);
  rig.more = { hands: { ...hands, read: async (...args) => {
    const result = await hands.read(...args);
    if (args[1] === 'Draft A.docx' && (which === 'output' || review.mock.calls.length === 1)) {
      read.resolve();
      await go.promise;
    }
    return result;
  } } };
  rig.open();
  const t = which === 'output' ? await rig.add('Prepare Draft A', 'Draft A') : await rig.add('First prepare Draft A, then prepare Draft B', 'Draft B');
  await read.promise;
  review.mockClear();
  const computer = t.computer!;
  expect(await rig.b.call('takeOver', { computer })).toEqual({ ok: true });
  go.resolve();
  await new Promise(ok => setImmediate(ok));
  expect(review).not.toHaveBeenCalled();
  await rig.b.call('handBack', { computer });
  await rig.until(() => t.state === 'done');
  expect(review).toHaveBeenCalledTimes(1);
});

test('Include handback notes in pending revisions', async () => {
  const ready = Promise.withResolvers<void>(), go = Promise.withResolvers<void>();
  const review = Boss.prototype.review;
  vi.spyOn(Boss.prototype, 'review').mockImplementationOnce(async function (this: Boss, q) {
    const verdict = await review.call(this, q);
    ready.resolve();
    await go.promise;
    return verdict;
  });
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Bad totals', 'Bad totals');
  await ready.promise;
  const computer = t.computer!, starts = () => rig.w.log.filter(x => x.startsWith('start '));
  expect(await rig.b.call('takeOver', { computer })).toEqual({ ok: true });
  await rig.tell('I changed the page numbers', { to: computer });
  go.resolve();
  await new Promise((ok) => setTimeout(ok, 150));
  expect(t.steps.some(s => s.state === 'sent-back')).toBe(false);
  expect([starts().length, rig.b.state.computers[0]!.control]).toEqual([1, 'you']);
  await rig.b.call('handBack', { computer });
  await rig.until(() => starts().length >= 2);
  const text = rig.w.machines.get(computer)!.job!.order.text;
  expect(text).toContain('The user just took over');
  expect(text).toContain('I changed the page numbers');
});

test('Preserve pending acceptance across quit', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Bad totals', 'Bad totals');
  await rig.until(rig.is('Bad totals', 'asking'));
  expect(t.question?.options).toContain('Accept as is');
  const starts = () => rig.w.log.filter(l => l.startsWith('start ' + t.id + '-')).length;
  expect(starts()).toBe(3);
  await rig.b.close('quit');
  rig.open();
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  await new Promise(ok => setTimeout(ok, 700));
  expect(starts()).toBe(3);
  const back = rig.task('Bad totals')!;
  expect([back.state, back.question?.options]).toEqual(['asking', ['Accept as is', 'Send it back', 'Cancel task']]);
  await rig.b.call('answer', { task: t.id, text: 'Accept as is' });
  expect([back.state, back.files.length]).toEqual(['done', 1]);
});

test('Include prior review failures on explicit retry', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Bad totals', 'Bad totals');
  await rig.until(rig.is('Bad totals', 'asking'));
  await rig.b.close('quit');
  rig.open();
  await rig.until(() => rig.b.state.computers[0]?.state === 'on' && !rig.b.state.computers[0].task);
  expect(await rig.b.call('answer', { task: t.id, text: 'Send it back' })).toEqual({ ok: true });
  await rig.until(() => rig.w.log.some(l => l.startsWith('start ' + t.id + '-4')));
  expect([...rig.w.machines.values()][0]!.job!.order.text).toContain('Previous submission failed review');
});

test('Prevent status queries from extending budgets during takeover', async () => {
  rig = await Rig.make(1);
  await rig.crash();
  const relay = new FakeRelay(rig.w.url);
  const issue = vi.spyOn(relay, 'issue');
  rig.more = { relay };
  rig.open();
  const t = await rig.add('Prepare Endless', 'Endless');
  await rig.until(rig.is('Endless', 'asking'));
  expect(t.question?.kind).toBe('limit');
  relay.spend(t.id, { calls: 150, usd: 1, unpriced: 0, over: 'calls' });
  const pc = rig.b.state.computers[0]!;
  expect(await rig.b.call('takeOver', { computer: pc.id })).toEqual({ ok: true });
  const respond = fake.answer;
  vi.spyOn(fake, 'answer').mockImplementation(q => {
    if (q.tools[0]?.function.name !== 'arrange') return respond(q);
    const changes = [{ do: 'retry', task: t.id, computer: '', text: '' }];
    const args = { computers: [], tasks: [], power: [], changes, say: 'Here’s the current progress.' };
    return { choices: [{ message: { tool_calls: [{ function: { name: 'arrange', arguments: JSON.stringify(args) } }] } }] };
  });
  rig.w.speed = 0;
  await rig.tell('Give me a progress update');
  await rig.until(() => !rig.b.state.thinking || t.state === 'working');
  await new Promise(ok => setTimeout(ok, 100));
  const limits = issue.mock.calls.map(([g]) => g).filter(g => g.holder === t.id).map(g => [g.calls, g.usd]);
  expect([pc.control, limits, rig.w.log.filter(l => l.startsWith('start ')).length]).toEqual(['you', [[150, 1]], 1]);
  expect(rig.b.state.headline?.text).toBe('Here’s the current progress. “Endless” still needs your input, though. Open the task to answer.');
  expect(await rig.b.call('retry', { task: t.id })).toEqual({ ok: true });
  await new Promise(ok => setTimeout(ok, 150));
  expect([pc.control, rig.w.log.filter(l => l.startsWith('start ')).length]).toEqual(['you', 1]);
  await rig.b.call('handBack', { computer: pc.id });
  await rig.until(() => rig.w.log.filter(l => l.startsWith('start ')).length === 2);
});

test('Exclude captain summaries as delegated answer sources', async () => {
  const answer = fake.answer;
  vi.spyOn(fake, 'answer').mockImplementation(q => {
    if (q.tools[0]?.function.name !== 'arrange') return answer(q);
    const result = answer(q) as { choices: { message: { tool_calls: { function: { arguments: string } }[] } }[] };
    const f = result.choices[0]!.message.tool_calls[0]!.function;
    const args = JSON.parse(f.arguments);
    args.tasks[0].brief = 'Write in Chinese';
    f.arguments = JSON.stringify(args);
    return result;
  });
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Contact question', 'Contact question');
  await rig.until(() => t.state === 'asking' || t.state === 'done');
  expect(rig.b.state.talk.filter(m => m.from === 'user').map(m => m.text)).toEqual(['Prepare Contact question']);
  expect(rig.w.log.some(l => l.startsWith('answer ') && l.includes('Write in Chinese'))).toBe(false);
});
