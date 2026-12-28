import { afterEach, expect, test, vi } from 'vitest';
import { Boss } from '../../src/backend/boss/boss.ts';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { HandsError } from '../../src/backend/hands/index.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { await rig?.end(); });
const texts = () => rig.b.state.talk.map((m) => m.text);
const starts = (id: string) => rig.w.log.filter((l) => l.startsWith(`start ${id}-`)).length;

test('Resume after confirming a limit', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Endless', 'Endless');
  await rig.until(rig.is('Endless', 'asking'));
  expect(rig.task('Endless')?.question?.kind).toBe('limit');
  expect(rig.task('Endless')?.question?.text).toMatch(/^This has taken \d+ minutes? and cost (?:less than )?\$\d+\.\d{2} so far.*step 1 of 1, “Keep working”.*Do you want it to continue\?$/);
  await rig.b.call('retry', { task: t.id });
  await rig.until(rig.is('Endless', 'done'));
});
test('Inspect busy steps and preserve short labels', async () => {
  rig = await Rig.make(1, { pace: 200 });
  rig.w.speed = 0;
  const t = await rig.add('Prepare Repeated edits', 'Repeated edits');
  await rig.until(() => (rig.task('Repeated edits')?.steps.length ?? 0) === 3);
  expect(rig.task('Repeated edits')).toMatchObject({ state: 'working', line: 'Enter unit prices from three companies by 2:30 PM and fix unrelated borders' });
  expect(rig.task('Repeated edits')?.steps.map((s) => s.text)).toEqual(['Enter unit prices from three companies by 2:30 PM and fix unrelated borders', 'Review', 'Check and save']);
  rig.w.speed = 300;
  await rig.until(() => rig.w.log.some((l) => l.startsWith(`hint ${t.id}-1`)));
});
test('Retry blocked work on request', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Failed job', 'Failed job');
  await rig.until(rig.is('Failed job', 'asking'));
  expect(rig.task('Failed job')?.question).toMatchObject({ kind: 'failed', text: 'The site would not open after three attempts. If you try again, it’ll start from the beginning.' });
  await rig.b.call('cancel', { task: t.id });
  expect(rig.b.state.tasks).toEqual([]);
  await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(rig.is('Draft A', 'done'));
});
test('Wait for user decisions across shutdown and restart', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Failed job', 'Failed job'), id = rig.b.state.computers[0]?.id ?? '';
  await rig.until(rig.is('Failed job', 'asking'));
  rig.w.breakMachine(id, 'off');
  await rig.until(() => rig.b.state.computers[0]?.state === 'off');
  await rig.crash();
  rig.open();
  await rig.until(() => rig.b.state.computers.length === 1);
  await rig.b.call('start', { computer: id });
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  await new Promise((ok) => setTimeout(ok, 100));
  expect(rig.task('Failed job')).toMatchObject({ state: 'asking', question: { kind: 'failed' } });
  expect(starts(t.id)).toBe(1);
  await rig.b.call('retry', { task: t.id });
  await rig.until(() => starts(t.id) === 2);
});
test('Allow acceptance after two failed revisions', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Bad totals', 'Bad totals');
  await rig.until(rig.is('Bad totals', 'asking'));
  expect(starts(t.id)).toBe(3);
  expect(rig.task('Bad totals')?.question?.options).toEqual(['Accept as is', 'Send it back', 'Cancel task']);
  await rig.b.call('answer', { task: t.id, text: 'Accept as is' });
  expect(rig.task('Bad totals')?.state).toBe('done');
  expect(rig.task('Bad totals')?.files.map((f) => f.name)).toEqual(['Wrong.docx']);
});
test('Return missing files without a model call', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Unsaved file', 'Unsaved file');
  await rig.until(rig.is('Unsaved file', 'done'));
  expect(starts(t.id)).toBe(2);
});
test('Require user approval before sending', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Send email', 'Send email');
  await rig.until(rig.is('Send email', 'asking'));
  expect(rig.task('Send email')?.question?.options).toEqual(['Allow', 'Don’t allow']);
  await rig.b.call('answer', { task: t.id, text: 'Don’t allow' });
  await rig.until(rig.is('Send email', 'done'));
  expect(rig.w.log).toContain(`answer ${t.id}-1 {"allow":false}`);
});
test('Warn once before pausing repeated drift', async () => {
  rig = await Rig.make(1, { pace: 2000 });
  rig.w.speed = 40;
  const hint = rig.hands.hint;
  rig.hands.hint = (...args) => { rig.w.speed = 0; return hint(...args); };
  const t = await rig.add('Prepare Off topic', 'Off topic');
  await rig.until(rig.is('Off topic', 'asking'));
  expect(rig.w.log.filter((l) => l.startsWith('hint'))).toEqual([`hint ${t.id}-1 Stop browsing unrelated sites and write the document`]);
  expect(rig.w.log).toContain(`pause ${t.id}-1`);
  expect(rig.task('Off topic')?.question?.text).toBe('It keeps browsing unrelated sites. I reminded it once. Should it continue?');
  await rig.b.call('answer', { task: t.id, text: 'Continue' });
  expect(rig.task('Off topic')?.state).toBe('working');
  rig.w.speed = 40;
});
test('Limit loop and formatting reminders to two', async () => {
  rig = await Rig.make(1, { pace: 2000 });
  rig.w.speed = 0;
  const t = await rig.add('Prepare Fix borders', 'Fix borders');
  await rig.until(() => rig.w.asked.filter(q => q.tools[0]?.function.name === 'look').length >= 4);
  rig.w.speed = 1;
  await rig.until(rig.is('Fix borders', 'done'));
  expect(rig.w.log.filter((l) => l.startsWith('hint'))).toEqual(Array(2).fill(`hint ${t.id}-1 Leave the borders and submit`));
  expect(rig.w.log.some((l) => l.startsWith('pause'))).toBe(false);
});
test('Discard late reminders after completion', async ({ onTestFinished }) => {
  rig = await Rig.make(1);
  await rig.crash();
  const { hands } = fakeParts(rig.w.url);
  const hint = vi.spyOn(hands, 'hint');
  rig.more = { hands, pace: 2000 }; rig.open();
  const watch = Boss.prototype.watch, go = Promise.withResolvers<void>();
  let late = false;
  const spy = vi.spyOn(Boss.prototype, 'watch').mockImplementation(async function (this: Boss, q) {
    const answer = await watch.call(this, q);
    if (q.hints.length === 1) { late = true; await go.promise; }
    return answer;
  });
  onTestFinished(() => { go.resolve(); spy.mockRestore(); });
  rig.w.speed = 0;
  await rig.add('Prepare Fix borders', 'Fix borders');
  await rig.until(() => late);
  rig.w.speed = 1;
  await rig.until(rig.is('Fix borders', 'done'));
  go.resolve();
  await new Promise(ok => setImmediate(ok));
  expect(hint).toHaveBeenCalledTimes(1);
});
test('Finish with an explanation of unverified requirements', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Hidden formula', 'Hidden formula');
  await rig.until(rig.is('Hidden formula', 'done'));
  expect(starts(t.id)).toBe(1);
  expect(rig.task('Hidden formula')?.result?.unsure).toEqual({ what: 'whether a formula calculates the total', rules: [0] });
  expect(texts()).toContain('“Hidden formula” is done, and I’ve checked it. Everything looks right. One thing I couldn’t confirm: whether a formula calculates the total. Please take a look.');
});
test('Resume in place after network recovery', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 30;
  const t = await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => starts(t.id) === 1);
  rig.w.provider = 'offline';
  await rig.tell('Thanks');
  await rig.until(() => rig.b.state.trouble?.kind === 'offline' && rig.w.log.includes(`pause ${t.id}-1`));
  expect(rig.b.state.computers[0]?.clock?.since).toBeNull();
  rig.w.provider = 'ok';
  await rig.b.call('checkAgain', {});
  await rig.until(rig.is('Long draft A', 'done'));
  await rig.until(() => texts().includes('You’re welcome.'));
  expect(starts(t.id)).toBe(1);
});
test('Defer result review until handback', async () => {
  rig = await Rig.make(1);
  Object.assign(rig.w, { speed: 40, showing: true });
  const t = await rig.add('Prepare Long draft A', 'Long draft A');
  const pc = rig.b.state.computers[0]?.id ?? '';
  await rig.until(() => starts(t.id) === 1);
  expect(await rig.b.call('takeOver', { computer: pc })).toEqual({ ok: true });
  expect(rig.b.state.computers[0]?.control).toBe('you');
  await new Promise((ok) => setTimeout(ok, 300));
  expect(rig.is('Long draft A', 'working')()).toBe(true);
  expect(await rig.b.call('handBack', { computer: pc })).toEqual({ ok: true });
  await rig.until(rig.is('Long draft A', 'done'));
  expect(starts(t.id)).toBe(1);
});
test('Confirm a pause before takeover and include handback notes', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 40;
  const t = await rig.add('Prepare Long draft A', 'Long draft A');
  const pc = rig.b.state.computers[0]?.id ?? '';
  await rig.until(() => starts(t.id) === 1);
  expect(await rig.b.setClipboard(pc, 'x')).toEqual({ ok: false, why: 'not-now' });
  expect(await rig.b.call('takeOver', { computer: pc })).toEqual({ ok: true });
  expect(rig.w.log.at(-1)).toBe(`pause ${t.id}-1`);
  expect(await rig.b.setClipboard(pc, 'x')).toEqual({ ok: true });
  expect(await rig.b.typeText(pc, 'Hello')).toEqual({ ok: true });
  await rig.tell('I changed the title', { to: pc });
  await rig.b.call('handBack', { computer: pc });
  expect(rig.w.log).toContain(`resume ${t.id}-1 true I changed the title`);
  await rig.until(rig.is('Long draft A', 'done'));
});
test('Retain mid-task notes across retries', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 40;
  const t = await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => starts(t.id) === 1);
  await rig.tell('Update Long draft A: Make the title red');
  await rig.until(() => rig.w.log.includes(`hint ${t.id}-1 Make the title red`));
  rig.w.speed = 0;
  rig.w.breakMachine(rig.b.state.computers[0]?.id ?? '', 'off');
  await rig.until(rig.is('Long draft A', 'queued'));
  await rig.b.call('start', { computer: rig.b.state.computers[0]?.id ?? '' });
  await rig.until(() => starts(t.id) === 2);
  expect([...rig.w.machines.values()][0]?.job?.order.text).toContain('User added: Make the title red');
});

