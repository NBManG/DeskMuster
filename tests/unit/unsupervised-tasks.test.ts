import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { Boss, type PlanAsk } from '../../src/backend/boss/boss.ts';
import type { Job } from '../../src/backend/hands/index.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig.end(); });
const plain = { supervise: false };
const tools = () => rig.w.asked.map((a) => a.tools[0]?.function.name);
const heads = () => rig.b.state.talk.filter((m) => m.from === 'boss').map((m) => m.text);
const orders = (): Job[] => { const all: Job[] = [], { hands } = rig, start = hands.start.bind(hands); hands.start = async (agent, order) => { all.push(structuredClone(order)); await start(agent, order); }; return all; };

test('Pass a single request verbatim and deliver files without review', async () => {
  rig = await Rig.make(1, plain);
  const got = orders(), said = 'Write a water outage notice. Save as “Notice.docx”. Keep it polite and under a page.';
  await rig.tell(said);
  await rig.until(() => rig.b.state.tasks[0]?.state === 'done');
  const [t] = rig.b.state.tasks;
  expect(got.map((o) => [o.text, o.files, o.previous])).toEqual([[said, [], null]]);
  expect(tools()).toEqual(['send']);
  expect(t?.files.map((f) => [f.name, f.state])).toEqual([['Notice.docx', 'ready']]);
  expect(t?.result).toMatchObject({ plain: true, summary: 'Saved as “Notice.docx”', answer: 'Saved as “Notice.docx”. I also checked the layout.' });
  expect(existsSync(join(rig.dir, 'data', 'tasks', t?.id ?? '', 'Notice.docx'))).toBe(true);
  expect(heads().join('\n')).toMatch(/assigned[\s\S]*done\. Files saved by the AI include Notice\.docx/);
  expect(heads().join('\n')).not.toMatch(/verified|requirements|all correct/);
});

test('Remove internal IDs from both summary formats', async () => {
  rig = await Rig.make(1, plain);
  await rig.tell('Visit the example site');
  await rig.until(() => rig.b.state.tasks[0]?.state === 'done');
  const { result } = rig.b.state.tasks[0] ?? {};
  expect(result?.answer).toBe('I opened https://example.com. The title is Example Domain. I submitted once.');
  expect(result?.summary).toBe('I opened https://example.com');
});

test('Return the final frame and reply without files', async () => {
  rig = await Rig.make(1, plain);
  await rig.add('Open the park', 'Open the park');
  await rig.until(rig.is('Open the park', 'done'));
  const t = rig.task('Open the park');
  expect(t?.files).toEqual([]);
  expect(t?.leaves).not.toContain('file');
  expect(t?.result?.answer).toBe('Done as requested.');
  expect(t?.result?.screen).toBeTruthy();
  expect(tools()).toEqual(['send']);
});

test('Include changed inputs and allow empty results', async () => {
  rig = await Rig.make(1, plain);
  const got = orders();
  await rig.tell('Read Names.xlsx. Save as “Summary.txt”', { files: [rig.file('Names.xlsx')] });
  await rig.until(() => rig.b.state.tasks[0]?.state === 'done');
  expect(got[0]?.files).toEqual(['Names.xlsx']);
  expect(rig.b.state.tasks[0]?.files.map((f) => f.name)).toEqual(['Summary.txt']);
});

test('Scope each assignment and avoid parallel claims on one computer', async () => {
  rig = await Rig.make(1, plain);
  const got = orders(), said = 'Separate tasks: Write a notice. Save as “Alpha.docx”; Make a spreadsheet. Save as “Beta.xlsx”; Check the weather';
  await rig.tell(said);
  await rig.until(() => rig.b.state.tasks.length === 3 && rig.b.state.tasks.every((t) => t.state === 'done'), 6000);
  expect(got.map((o) => o.text.split('\n')[0])).toEqual(['Write a notice. Save as “Alpha.docx”', 'Make a spreadsheet. Save as “Beta.xlsx”', 'Check the weather']);
  for (const o of got) { expect(o.text).toContain(said); expect(o.text).toMatch(/Other computers handle the rest. Omit those tasks from your conclusion/); }
  expect(heads().join('\n')).toContain('They’ll run one at a time');
  expect(heads().join('\n')).not.toMatch(/at the same time/);
  expect(heads().at(-1)).toBe('All 3 tasks are done.');
  expect(rig.b.state.tasks.flatMap((t) => t.files.map((f) => f.name)).sort()).toEqual(['Alpha.docx', 'Beta.xlsx']);
});

