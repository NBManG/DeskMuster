import { STATE } from '../../src/backend/boss/states-zh.ts';
// Compare the final captain message with the changes that actually reached each task.
import { afterEach, expect, test, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { HandsError } from '../../src/backend/hands/index.ts';
import { change, make, tell, type Change, type Give } from '../fake/say.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig.end(); });

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const asked: string[] = [];
const say = (text: string, give: Give[], about?: string) => tell(rig, asked, text, give, about);
const starts = () => rig.w.log.filter((l) => l.startsWith('start ')).length;
const offs = () => rig.w.log.filter((l) => l.startsWith('off ')).length;
const DONE = '“Alpha” is already done, though, so I left it as is. If you’d like changes, tell me what they are and I’ll start a new task.';

async function finished() { rig = await Rig.make(2); const t = await rig.add('Prepare Alpha', 'Alpha'); await rig.until(rig.is('Alpha', 'done')); return t; }
async function working() { rig = await Rig.make(2); rig.w.speed = 0; const t = await rig.add('Prepare Alpha', 'Alpha'); await rig.until(rig.is('Alpha', 'working')); return t; }

test('Retry completed edits as new tasks using the original file', async () => {
  const old = await finished();
  const again = { key: 'a', title: 'Edit Alpha', short: 'Alpha', brief: '', text: 'In Alpha.docx, change the date to the 8th and leave the rest alone', files: [{ name: 'Alpha.docx', from: old.id }], after: [], makes: ['Alpha.docx'], gives: [], follows: '', until: '', budget: 0, rules: ['The date is the 8th'], computer: '', ask: '' };
  expect(await say('Change the date to the 8th', [{ changes: [change(old.id, 'hint', 'Change the date to the 8th')] }, { tasks: [again] }], old.id)).toBe('OK, I’ll get started.');
  expect(asked).toHaveLength(2);
  expect(asked[1]).toMatch(/is complete.*create a task.*“Alpha\.docx”/);
  await rig.until(rig.is('Edit Alpha', 'done'));
  expect(starts()).toBe(2);
  expect([...rig.w.machines.values()].map((m) => m.job?.order).find((o) => o?.id.startsWith(rig.task('Edit Alpha')!.id))?.previous?.files).toEqual(['Alpha.docx']);
});

test.each<Change>(['hint', 'retry'])('Explain unchanged work after one retry of %s', async (what) => {
  const old = await finished();
  expect(await say('Shorter', [{ changes: [change(old.id, 'hint', 'Shorter'), change(old.id, what, 'Shorter')] }], old.id)).toBe(`OK, I’ll get started. ${DONE}`);
  expect(asked).toHaveLength(2);
  await wait(100);
  expect([old.state, rig.b.state.tasks.length, starts()]).toEqual(['done', 1, 1]);
});

test.each<Change>(['cancel', 'first', 'assign'])('Report unchanged work after %s on completed tasks', async (what) => {
  const old = await finished();
  expect(await say('Change the schedule', [{ changes: [change(old.id, what, '', what === 'assign' ? 'Office 2' : '')] }])).toBe('OK, I’ll get started. “Alpha” is already done, though, so I left it as is.');
  expect([rig.task('Alpha')?.state, asked.length]).toEqual(['done', 2]);
});

test('Retry failed tasks with new instructions', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Failed job', 'Failed job');
  await rig.until(rig.is('Failed job', 'asking'));
  expect(t.question?.kind).toBe('failed');
  const before = starts();
  expect(await say('Try a different approach', [{ changes: [change(t.id, 'hint', 'different approach'), change(t.id, 'retry'), change(t.id, 'retry')] }])).toBe('OK, I’ll get started.');
  expect(asked).toHaveLength(1);
  await rig.until(() => starts() > before);
});