const asking = async (): Promise<string> => {
  rig = await Rig.make(1);
  rig.w.speed = 40; rig.w.think = 400;
  await rig.add('Prepare Contact question in Chinese', 'Contact question');
  await rig.until(() => rig.w.asked.some((a) => !['arrange', 'verdict', 'look'].includes(a.tools[0]?.function.name ?? '')));
  expect(rig.task('Contact question')?.state).toBe('working');
  return rig.b.state.computers[0]?.id as string;
};
const answers = () => rig.w.log.filter((l) => l.startsWith('answer')).length;

test('Defer captain replies until handback', async () => {
  const id = await asking();
  expect(await rig.b.call('takeOver', { computer: id })).toEqual({ ok: true });
  await new Promise((ok) => setTimeout(ok, 700));
  expect(answers()).toBe(0);
  expect(rig.b.state.computers[0]?.control).toBe('you');
  await rig.tell('I increased the font size', { to: id });
  expect(await rig.b.call('handBack', { computer: id })).toEqual({ ok: true });
  await rig.until(() => answers() === 1);
  expect(rig.w.log.find((l) => l.startsWith('answer'))).toContain('I increased the font size');
  await rig.until(rig.is('Contact question', 'done'));
});

test('Pause and resume again after answering', async () => {
  const id = await asking();
  await rig.b.call('takeOver', { computer: id });
  await rig.b.call('handBack', { computer: id });
  rig.w.speed = 200;
  await rig.until(() => answers() === 1);
  expect(await rig.b.call('takeOver', { computer: id })).toEqual({ ok: true });
  expect(rig.w.log.filter((l) => /^pause \S+$/.test(l))).toHaveLength(1);
  expect(await rig.b.call('handBack', { computer: id })).toEqual({ ok: true });
  expect(rig.w.log.filter((l) => l.startsWith('resume'))).toHaveLength(1);
  await rig.until(rig.is('Contact question', 'done'));
});

