import { afterEach, expect, test, vi } from 'vitest';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nameless, numbers } from '../../src/backend/boss/boss.ts';
import { HandsError } from '../../src/backend/hands/index.ts';
import * as fake from '../fake/model.ts';
import { change, make, tell, type Give } from '../fake/say.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig.end(); });

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const asked: string[] = [];
const say = (text: string, give: Give[], about?: string) => tell(rig, asked, text, give, about);
const starts = () => rig.w.log.filter((l) => l.startsWith('start ')).length;
const offs = () => rig.w.log.filter((l) => l.startsWith('off ')).length;
const pc = (name: string) => rig.b.state.computers.find((c) => c.name === name)!;
const off = (computer: string) => ({ computer, do: 'shut_down' as const });
const on = (computer: string) => ({ computer, do: 'start' as const });
const reviews = () => rig.w.asked.filter((q) => q.tools[0]?.function.name === 'verdict').map((q) => (q.messages[1]!.content as { text?: string }[]).map((p) => p.text ?? '').join('\n'));
const LEFT = '“Alpha” is already done, though, so I left it as is.', DONE = `${LEFT} If you’d like changes, tell me what they are and I’ll start a new task.`;
const docx = (from: string) => [{ name: 'Alpha.docx', from }];
const fix = (from: string, text = 'Change the date to the 8th, leave the rest alone') => make('a', 'Edit Alpha', 'Alpha.docx', text, docx(from));
const need = (name: string) => `${name} is needed for the task you just gave me, though, so I left it on. Ask me again once it’s done.`;
const busy = (name: string, title = 'Alpha') => `${name} is still working on “${title}”, though, so I left it on. To shut it down now, cancel that task first.`;

async function finished(n = 2) { rig = await Rig.make(n); const t = await rig.add('Prepare Alpha', 'Alpha'); await rig.until(rig.is('Alpha', 'done')); return t; }
async function working(n = 2) { rig = await Rig.make(n); rig.w.speed = 0; const t = await rig.add('Prepare Alpha', 'Alpha'); await rig.until(rig.is('Alpha', 'working')); return t; }
async function fixing(text?: string) {
  const old = await finished();
  if (!text) rig.w.speed = 0;
  await say('Change the date to the 8th', [{ tasks: [fix(old.id, text)] }], old.id);
  await rig.until(() => starts() === 2);
  return rig.task('Edit Alpha')!;
}

const RED = 'OK, I’ll make the title red and export a PDF.';
const pdf = (from: string) => make('p', 'Export PDF', 'Alpha.pdf', 'Export Alpha.docx as a PDF', docx(from));
test('Flag unfulfilled title edits alongside PDF export', async () => {
  const old = await finished();
  expect(await say('Make the title red and export a PDF', [{ say: RED, changes: [change(old.id, 'hint', 'Make the title red')], tasks: [pdf(old.id)] }], old.id)).toBe(RED + ' ' + DONE);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toContain('Export alone is not an edit.');
});
test('Accept combined revision and export', async () => {
  const old = await finished(), both = { ...fix(old.id, 'Make the title red and export a PDF'), makes: ['Alpha.docx', 'Alpha.pdf'] };
  expect(await say('Make the title red and export a PDF', [{ say: RED, changes: [change(old.id, 'hint', 'Make the title red')], tasks: [pdf(old.id)] }, { say: RED, tasks: [both] }], old.id)).toBe(RED);
});
test('Ignore unrelated tasks with matching names', async () => {
  const old = await finished(), two = 'OK, I’ll sign it for the school office and write a copy for class B too.', other = make('p', 'Class B', 'Alpha.docx', 'Write a notice for class B');
  expect(await say('Sign it for the school office and make a copy for class B', [{ say: two, changes: [change(old.id, 'hint', 'Sign it for the school office')], tasks: [other] }, { say: two, tasks: [other] }], old.id)).toBe(two + ' ' + DONE);
  expect(asked).toHaveLength(2);
});
test('Disambiguate overlapping task names', async () => {
  const old = await finished(), b = await rig.add('Prepare English Alpha', 'English Alpha');
  await rig.until(rig.is('English Alpha', 'done'));
  const said = 'OK. “English Alpha” is already done, so I left it as is.', list = [change(old.id, 'hint', 'Sign it for the school office'), change(b.id, 'hint', 'Sign it for the school office')];
  expect(await say('Sign both copies for the school office', [{ changes: list }, { say: said }], old.id)).toBe(said + ' ' + DONE);
});
test('Request the source and PDF for export revisions', async () => {
  const old = await finished();
  await say('Export PDF', [{ tasks: [pdf(old.id)] }], old.id);
  await rig.until(rig.is('Export PDF', 'done'));
  const made = rig.task('Export PDF')!, both = { ...fix(old.id), makes: ['Alpha.docx', 'Alpha.pdf'] };
  expect(await say('Change the date to the 8th', [{ changes: [change(made.id, 'hint', 'Change the date to the 8th')] }, { tasks: [both] }], made.id)).toBe('OK, I’ll get started.');
  expect(asked[0]).toContain(`Output “Alpha.pdf” was exported from ${old.id}, file “Alpha.docx”`);
  expect(asked[1]).toContain(`files from ${old.id} named “Alpha.docx”, set makes to “Alpha.docx”, “Alpha.pdf”`);
  await rig.until(rig.is('Edit Alpha', 'done'));
  await say('Thanks', [{}], made.id);
  expect(asked[0]).toContain(`Output “Alpha.pdf” was exported from ${rig.task('Edit Alpha')!.id}, file “Alpha.docx”`);
});