test('Reassign before the initial answer', async () => {
  rig = await Rig.make(2);
  const t = await rig.add('Ask me before preparing Alpha', 'Alpha');
  await rig.until(rig.is('Alpha', 'asking'));
  await rig.until(() => rig.b.state.computers.every((c) => !c.task));
  const second = rig.b.state.computers[1]!;
  expect(await say('Move Alpha to Office 2', [{ changes: [change(t.id, 'assign', '', 'Office 2')] }])).toBe('OK, I’ll get started.');
  await rig.b.call('answer', { task: t.id, text: 'Sam Lee' });
  await rig.until(rig.is('Alpha', 'done'));
  expect([t.computer, rig.w.machines.get(second.id)?.job?.order.id]).toEqual([second.id, `${t.id}-1`]);
});

test('Require cancellation before closing a busy computer', async () => {
  const t = await working();
  const pc = rig.b.state.computers.find((c) => c.id === t.computer)!;
  const off = { power: [{ computer: pc.name, do: 'shut_down' as const }] };
  expect(await say('Shut it down', [off])).toBe(`OK, I’ll get started. ${pc.name} is still working on “Alpha”, though, so I left it on. To shut it down now, cancel that task first.`);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toContain('cannot shut down');
  expect(await say('Shut it down', [off, {}])).toBe(`OK, I’ll get started. ${pc.name} is still working on “Alpha”, though, so I left it on. To shut it down now, cancel that task first.`);
  expect([pc.state, offs()]).toEqual(['on', 0]);
  expect(await say('Cancel it and shut it down', [{ ...off, changes: [change(t.id, 'cancel')] }])).toBe('OK, I’ll get started.');
  expect(asked).toHaveLength(1);
  await rig.until(() => pc.state === 'off');
});

test('Repeat review with notes received during inspection', async () => {
  rig = await Rig.make(1);
  rig.w.judge = 400;
  const reviews = () => rig.w.asked.filter((q) => q.tools[0]?.function.name === 'verdict').map((q) => JSON.stringify(q.messages[1]?.content).includes('Make it shorter'));
  const t = await rig.add('Prepare Alpha', 'Alpha');
  await rig.until(() => reviews().length === 1);
  expect(await say('Make it shorter', [{ changes: [change(t.id, 'hint', 'Make it shorter')] }])).toBe('OK, I’ll get started.');
  expect(t.state).toBe('working');
  await rig.until(rig.is('Alpha', 'done'));
  expect(reviews()).toEqual([false, true]);
});

const holiday = make('b', 'Holiday notice', 'Holiday notice.docx', 'Holiday notice');
const orders = () => [...rig.w.machines.values()].flatMap((m) => m.job ? [m.job.order] : []);
const none = (what: string) => `${what} “Alpha” is already done, though, so I left it as is. If you’d like changes, tell me what they are and I’ll start a new task.`;
const facts = () => JSON.parse(/Current state:\n([\s\S]*?)\n\nConversation/.exec(asked[0] ?? '')?.[1] ?? '{}') as { tasks: { id: string; name: string }[] };

test('Distinguish translation from editing the source', async () => {
  const old = await finished();
  const english = make('a', 'Translate into English', 'English Alpha.docx', 'Translate Alpha.docx into English and date it the 8th', [{ name: 'Alpha.docx', from: old.id }]);
  const words = 'OK, I’ll change the date to the 8th and translate it into English.';
  expect(await say('Change the date to the 8th and translate it into English', [{ say: words, changes: [change(old.id, 'hint', 'Change the date to the 8th')], tasks: [english] }], old.id)).toBe(none(words));
  expect(asked).toHaveLength(2);
  const both = [make('a', 'Change date', 'Alpha.docx', 'In Alpha.docx, change the date to the 8th and leave the rest alone', [{ name: 'Alpha.docx', from: old.id }]), { ...english, key: 'b', title: 'Then translate it into English', files: [{ name: 'Alpha.docx', from: 'a' }] }];
  expect(await say('Change the date to the 8th and translate it into English', [{ say: words, tasks: both }], old.id)).toBe(words);
  expect(asked).toHaveLength(1);
});