test('Resume when connectivity returns during pause', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 40; rig.w.settle = 400;
  await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => (rig.task('Long draft A')?.steps.filter((s) => s.state === 'done').length ?? 0) >= 1);
  rig.w.provider = 'offline';
  void rig.b.call('checkAgain', {});
  await rig.until(() => rig.b.state.trouble?.kind === 'offline');
  rig.w.provider = 'ok';
  void rig.b.call('checkAgain', {});
  await rig.until(() => rig.b.state.trouble === null);
  expect(rig.w.log.some((l) => l.startsWith('pause'))).toBe(false);
  await rig.until(rig.is('Long draft A', 'done'));
  expect(rig.w.log.some((l) => l.startsWith('resume'))).toBe(true);
});

test('Defer dispatch until handback', async () => {
  rig = await Rig.make(1);
  const real = fakeParts(rig.w.url).hands;
  await rig.crash();
  let asked = false;
  rig.more = { hands: { ...real, now: async (a) => { asked = true; await new Promise((ok) => setTimeout(ok, 200)); return real.now(a); } } };
  rig.open();
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  const t = await rig.add('Prepare Draft A', 'Draft A'), id = rig.b.state.computers[0]?.id as string;
  await rig.until(() => asked);
  expect(await rig.b.call('takeOver', { computer: id })).toEqual({ ok: true });
  await new Promise((ok) => setTimeout(ok, 200));
  expect([starts(t.id), rig.b.state.computers[0]?.control]).toEqual([0, 'you']);
  expect(await rig.b.call('handBack', { computer: id })).toEqual({ ok: true });
  await rig.until(rig.is('Draft A', 'done'));
});