test('Record delivered delegated answers once for review', async () => {
  const old = await finished();
  await say('Write both in Chinese', [{ say: 'Noted.' }]);
  const { answer } = rig.hands;
  let n = 0;
  rig.hands.answer = (...a) => n++ ? answer(...a) : Promise.reject(new HandsError('offline'));
  await say('Edit Alpha and ask a question', [{ tasks: [fix(old.id, 'Revise it. Contact question')] }], old.id);
  await rig.until(rig.is('Edit Alpha', 'done'), 15_000);
  expect(n).toBeGreaterThan(1);
  expect(reviews().at(-1)?.match(/User added: .*User answered: in Chinese./g)).toHaveLength(1);
}, 25_000);

test('Delay shutdown for retries of failed tasks', async () => {
  rig = await Rig.make(1);
  const f = await rig.add('Prepare Failed job', 'Failed job');
  await rig.until(rig.is('Failed job', 'asking'));
  rig.w.breakMachine(f.computer!, 'off');
  await rig.until(() => pc('Office 1').state === 'off');
  await wait(100);
  await rig.b.call('start', { computer: pc('Office 1').id });
  await rig.until(() => pc('Office 1').state === 'on');
  const before = [offs(), starts()] as const;
  expect(await say('Try again, then shut down Office 1', [{ changes: [change(f.id, 'retry')], power: [off('Office 1')] }])).toBe(`OK, I’ll get started. ${need('Office 1')}`);
  expect(asked[1]).toContain('is needed for new work');
  await rig.until(() => starts() > before[1]);
  expect(offs()).toBe(before[0]);
});
test('Keep an idle computer available when others are busy', async () => {
  const t = await working(), idle = rig.b.state.computers.find((c) => c.id !== t.computer)!;
  expect(await say(`Write a holiday notice and shut down ${idle.name} afterward`, [{ tasks: [make('a', 'Holiday notice', 'Holiday notice.docx', 'Holiday notice')], power: [off(idle.name)] }])).toBe(`OK, I’ll get started. ${need(idle.name)}`);
  expect(asked[1]).toContain(`${idle.name} is needed for new work`);
  await rig.until(rig.is('Holiday notice', 'working'));
  expect([rig.task('Holiday notice')?.computer, offs()]).toEqual([idle.id, 0]);
});
test('Account for simultaneous cancellation when scheduling shutdown', async () => {
  const t = await working(), idle = rig.b.state.computers.find((c) => c.id !== t.computer)!;
  expect(await say(`Cancel Alpha, write a holiday notice and shut down ${idle.name}`, [{ changes: [change(t.id, 'cancel')], tasks: [make('a', 'Holiday notice', 'Holiday notice.docx', 'Holiday notice')], power: [off(idle.name)] }])).toBe('OK, I’ll get started.');
  expect(asked).toHaveLength(1);
  await rig.until(() => idle.state === 'off');
});
test('Delay shutdown for reassigned work', async () => {
  const t = await working();
  await rig.add('Prepare Beta', 'Beta');
  await rig.until(rig.is('Beta', 'working'));
  const c = await rig.add('Prepare Gamma', 'Gamma'), here = rig.b.state.computers.find((x) => x.id === t.computer)!;
  await rig.until(rig.is('Gamma', 'queued'));
  expect(await say(`Cancel Alpha. Move Gamma to ${here.name}, then shut down ${here.name}`, [{ changes: [change(t.id, 'cancel'), change(c.id, 'assign', '', here.name)], power: [off(here.name)] }])).toBe(`OK, I’ll get started. ${need(here.name)}`);
  await rig.until(rig.is('Gamma', 'working'));
  expect([c.computer, offs()]).toEqual([here.id, 0]);
});
test('Restart a shutting computer for pinned work', async () => {
  rig = await Rig.make(2);
  await rig.b.call('shutDown', { computer: pc('Office 2').id });
  expect(offs()).toBe(0);
  await say('Write a holiday notice on Office 2', [{ tasks: [make('a', 'Holiday notice', 'Holiday notice.docx', 'Holiday notice', [], { computer: 'Office 2' })] }]);
  await rig.until(rig.is('Holiday notice', 'done'));
  expect([rig.task('Holiday notice')?.computer, offs()]).toEqual([pc('Office 2').id, 1]);
});
test('Honor a start request despite a busy shutdown target', async () => {
  const t = await working(), here = rig.b.state.computers.find((c) => c.id === t.computer)!, idle = rig.b.state.computers.find((c) => c !== here)!;
  await rig.b.call('shutDown', { computer: idle.id });
  await rig.until(() => offs() === 1);
  await wait(150);
  const words = 'OK, let’s wait for Alpha to finish.';
  expect(await say('Start one and shut the other down', [{ power: [on(idle.name), off(here.name)] }, { say: words }])).toBe(`${words} ${busy(here.name)} I started ${idle.name} as you asked.`);
  await rig.until(() => idle.state === 'on');
});
test('Drop unfinished warnings after cancellation', async () => {
  const t = await working();
  expect(await say('Start over', [{ changes: [change(t.id, 'retry')] }, { say: 'OK, I canceled Alpha.', changes: [change(t.id, 'cancel')] }])).toBe('OK, I canceled Alpha.');
  expect([asked.length, rig.task('Alpha')]).toEqual([2, undefined]);
});