test('Translate the revised document instead of an older copy', async () => {
  const old = await finished();
  const list = (from: string) => [make('a', 'Change date', 'Alpha.docx', 'Make it the 8th', [{ name: 'Alpha.docx', from: old.id }]), make('b', 'Translate into English', 'English Alpha.docx', 'Translate into English, the 8th', [{ name: 'Alpha.docx', from }])];
  expect(await say('Change the date to the 8th and translate it into English', [{ tasks: list(old.id) }, { tasks: list('a') }], old.id)).toBe('OK, I’ll get started.');
  expect(asked).toHaveLength(2);
  expect(asked[1]).toContain('In files use the version from a');
  expect(rig.task('Translate into English')?.waitsFor?.task).toBe(rig.task('Change date')?.id);
});

test('Report skipped shutdown alongside other work', async () => {
  const t = await working(), pc = rig.b.state.computers.find((c) => c.id === t.computer)!;
  const words = `OK, I’ll shut down ${pc.name} and assign the holiday notice.`;
  expect(await say(`Shut down ${pc.name} and write a holiday notice`, [{ power: [{ computer: pc.name, do: 'shut_down' }], tasks: [holiday] }, { tasks: [holiday], say: words }]))
    .toBe(`${words} ${pc.name} is still working on “Alpha”, though, so I left it on. To shut it down now, cancel that task first.`);
  await wait(100);
  expect(offs()).toBe(0);
});

test('Respect withdrawn cancellations and report failed actions', async () => {
  rig = await Rig.make(2);
  const a = await rig.add('Prepare Alpha', 'Alpha');
  await rig.until(rig.is('Alpha', 'done'));
  rig.w.speed = 0;
  const b = await rig.add('Prepare Beta', 'Beta');
  await rig.until(rig.is('Beta', 'working'));
  expect(await say('Shorten Alpha and leave Beta alone', [{ changes: [change(a.id, 'hint', 'Shorter'), change(b.id, 'cancel')] }, { say: 'How many words should Alpha be? I’ll leave Beta as it is.' }])).toBe(none('How many words should Alpha be? I’ll leave Beta as it is.'));
  await wait(100);
  expect([b.state, rig.w.log.filter((l) => l.startsWith('stop'))]).toEqual(['working', []]);
});

async function changed(done: boolean) {
  const old = await finished();
  if (!done) rig.w.speed = 0;
  await say('Change the date to the 8th', [{ tasks: [make('a', 'Edit Alpha', 'Alpha.docx', 'Change the date to the 8th, leave the rest alone', [{ name: 'Alpha.docx', from: old.id }])] }], old.id);
  await rig.until(rig.is('Edit Alpha', done ? 'done' : 'working'));
  return { old, now: rig.task('Edit Alpha')! };
}

test('Point revisions at the latest result from an older card', async () => {
  const { old, now } = await changed(true);
  const again = make('a', 'Shorten the opening', 'Alpha.docx', 'Shorten the opening, leave the rest alone', [{ name: 'Alpha.docx', from: now.id }]);
  expect(await say('Shorter opening', [{ changes: [change(old.id, 'hint', 'Shorter opening')] }, { tasks: [again] }], old.id)).toBe('OK, I’ll get started.');
  expect(asked[0]).toContain(`The user is viewing task ${old.id}. Output “Alpha.docx” was edited again. Latest task: ${now.id}. Current state: “${STATE.done}”.`);
  expect(asked[1]).toContain(`from ${now.id} “Alpha.docx”`);
  expect(asked[1]).not.toContain(`from ${old.id}`);
  await rig.until(rig.is('Shorten the opening', 'done'));
  await say('Thanks', [{}], old.id);
  expect(asked[0]).toContain(`Latest task: ${rig.task('Shorten the opening')!.id}`);
});

test('Retry stale sources once and allow explicit originals', async () => {
  const { old, now } = await changed(true);
  const list = (from: string) => ({ tasks: [make('a', 'Shorten the opening', 'Alpha.docx', 'Shorten the opening', [{ name: 'Alpha.docx', from }])] });
  await say('Shorter opening', [list(old.id), list(now.id)], old.id);
  expect(asked).toHaveLength(2);
  expect(asked[1]).toContain(`In files use the version from ${now.id}`);
  await rig.until(rig.is('Shorten the opening', 'done'));
  await say('Go back to the first draft and shorten the opening', [list(old.id)], old.id);
  expect(asked).toHaveLength(2);
  expect(rig.b.state.tasks.filter((t) => t.title === 'Shorten the opening')).toHaveLength(2);
});