test('Report takeover timeout during dispatch without interrupting completion', async () => {
  rig = await Rig.make(1);
  const real = fakeParts(rig.w.url).hands;
  await rig.crash();
  let giving = false;
  rig.more = { hands: { ...real, start: async (...a) => { giving = true; return real.start(...a); } } };
  rig.open();
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  rig.w.giving = 1500;
  await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => giving);
  const id = rig.b.state.computers[0]?.id as string;
  expect(await rig.b.call('takeOver', { computer: id })).toEqual({ ok: false, why: 'not-now' });
  expect(rig.b.state.computers[0]?.control).toBe('ai');
  await rig.until(rig.is('Draft A', 'done'));
});

test('Delay review revisions during takeover', async () => {
  rig = await Rig.make(1);
  const real = fakeParts(rig.w.url).hands;
  await rig.crash();
  let reading = false;
  rig.more = { hands: { ...real, files: async (a) => { reading = true; await new Promise((ok) => setTimeout(ok, 300)); return real.files(a); } } };
  rig.open();
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  const t = await rig.add('Prepare Unsaved file', 'Unsaved file'), id = rig.b.state.computers[0]?.id as string;
  await rig.until(() => reading);
  rig.w.speed = 60;
  expect(await rig.b.call('takeOver', { computer: id })).toEqual({ ok: true });
  await new Promise((ok) => setTimeout(ok, 600));
  expect(rig.b.state.computers[0]?.control).toBe('you');
  expect(rig.is('Unsaved file', 'working')()).toBe(true);
  expect(starts(t.id)).toBe(1);
  expect(await rig.b.call('handBack', { computer: id })).toEqual({ ok: true });
  await rig.until(rig.is('Unsaved file', 'done'));
});