test('Pass earlier files and replies to dependent work', async () => {
  rig = await Rig.make(2, plain);
  const got = orders();
  await rig.tell('First write a draft and Save as “Draft.docx”, then translate it and Save as “Translation.docx”');
  await rig.until(() => rig.b.state.tasks.length === 2 && rig.b.state.tasks.every((t) => t.state === 'done'), 6000);
  expect(got[1]?.text).toContain('Draft.docx');
  expect(got[1]?.text).toContain('Final worker statement');
  expect(got[1]?.files).toEqual([]);
  expect(rig.b.state.tasks[1]?.files.map((f) => f.name)).toEqual(['Translation.docx']);
});

test('Forward questions verbatim to the user', async () => {
  rig = await Rig.make(1, plain);
  await rig.tell('Contact question, Chinese is fine');
  await rig.until(() => rig.b.state.tasks[0]?.state === 'asking');
  const [t] = rig.b.state.tasks;
  expect(t?.question?.text).toBe('Should I write in Chinese or English?');
  expect(tools()).toEqual(['send']);
  await rig.b.call('answer', { task: t?.id ?? '', text: 'Chinese' });
  await rig.until(() => rig.b.state.tasks[0]?.state === 'done');
  expect(rig.w.log.some((l) => l.startsWith('answer') && l.includes('Chinese'))).toBe(true);
});

test('Repeat indefinitely until the user stops', async () => {
  rig = await Rig.make(1, plain);
  const got = orders();
  await rig.add('Keep going: Run level 3, Long run', 'Run level 3');
  await rig.until(() => got.length === 1);
  await rig.end();
  rig = await Rig.make(1, plain);
  const more = orders();
  await rig.add('Keep going: Run level 3', 'Run level 3');
  await rig.until(() => more.length >= 2 || rig.task('Run level 3')?.state === 'asking', 6000);
  expect(more[1]?.text).toMatch(/^Keep going: Run level 3/);
  expect(more[1]?.text).toContain('No stop condition was given');
  expect(tools()).toEqual(['send']);
});

test('Record typed answers and stops without checking unfinished steps', async () => {
  rig = await Rig.make(1, plain);
  const asks: PlanAsk[] = [], { dispatch } = Boss.prototype;
  vi.spyOn(Boss.prototype, 'dispatch').mockImplementation(function (this: Boss, q, port, listen) { asks.push(structuredClone(q)); return dispatch.call(this, q, port, listen); });
  await rig.tell('Keep going: Long run');
  await rig.until(() => rig.is('Long run', 'working')() && !!rig.task('Long run')?.steps.some((s) => s.state === 'todo') && !!rig.task('Long run')?.steady?.did);
  await rig.tell('Stop');
  await rig.until(rig.is('Long run', 'done'));
  const states = rig.task('Long run')?.steps.map((s) => s.state) ?? [], reached = states.lastIndexOf('done') + 1;
  expect([reached > 0, states.length - reached > 0, states.slice(reached).every((s) => s === 'todo')]).toEqual([true, true, true]);
  expect(rig.task('Long run')?.result?.summary).toMatch(/^Ran for less than a minute with \d+ actions$/);
  await rig.tell('Write a notice, Save as “Alpha.docx”');
  await rig.until(() => rig.b.state.tasks.length === 2);
  expect(asks.at(-1)?.before.slice(-2)).toEqual([{ from: 'user', text: 'Stop' }, { from: 'boss', text: 'I’ve stopped “Long run”.' }]);
});