test('Delete original copies on cancellation even during reads', async () => {
  const t = await fixing(), at = join(rig.dir, 'data/tasks', t.id, 'before');
  expect(existsSync(at)).toBe(true);
  await rig.b.call('cancel', { task: t.id });
  expect(existsSync(at)).toBe(false);
  let go = () => {}, asks = 0;
  const read = rig.hands.read;
  rig.hands.read = async (agent, name, folder) => {
    if (!folder.endsWith(join('before', '0'))) return read(agent, name, folder);
    asks++;
    await new Promise<void>((ok) => { go = ok; });
    mkdirSync(folder, { recursive: true });
    return { text: 'Alpha', pictures: [], cut: false };
  };
  await say('Edit again', [{ tasks: [{ ...fix(rig.task('Alpha')!.id), title: 'Edit Alpha again' }] }]);
  await rig.until(() => asks === 1);
  const again = rig.task('Edit Alpha again')!.id;
  await rig.b.call('cancel', { task: again });
  go();
  await wait(200);
  expect(existsSync(join(rig.dir, 'data/tasks', again, 'before'))).toBe(false);
});
test('Continue review after a minute without the original', async () => {
  const old = await finished(), { read } = rig.hands;
  let n = 0;
  rig.hands.read = (...a) => n++ ? read(...a) : new Promise(() => {});
  await say('Edit', [{ tasks: [fix(old.id)] }], old.id);
  await rig.until(rig.is('Edit Alpha', 'done'), 15_000);
  expect([n, reviews().at(-1)?.includes('Edit the earlier version')]).toEqual([2, false]);
}, 25_000);
test('Count direct replies during takeover', async () => {
  const old = await finished();
  await say('Edit', [{ tasks: [fix(old.id, 'Revise it. Contact question')] }], old.id);
  await rig.until(rig.is('Edit Alpha', 'asking'));
  const { id, computer } = rig.task('Edit Alpha')!;
  expect(await rig.b.call('takeOver', { computer: computer! })).toEqual({ ok: true });
  expect(await rig.b.call('answer', { task: id, text: 'Chinese' })).toEqual({ ok: true });
  await rig.until(rig.is('Edit Alpha', 'done'));
  expect(reviews().at(-1)).toContain('The user took over');
});
test('Reset takeover history after a fresh restart', async () => {
  const t = await fixing(), computer = t.computer!;
  expect(await rig.b.call('takeOver', { computer })).toEqual({ ok: true });
  expect(await rig.b.call('handBack', { computer })).toEqual({ ok: true });
  rig.w.speed = 15;
  rig.w.breakMachine(computer, 'failed');
  await rig.until(rig.is('Edit Alpha', 'done'));
  expect(starts()).toBe(3);
  expect(reviews().at(-1)).toContain('Compare this earlier version');
  expect(reviews().at(-1)).not.toContain('took over');
});