test('Relay a custom approval reply without granting permission', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Send email', 'Send email');
  await rig.until(rig.is('Send email', 'asking'));
  rig.w.showing = true;
  expect(await rig.b.call('answer', { task: t.id, text: 'Don’t send it yet. Save it as a draft.' })).toEqual({ ok: true });
  rig.w.showing = false;
  expect(rig.w.log.filter((l) => /^(answer|hint)/.test(l))).toEqual([`answer ${t.id}-1 {"allow":false,"text":"Don’t send it yet. Save it as a draft."}`]);
  await rig.until(rig.is('Send email', 'done'));
  expect([...rig.w.machines.values()][0]?.job?.order.id).toBe(`${t.id}-1`);
});

test('Edit previous results in place without another prompt', async () => {
  rig = await Rig.make(1);
  const old = await rig.add('Prepare Revise Alpha', 'Revise Alpha');
  await rig.until(rig.is('Revise Alpha', 'done'));
  const t = await rig.add('Edit Revise Alpha: Add a line with the deadline', 'Edit Revise Alpha');
  await rig.until(rig.is('Edit Revise Alpha', 'done'));
  const order = [...rig.w.machines.values()][0]?.job?.order;
  expect(order?.id).toBe(`${t.id}-1`);
  expect(order?.files).toEqual([]);
  expect(order?.previous).toMatchObject({ text: 'Revise Alpha', files: ['Revise Alpha.docx'] });
  expect(old.id).not.toBe(t.id);
});

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
test('Resume when connectivity returns during dispatch', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 40; rig.w.settle = 500; rig.w.giving = 400;
  await rig.add('Prepare Long draft A', 'Long draft A');
  rig.w.provider = 'offline'; void rig.b.call('checkAgain', {});
  await rig.until(() => rig.b.state.trouble?.kind === 'offline');
  await rig.until(() => rig.w.log.some((l) => l.startsWith('start')));
  await wait(150);
  rig.w.provider = 'ok'; void rig.b.call('checkAgain', {});
  await rig.until(() => rig.b.state.trouble === null);
  await rig.until(rig.is('Long draft A', 'done'));
});

test('Include manual changes in revisions after handback', async () => {
  rig = await Rig.make(1);
  const real = fakeParts(rig.w.url).hands;
  await rig.crash();
  let reading = false;
  rig.more = { hands: { ...real, files: async (a) => { reading = true; await wait(300); return real.files(a); } } };
  rig.open();
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  const t = await rig.add('Prepare Unsaved file', 'Unsaved file'), id = rig.b.state.computers[0]?.id as string;
  await rig.until(() => reading);
  rig.w.speed = 60; rig.w.settle = 500;
  await rig.b.call('takeOver', { computer: id });
  await rig.tell('I changed the title', { to: id });
  await wait(500);
  expect(starts(t.id)).toBe(1);
  expect(await rig.b.call('handBack', { computer: id })).toEqual({ ok: true });
  await rig.until(rig.is('Unsaved file', 'done'));
  expect(rig.w.machines.get(id)?.job?.order.text).toContain('The user just took over and may have made changes. Inspect the current state before continuing. User message: I changed the title');
});

test('Start fresh after failure during offline takeover', async () => {
  rig = await Rig.make(1);
  const real = fakeParts(rig.w.url).hands;
  await rig.crash();
  rig.more = { hands: { ...real, pause: async () => { await wait(400); throw new HandsError('not-now'); } } };
  rig.open();
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  rig.w.speed = 200;
  const t = await rig.add('Prepare Error code', 'Error code'), id = rig.b.state.computers[0]?.id as string;
  await rig.until(() => starts(t.id) === 1);
  rig.w.provider = 'offline'; void rig.b.call('checkAgain', {});
  await rig.until(() => rig.b.state.trouble?.kind === 'offline');
  await wait(600);
  expect(rig.is('Error code', 'working')()).toBe(true);
  expect(await rig.b.call('takeOver', { computer: id })).toEqual({ ok: true });
  rig.w.provider = 'ok'; void rig.b.call('checkAgain', {});
  await rig.until(() => rig.b.state.trouble === null);
  expect(starts(t.id)).toBe(1);
  expect(await rig.b.call('handBack', { computer: id })).toEqual({ ok: true });
  await rig.until(rig.is('Error code', 'done'));
  expect(starts(t.id)).toBe(2);
});