test('Ask after three stagnant rounds', async () => {
  rig = await Rig.make(1, plain);
  await rig.add('Keep going: Do nothing', 'Do nothing');
  await rig.until(rig.is('Do nothing', 'asking'), 6000);
  expect(rig.task('Do nothing')?.question?.text).toContain('barely any progress');
  expect(rig.w.log.filter((l) => l.startsWith('start')).length).toBe(3);
});

test('Finish on the requested stop condition', async () => {
  rig = await Rig.make(1, plain);
  await rig.add('Run 3 times: Click the page', 'Click the page');
  await rig.until(rig.is('Click the page', 'done'));
  expect(rig.w.log.filter((l) => l.startsWith('start')).length).toBe(1);
  expect(rig.task('Click the page')?.result?.plain).toBe(true);
  expect(tools()).toEqual(['send']);
});

test('Leave unsupervised work alone when it drifts', async () => {
  rig = await Rig.make(1, plain);
  await rig.add('Off topic', 'Off topic');
  await rig.until(rig.is('Off topic', 'done'), 6000);
  expect(tools()).toEqual(['send']);
  expect(rig.w.log.some((l) => l.startsWith('hint'))).toBe(false);
});

test('Accept results during a disconnect', async () => {
  rig = await Rig.make(1, plain);
  await rig.add('Long draft, Save as “Alpha.docx”', 'Long draft');
  await rig.until(rig.is('Long draft', 'working'));
  await rig.until(rig.is('Long draft', 'done'), 6000);
  expect(rig.task('Long draft')?.files.length).toBe(1);
});

test('Forward whole notes and continue completed tasks', async () => {
  rig = await Rig.make(1, plain);
  rig.w.speed = 0;
  await rig.add('Draft A, Save as “Alpha.docx”', 'Draft A');
  await rig.until(() => rig.b.state.tasks[0]?.steps.length !== 0 && rig.w.log.some((l) => l.startsWith('start')));
  await rig.tell('Update Draft A: Address it to the council');
  await rig.until(() => rig.w.log.some((l) => l.includes('Update Draft A: Address it to the council')));
  rig.w.speed = 10;
  await rig.until(rig.is('Draft A', 'done'));
  const got = orders();
  await rig.tell('Update Draft A: also Save as “Beta.docx”');
  await rig.until(() => rig.b.state.tasks.length === 2 && rig.b.state.tasks[1]?.state === 'done');
  expect(got[0]?.text).toContain('Update Draft A: also Save as “Beta.docx”');
  expect(rig.b.state.tasks[1]?.files.map((f) => f.name)).toContain('Beta.docx');
});

test('Ignore greetings for dispatch', async () => {
  rig = await Rig.make(1, plain);
  await rig.tell('Thanks');
  await rig.until(() => heads().includes('You’re welcome.'));
  expect(rig.b.state.tasks).toEqual([]);
});

test('Forward notes after assignment completes', async () => {
  rig = await Rig.make(1, plain);
  rig.w.giving = 400;
  const got = orders();
  await rig.add('Long draft, Save as “Alpha.docx”', 'Long draft');
  await rig.until(() => got.length === 1);
  await rig.tell('Update Long draft: Address it to the council');
  await rig.until(() => rig.w.log.some((l) => l.startsWith('hint') && l.includes('Address it to the council')));
  expect(got[0]?.text).not.toContain('council');
});

test('Append revised plans after completed steps', async () => {
  rig = await Rig.make(1, plain);
  const seen: string[] = [], was = rig.b.onUpdate;
  rig.b.onUpdate = (u) => { was(u); const t = rig.b.state.tasks[0]; if (t) seen.push(t.steps.map((s) => `${s.state === 'done' ? '+' : ''}${s.text}`).join(' ')); };
  await rig.add('Change plans', 'Change plans');
  await rig.until(rig.is('Change plans', 'done'));
  const done = seen.map((x) => x.split(' ').filter((s) => s.startsWith('+')).length);
  expect(done).toEqual([...done].sort((a, b) => a - b));
  expect(seen).toContain('+Open site Switch sites Search again Copy the result');
  expect(rig.task('Change plans')?.steps.map((s) => s.text)).toEqual(['Open site', 'Switch sites', 'Search again', 'Copy the result']);
});

