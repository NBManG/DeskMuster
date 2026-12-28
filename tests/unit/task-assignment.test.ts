import { afterEach, expect, test } from 'vitest';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { await rig?.end(); });
const starts = (id: string) => rig.w.log.filter((l) => l.startsWith(`start ${id}-`)).length;

test('Pin, prioritize and cancel tasks', async () => {
  rig = await Rig.make(2);
  const [one, two] = rig.b.state.computers;
  rig.w.speed = 0;
  for (const x of ['Long draft A', 'Long draft B', 'Draft C', 'Draft D']) await rig.add(`Prepare ${x}`, x);
  await rig.until(() => rig.w.log.filter((l) => l.startsWith('start')).length === 2);
  expect(rig.task('Draft C')?.state).toBe('queued');
  await rig.b.call('promote', { task: rig.task('Draft D')?.id ?? '' });
  expect(rig.b.state.tasks[0]?.title).toBe('Draft D');
  await rig.b.call('assign', { task: rig.task('Draft C')?.id ?? '', computer: two?.id ?? null });
  await rig.b.call('cancel', { task: rig.task('Long draft A')?.id ?? '' });
  await rig.until(rig.is('Draft D', 'working'));
  expect(rig.task('Draft D')?.computer).toBe(one?.id);
  expect(rig.task('Long draft A')).toBeUndefined();
  rig.w.speed = 10;
  await rig.until(() => rig.b.state.tasks.every((t) => t.state === 'done'));
  expect(rig.w.log.find((l) => l.startsWith(`start ${rig.task('Draft C')?.id}-`))).toContain(two?.id);
});

test('Ask about missing inputs after cancellation', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 0;
  await rig.tell('First prepare Long draft, then prepare Sort files');
  await rig.until(rig.is('Long draft', 'working'));
  expect(rig.task('Sort files')?.waitsFor?.name).toBe('Long draft');
  await rig.b.call('cancel', { task: rig.task('Long draft')?.id ?? '' });
  await rig.until(rig.is('Sort files', 'asking'));
  rig.w.speed = 10;
  await rig.b.call('answer', { task: rig.task('Sort files')?.id ?? '', text: 'Do it anyway' });
  await rig.until(rig.is('Sort files', 'done'));
});

test('Include the initial answer before assigning work', async () => {
  rig = await Rig.make(2);
  await rig.tell('Ask me before preparing Notice');
  await rig.until(rig.is('No question', 'done'));
  const t = rig.task('Notice'), id = t?.id ?? '';
  expect(t).toMatchObject({ state: 'asking', computer: null, question: { kind: 'ask', text: 'Who should I list as the contact?' } });
  expect(starts(id)).toBe(0);
  expect(rig.b.state.talk.filter((m) => m.asks === id)).toHaveLength(1);
  expect(rig.b.state.talk.findIndex((m) => m.text === 'Two tasks. I have a question about one of them.')).toBeLessThan(rig.b.state.talk.findIndex((m) => m.asks === id));
  await rig.crash();
  rig.open();
  await rig.until(() => rig.b.state.computers.every((c) => c.state === 'on'));
  expect(rig.task('Notice')?.state).toBe('asking');
  expect(await rig.b.call('answer', { task: id, text: 'Use Jordan Lee' })).toEqual({ ok: true });
  await rig.until(rig.is('Notice', 'done'));
  expect(starts(id)).toBe(1);
  expect([...rig.w.machines.values()].flatMap((m) => m.job ? [m.job.order.text] : []).join('\n')).toContain('Who should I list as the contact? User answered: Use Jordan Lee');
});

test('Dispatch once after a chat answer', async () => {
  rig = await Rig.make(1);
  await rig.tell('Ask me before preparing Notice');
  await rig.until(rig.is('Notice', 'asking'));
  await rig.tell('Update Notice: Use Jordan Lee');
  await rig.until(rig.is('Notice', 'done'));
  expect(starts(rig.task('Notice')?.id ?? '')).toBe(1);
});