test('Update an active revision in place', async () => {
  const { old, now } = await changed(false);
  expect(await say('Shorter opening', [{ changes: [change(old.id, 'hint', 'Shorter opening')] }, { changes: [change(now.id, 'hint', 'Shorter opening')] }], old.id)).toBe('OK, I’ll get started.');
  expect(asked[0]).toContain(`${now.id}. Current state: “${STATE.working}”`);
  expect(asked[1]).toContain(`Instead of creating another task send a hint to ${now.id}`);
  expect(rig.b.state.tasks).toHaveLength(2);
  await say('Shorter ending', [{ tasks: [make('a', 'Shorten the ending', 'Alpha.docx', 'Shorten the ending', [{ name: 'Alpha.docx', from: old.id }])] }, { changes: [change(now.id, 'hint', 'Shorter ending')] }], old.id);
  expect(asked[1]).toContain('Instead of creating a');
});

const pc1 = 'Office 1';
const off1 = { power: [{ computer: pc1, do: 'shut_down' as const }] };

test('Allow shutdown when another computer can take the task', async () => {
  rig = await Rig.make(2);
  expect(await say('Write a holiday notice, then shut down Office 1', [{ tasks: [holiday], ...off1 }])).toBe('OK, I’ll get started.');
  await rig.until(rig.is('Holiday notice', 'done'));
  await rig.until(() => offs() === 1);
  rig.w.speed = 0;
  expect(await say('Write another copy, then shut down Office 2', [{ tasks: [{ ...holiday, title: 'Another copy', makes: ['Another copy.docx'] }], power: [{ computer: 'Office 2', do: 'shut_down' }] }])).toContain('Office 2 is needed for the task you just gave me, though, so I left it on');
});

test('Restart after shutdown for new assignments only', async () => {
  rig = await Rig.make(1);
  await rig.b.call('shutDown', { computer: rig.b.state.computers[0]!.id });
  expect(offs()).toBe(0);
  await say('Write a holiday notice', [{ tasks: [holiday] }]);
  await rig.until(rig.is('Holiday notice', 'done'));
  expect(offs()).toBe(1);
  rig.w.speed = 0;
  await rig.b.call('takeOver', { computer: rig.b.state.computers[0]!.id });
  await rig.add('Prepare Alpha on Office 1', 'Alpha');
  await rig.b.call('shutDown', { computer: rig.b.state.computers[0]!.id });
  await rig.until(() => offs() === 2);
  await wait(300);
  expect([rig.b.state.computers[0]!.state, rig.task('Alpha')?.state]).toEqual(['off', 'queued']);
}, 10000);

test('Keep original files through revision and delete them after acceptance', async () => {
  const old = await finished();
  const reviews = () => rig.w.asked.filter((q) => q.tools[0]?.function.name === 'verdict').map((q) => (q.messages[1]!.content as { text?: string }[]).map((p) => p.text ?? '').join('\n'));
  await say('Make it the 8th', [{ tasks: [make('a', 'Edit Alpha', 'Alpha.docx', 'Change the date to the 8th', [{ name: 'Alpha.docx', from: old.id }])] }], old.id);
  await rig.until(rig.is('Edit Alpha', 'done'));
  expect(reviews()[0]).not.toContain('Compare this earlier version');
  expect(reviews().at(-1)).toMatch(/Compare this earlier version[\s\S]*Alpha\.docx contents[\s\S]*Submitted files:/);
  expect(orders().some((o) => o.id.startsWith(rig.task('Edit Alpha')!.id))).toBe(true);
  expect(existsSync(join(rig.dir, 'data/tasks', rig.task('Edit Alpha')!.id, 'before'))).toBe(false);
  await rig.tell('Deduplicate the list of visiting clients', { files: [rig.file('Names.xlsx', 'Alex Sam Alex')] });
  await rig.until(rig.is('Remove duplicates', 'done'));
  expect(reviews().find((r) => r.includes('Remove duplicates from Names.xlsx'))).toMatch(/Compare this earlier version[\s\S]*Alex Sam Alex[\s\S]*Submitted files:/);
});