test('Collect changed desktop files and keep the newest duplicate', async () => {
  rig = await Rig.make(1, plain);
  await rig.add('Save as “Desktop/Old.docx”', 'Save as');
  await rig.until(() => rig.b.state.tasks[0]?.state === 'done');
  expect(rig.b.state.tasks[0]?.files.map((f) => f.name)).toEqual(['Old.docx']);
  await rig.tell('Save as “Notice.docx”, also Save as “Desktop/Notice.docx”, also Save as “Downloads/Partial.crdownload”, also Save as “Documents/Sheet.xlsx”');
  await rig.until(() => rig.b.state.tasks.length === 2 && rig.b.state.tasks[1]?.state === 'done');
  const t = rig.b.state.tasks[1];
  expect(t?.files.map((f) => f.name).sort()).toEqual(['Notice.docx', 'Sheet.xlsx']);
  expect(readFileSync(join(rig.dir, 'data', 'tasks', t?.id ?? '', 'Notice.docx'), 'utf8')).toContain('Desktop/Notice.docx');
  expect(heads().join('\n')).not.toContain('couldn’t retrieve');
});

test('Accept legacy results without desktop files', async () => {
  rig = await Rig.make(1, plain);
  rig.w.onlyWork = true;
  await rig.add('Save as “Desktop/Notice.docx”', 'Save as');
  await rig.until(() => rig.b.state.tasks[0]?.state === 'done');
  expect(rig.b.state.tasks[0]?.files).toEqual([]);
  expect(heads().join('\n')).not.toContain('couldn’t retrieve');
});

test('Persist initial screen dimensions and backfill legacy records', async () => {
  rig = await Rig.make(1, plain);
  expect(rig.b.state.computers[0]?.pixels).toEqual({ width: 2560, height: 1440 });
  rig.b.display({ width: 1920, height: 1080 });
  await rig.b.call('createComputers', { name: 'Office 2', flag: 'ochre', count: 1, spec: { cores: 1, memory: 1, disk: 20, apps: [] }, image: null });
  expect(rig.b.state.computers.map((c) => c.pixels?.width)).toEqual([2560, 1920]);
  delete rig.b.state.computers[0]?.pixels;
  await rig.crash();
  rig.open();
  expect(rig.b.state.computers.map((c) => c.pixels?.width)).toEqual([1920, 1920]);
});

test('Count individual arrow keys in a batch', async () => {
  rig = await Rig.make(1, plain);
  await rig.add('Keep going: Arrow keys', 'Arrow keys');
  const { w } = rig, seen: number[] = [];
  await rig.until(() => { const did = rig.task('Arrow keys')?.steady?.did; if (did && did !== seen.at(-1)) seen.push(did); return (did ?? 0) >= 100; }, 6000);
  expect(seen.filter((n) => n % 5 > 1)).toEqual([]);
  expect(w.log.filter((l) => l.startsWith('start '))).toHaveLength(1);
});
test('Refresh activity periodically and carry counts across rounds', async () => {
  rig = await Rig.make(1, plain);
  const { b } = rig, sent: { now?: string | undefined; did?: number | undefined; at: number }[] = [], { onUpdate } = b;
  b.onUpdate = (u) => { const s = u.tasks?.[0]?.steady; if (s?.did !== undefined && s.did !== sent.at(-1)?.did) sent.push({ now: s.now, did: s.did, at: Date.now() }); onUpdate(u); };
  await rig.add('Keep going: Long run', 'Long run');
  await rig.until(() => sent.length >= 4, 6000);
  expect(sent[0]).toMatchObject({ now: 'Click', did: 1 });
  for (let k = 1; k < sent.length; k++) expect(sent[k]!.at - sent[k - 1]!.at).toBeGreaterThanOrEqual(245);
  const before = rig.task('Long run')?.steady?.did ?? 0;
  await rig.crash();
  rig.open();
  await rig.until(() => (rig.task('Long run')?.steady?.did ?? 0) > before, 6000);
});