test('Resolve both prerequisites and cancellation questions', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 0;
  await rig.tell('First prepare Long draft, then ask before preparing Sort files');
  await rig.until(rig.is('Sort files', 'asking'));
  const id = rig.task('Sort files')?.id ?? '';
  await rig.b.call('cancel', { task: rig.task('Long draft')?.id ?? '' });
  expect(rig.task('Sort files')?.question?.text).toContain('Long draft.docx');
  await rig.b.call('answer', { task: id, text: 'Do it anyway' });
  expect(rig.task('Sort files')).toMatchObject({ state: 'asking', question: { text: 'Who should I list as the contact?' } });
  rig.w.speed = 10;
  await rig.b.call('answer', { task: id, text: 'Use Jordan Lee' });
  await rig.until(rig.is('Sort files', 'done'));
  expect(starts(id)).toBe(1);
});

test('Enforce memory and sixteen-computer limits', async () => {
  rig = await Rig.make(1);
  const make = (count: number, memory: number) => rig.b.call('createComputers', { name: 'Large', flag: 'moss', count, spec: { cores: 2, memory, disk: 40, apps: [] }, image: null });
  expect(await make(2, 10)).toEqual({ ok: false, why: 'no-memory' });
  expect(await make(16, 2)).toEqual({ ok: false, why: 'too-many' });
  expect(await make(1, 16)).toEqual({ ok: true });
  expect(await make(1, 8)).toEqual({ ok: false, why: 'no-memory' });
});

test('Restart on another computer after failure', async () => {
  rig = await Rig.make(2);
  rig.w.speed = 0;
  const t = await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => starts(t.id) === 1);
  const first = rig.task('Long draft A')?.computer;
  rig.w.breakMachine(first ?? '', 'failed');
  await rig.until(() => starts(t.id) === 2);
  expect(rig.task('Long draft A')?.computer).not.toBe(first);
  expect(rig.task('Long draft A')?.redo).toBe('moved');
  expect(rig.b.state.computers.find((c) => c.id === first)?.state).toBe('failed');
  rig.w.speed = 10;
  await rig.until(rig.is('Long draft A', 'done'));
});

test('Report unexpected idle shutdowns only', async () => {
  rig = await Rig.make(2);
  const [one, two] = rig.b.state.computers;
  await rig.b.call('shutDown', { computer: two?.id ?? '' });
  await rig.until(() => two?.state === 'off');
  expect(rig.b.state.talk).toEqual([]);
  rig.w.breakMachine(one?.id ?? '', 'failed');
  await rig.until(() => one?.state === 'failed');
  expect(rig.b.state.headline?.text).toBe('Office 1 shut down unexpectedly. To keep using it, go to All computers and select Try again.');
});

test('Allow startup during shutdown cleanup', async () => {
  rig = await Rig.make(1);
  const c = rig.b.state.computers[0], id = c?.id ?? '';
  expect(await rig.b.call('shutDown', { computer: id })).toEqual({ ok: true });
  expect(c?.state).toBe('off');
  expect(await rig.b.call('start', { computer: id })).toEqual({ ok: true });
  expect(c?.state).toBe('starting');
  await rig.until(() => c?.state === 'on');
  await new Promise((ok) => setTimeout(ok, 100));
  expect(c?.state).toBe('on');
});

test('Explain startup failure and allow retry', async () => {
  rig = await Rig.make(1);
  const c = rig.b.state.computers[0];
  await rig.b.call('shutDown', { computer: c?.id ?? '' });
  await rig.until(() => rig.w.log.some((l) => l.startsWith('off')));
  await rig.until(() => c?.state === 'off');
  rig.w.failBoot.add(c?.id ?? '');
  await new Promise((ok) => setTimeout(ok, 30));
  expect(await rig.b.call('start', { computer: c?.id ?? '' })).toEqual({ ok: true });
  await rig.until(() => c?.state === 'failed');
  await rig.b.call('start', { computer: c?.id ?? '' });
  await rig.until(() => c?.state === 'on');
  expect(await rig.b.call('remove', { computer: c?.id ?? '' })).toEqual({ ok: true });
  await rig.until(() => rig.w.machines.size === 0);
});