test('Continue review without unreadable originals', async () => {
  const old = await finished();
  const { read } = rig.hands;
  let tried = 0;
  rig.hands.read = (...a) => tried++ ? read(...a) : Promise.reject(new HandsError('cannot-read'));
  await say('Make it the 8th', [{ tasks: [make('a', 'Edit Alpha', 'Alpha.docx', 'Change the date to the 8th', [{ name: 'Alpha.docx', from: old.id }])] }], old.id);
  await rig.until(rig.is('Edit Alpha', 'done'));
  expect(tried).toBe(2);
  expect(JSON.stringify(rig.w.asked.at(-1)?.messages[1])).not.toContain('Compare this earlier version');
});

test('Account for manual edits during review', async () => {
  const old = await finished();
  rig.w.speed = 0;
  await say('Make it the 8th', [{ tasks: [make('a', 'Edit Alpha', 'Alpha.docx', 'Change the date to the 8th', [{ name: 'Alpha.docx', from: old.id }])] }], old.id);
  await rig.until(rig.is('Edit Alpha', 'working'));
  await rig.until(() => starts() === 2);
  const id = rig.task('Edit Alpha')!.computer!;
  expect(await rig.b.call('takeOver', { computer: id })).toEqual({ ok: true });
  expect(await rig.b.call('handBack', { computer: id })).toEqual({ ok: true });
  rig.w.speed = 15;
  await rig.until(rig.is('Edit Alpha', 'done'));
  expect(JSON.stringify(rig.w.asked.filter((q) => q.tools[0]?.function.name === 'verdict').at(-1)?.messages[1])).toContain('The user took over');
});

test('Keep selected, revised and open tasks beyond forty entries', async () => {
  const { old, now } = await changed(true);
  const list = (r: number) => Array.from({ length: 11 }, (_, k) => make(`k${k}`, `Task ${r}-${k}`, `Task ${r}-${k}.docx`, 'Write'));
  rig.w.speed = 1;
  for (let r = 0; r < 4; r++) { await say('Start a batch', [{ tasks: list(r) }]); await rig.until(() => rig.b.state.tasks.every((t) => t.state === 'done'), 20000); }
  rig.w.speed = 0;
  for (const n of ['Gamma', 'Delta', 'Epsilon']) await rig.add(`Prepare ${n}`, n);
  const last = rig.task('Epsilon')!;
  await rig.b.call('promote', { task: last.id });
  await say('Shorter opening', [{ tasks: [make('a', 'Shorten the opening', 'Alpha.docx', 'Shorten the opening', [{ name: 'Alpha.docx', from: now.id }])] }], old.id);
  expect(asked).toHaveLength(1);
  const ids = facts().tasks.map((t) => t.id);
  for (const id of [old.id, now.id, last.id]) expect(ids).toContain(id);
  expect(ids.length).toBeLessThan(rig.b.state.tasks.length);
}, 60000);

test('Mark partial files until work resumes', async () => {
  rig = await Rig.make(2);
  const t = await rig.add('Prepare Endless', 'Endless');
  await rig.until(rig.is('Endless', 'working'));
  expect(t.files[0]?.state).toBe('writing');
  await rig.until(rig.is('Endless', 'asking'));
  expect(t.files[0]?.state).toBe('unfinished');
  await rig.b.call('retry', { task: t.id });
  expect(t.files[0]?.state).toBe('fixing');
  const q = await rig.add('Prepare Contact question', 'Contact question');
  await rig.until(rig.is('Contact question', 'asking'));
  expect(q.files[0]?.state).toBe('unfinished');
  await rig.b.call('answer', { task: q.id, text: 'Chinese' });
  expect(q.files[0]?.state).toBe('writing');
});