const given = (name: string, k: number) => { const to = join(rig.dir, 'mine'), path = join(to, name), id = `mine-${k}`; mkdirSync(to, { recursive: true }); writeFileSync(path, 'User copy'); rig.b.grant(id, path); return { id, name, kind: 'doc' as const }; };
const orders = () => [...rig.w.machines.values()].flatMap((m) => m.job ? [m.job.order] : []);
const last = (title: string) => orders().filter((o) => o.id.startsWith(`${rig.task(title)!.id}-`)).sort((a, b) => a.id < b.id ? -1 : 1).at(-1)!;
const ALLOWED = 'Edit the work folder copies of “Alpha.docx” in place and save under the same names. The user already approved overwriting “Alpha.docx”. Do not ask again.';
const from = (...names: string[]) => names.map((name) => ({ name, from: 'user' }));
async function edit(title: string, makes: string, names: string[], text = 'Change the date to the 8th') {
  await tell(rig, asked, 'Revise this copy', [{ tasks: [make('a', title, makes, text, from(...names))] }], undefined, names.map(given));
  await rig.until(() => orders().some((o) => rig.task(title) && o.id.startsWith(`${rig.task(title)!.id}-`)));
}
test('Allow overwriting only the supplied file selected for editing', async () => {
  rig = await Rig.make(1);
  await edit('Edit Alpha', 'Alpha.docx', ['Alpha.docx', 'Example.xlsx']);
  expect([last('Edit Alpha').files, last('Edit Alpha').previous]).toEqual([['Example.xlsx'], null]);
  expect(last('Edit Alpha').text).toContain(ALLOWED);
  expect(last('Edit Alpha').text).not.toContain('Sent back');
  await rig.until(rig.is('Edit Alpha', 'done'));
  expect(reviews().at(-1)).not.toContain('already approved overwriting');
});
test('Ask before saving supplied files under new names', async () => {
  rig = await Rig.make(1);
  await edit('TranslateAlpha', 'English Alpha.docx', ['Alpha.docx']);
  expect(last('TranslateAlpha').files).toEqual(['Alpha.docx']);
  expect(last('TranslateAlpha').text).not.toContain('already approved overwriting');
});
test('Preserve edit permission across retries and revisions', async () => {
  rig = await Rig.make(2);
  rig.w.speed = 0;
  await edit('Edit Alpha', 'Alpha.docx', ['Alpha.docx']);
  const respond = fake.answer;
  vi.spyOn(fake, 'answer').mockImplementation((q) => {
    if (q.tools[0]?.function.name !== 'verdict') return respond(q);
    rig.w.speed = 0;
    return respond({ ...q, messages: [q.messages[0]!, { role: 'user', content: 'Submitted files: Bad totals' }] });
  });
  rig.w.speed = 15;
  await rig.until(() => last('Edit Alpha').id.endsWith('-2'));
  expect(last('Edit Alpha')).toMatchObject({ files: [], previous: { files: ['Alpha.docx'] } });
  expect(last('Edit Alpha').text).toContain(ALLOWED);
  rig.w.breakMachine(rig.task('Edit Alpha')!.computer!, 'failed');
  await rig.until(() => orders().some((o) => o.id === `${rig.task('Edit Alpha')!.id}-3`));
  expect(last('Edit Alpha')).toMatchObject({ files: [], previous: null });
  expect(last('Edit Alpha').text).toContain(ALLOWED);
});

test('Exclude computer names from numeric requirements', async () => {
  const list = [{ name: 'Office 1' }, { name: 'Office 2' }];
  expect(numbers(nameless('Write 3 copies, shut down Office 2 and Office1 when done and keep Office 12 on', list))).toEqual(['3', '12']);
  rig = await Rig.make(2);
  await say('Write a holiday notice and shut down Office 2 afterward', [{ tasks: [make('a', 'Holiday notice', 'Holiday notice.docx', 'Holiday notice')], power: [off('Office 2')] }]);
  expect(asked).toHaveLength(1);
});
