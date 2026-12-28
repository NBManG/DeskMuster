import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import type { Job } from '../../src/backend/hands/index.ts';
import { ADDED } from '../../src/backend/real/words.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
let orders: Job[];
afterEach(async () => { await rig.end(); });
async function make(count = 1, more: object = {}): Promise<void> {
  rig = await Rig.make(count, { supervise: false, ...more });
  orders = [];
  const start = rig.hands.start.bind(rig.hands);
  rig.hands.start = async (a, order) => { orders.push(structuredClone(order)); await start(a, order); };
}
const vm = (id = 'pc-1') => join(rig.dir, 'world', 'vm', id);
const work = (name = '', id?: string) => join(vm(id), 'work', name);
const read = (name: string, id?: string) => readFileSync(work(name, id), 'utf8');
const aside = (id?: string): Record<string, string> => { const old = join(vm(id), 'old'); return Object.fromEntries((existsSync(old) ? readdirSync(old) : []).flatMap((t) => readdirSync(join(old, t)).map((n) => { try { return [n, readFileSync(join(old, t, n), 'utf8')]; } catch { return [n, 'directory']; } }))); };
const tidied = () => rig.w.log.filter((l) => l.startsWith('tidy '));
const talk = () => rig.b.state.talk.filter((m) => m.from === 'boss').map((m) => m.text);
const does = async (text: string, title: string, more: { files?: ReturnType<Rig['file']>[] } = {}) => { await rig.tell(text, more); await rig.until(() => rig.task(title)?.state === 'done', 6000); };
const half = async () => {
  await rig.add('Save as you go', 'Save as you go');
  await rig.until(() => (rig.task('Save as you go')?.steps.filter((s) => s.state === 'done').length ?? 0) >= 2);
  const id = rig.task('Save as you go')?.id ?? '';
  await rig.b.call('cancel', { task: id });
  await rig.until(() => rig.b.state.cancelled?.[0]?.files.length === 1);
  return id;
};

test('Collect only new files from unrelated work', async () => {
  await make();
  await does('Draft A, save as “Alpha.docx”', 'Draft A');
  writeFileSync(work('Personal.txt'), 'Added by me');
  await does('Draft B, save as “Beta.docx”', 'Draft B');
  expect(readdirSync(work()).sort()).toEqual(['Alpha.docx', 'Beta.docx', 'Personal.txt']);
  expect(tidied()).toEqual([]);
  expect(rig.task('Draft B')?.files.map((f) => f.name)).toEqual(['Beta.docx']);
  expect(orders[1]?.text).toBe('Draft B, save as “Beta.docx”');
});

test('Preserve files between recurring rounds', async () => {
  await make();
  writeFileSync(work('Personal.txt'), 'Added by me');
  await rig.tell('Keep going: Run levels');
  await rig.until(() => orders.length >= 3);
  expect(read('Personal.txt')).toBe('Added by me');
  expect(tidied()).toEqual([]);
});

test('Move only conflicting files before attachment delivery', async () => {
  await make();
  writeFileSync(work('Roster.xlsx'), 'old');
  writeFileSync(work('Other.txt'), 'Other');
  await does('Review roster, save as “Summary.txt”', 'Review roster', { files: [rig.file('Roster.xlsx', 'new')] });
  expect(read('Roster.xlsx')).toBe('new');
  expect(aside()).toEqual({ 'Roster.xlsx': 'old' });
  expect(tidied()).toEqual(['tidy pc-1 Roster.xlsx']);
  expect(read('Other.txt')).toBe('Other');
  expect(rig.task('Review roster')?.files.map((f) => f.name)).toEqual(['Summary.txt']);
});

test('Move directories that collide with attachments', async () => {
  await make();
  mkdirSync(work('Roster.xlsx'));
  writeFileSync(work('Roster.xlsx/Inside.txt'), 'Inside');
  const files = rig.hands.files.bind(rig.hands);
  rig.hands.files = async (a) => (await files(a)).flatMap((f) => f.name === 'Roster.xlsx' && aside()['Roster.xlsx'] === undefined ? [{ ...f, name: 'Roster.xlsx/Inside.txt' }] : [f]);
  await does('Review roster, save as “Summary.txt”', 'Review roster', { files: [rig.file('Roster.xlsx', 'new')] });
  expect(read('Roster.xlsx')).toBe('new');
});

test('Reuse local user edits in place', async () => {
  await make();
  let edited = false;
  const files = rig.hands.files.bind(rig.hands);
  rig.hands.files = async (a) => { if (!edited && rig.b.state.tasks[0]?.state === 'done') { edited = true; writeFileSync(work('Draft.docx'), 'Draft edited by the user'); } return files(a); };
  await rig.tell('First write draft, save as “Draft.docx”, then translate, save as “Translation.docx”');
  await rig.until(() => rig.b.state.tasks.length === 2 && rig.b.state.tasks.every((t) => t.state === 'done'), 6000);
  expect(edited).toBe(true);
  expect(read('Draft.docx')).toBe('Draft edited by the user');
  expect(tidied()).toEqual([]);
  expect(orders[1]?.text).toContain('Earlier outputs are in the work folder: Draft.docx');
  expect(orders[1]?.text).not.toContain('before this task');
});

test('Move conflicting names before importing remote results', async () => {
  await make(2);
  rig.w.speed = 60;
  await rig.tell('First write draft, save as “Draft.docx”, then translate, save as “Translation.docx”');
  await rig.until(() => rig.task('write draft')?.state === 'working');
  const first = rig.task('write draft')?.computer ?? '', other = first === 'pc-1' ? 'pc-2' : 'pc-1';
  writeFileSync(work('Draft.docx', other), 'Earlier unrelated draft');
  await rig.b.call('assign', { task: rig.task('translate')?.id ?? '', computer: other });
  await rig.until(() => rig.b.state.tasks.every((t) => t.state === 'done'), 6000);
  expect(rig.task('translate')?.computer).toBe(other);
  expect(aside(other)).toEqual({ 'Draft.docx': 'Earlier unrelated draft' });
  expect(read('Draft.docx', other)).toContain('Draft.docx contents');
});

test('Move and identify only the previous cancelled output on retry', async () => {
  await make();
  writeFileSync(work('Personal.txt'), 'Added by me');
  const id = await half();
  writeFileSync(work('Later.txt'), 'Added after cancellation');
  await rig.b.call('retry', { task: id });
  await rig.until(() => orders.length === 2);
  expect(aside()).toEqual({ 'Draft.docx': 'Draft' });
  expect([read('Personal.txt'), read('Later.txt')]).toEqual(['Added by me', 'Added after cancellation']);
  expect(orders[1]?.text.split(ADDED)[1]).toContain('Files from the previous attempt (“Draft.docx”) are in');
  expect(talk().filter((t) => t.includes('I’ll retry'))).toEqual(['I’ll retry “Save as you go” after checking what’s already been done. I moved “Draft.docx” to the Previous work folder on that computer.']);
});

test('Remember previous outputs after restart', async () => {
  await make();
  const id = await half();
  await rig.crash();
  rig.open();
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  await rig.b.call('retry', { task: id });
  await rig.until(() => aside()['Draft.docx'] === 'Draft');
  await rig.until(() => talk().at(-1)?.includes('Previous work') === true);
});

test('Move files from failed tasks and preserve later additions', async () => {
  await make();
  const files = rig.hands.files.bind(rig.hands);
  let listed = 0;
  rig.hands.files = async (a) => { const got = await files(a); listed += 1; return got; };
  await rig.add('Save as you go', 'Save as you go');
  await rig.until(() => existsSync(work('Draft.docx')));
  const before = listed;
  const job = [...rig.w.machines.values()][0]?.job;
  if (job) job.deeds.splice(job.step + 1, 99, { text: 'Stuck', fails: { why: 'stuck', detail: 'Cannot continue.' } });
  await rig.until(rig.is('Save as you go', 'asking'));
  await rig.until(() => listed > before);
  await new Promise((ok) => setTimeout(ok, 30));
  writeFileSync(work('Later.txt'), 'User file');
  await rig.b.call('retry', { task: rig.task('Save as you go')?.id ?? '' });
  await rig.until(() => orders.length === 2);
  expect(aside()).toEqual({ 'Draft.docx': 'Draft' });
  expect(read('Later.txt')).toBe('User file');
});

test('Keep files replaced by users or other tasks', async () => {
  await make();
  const id = await half();
  writeFileSync(work('Draft.docx'), 'Replacement');
  await rig.b.call('retry', { task: id });
  await rig.until(() => orders.length === 2);
  expect(tidied()).toEqual([]);
  expect(read('Draft.docx')).toBe('Replacement');
});

test('Preserve renamed user files on retry', async () => {
  await make();
  writeFileSync(work('Before.txt'), 'Personal');
  await rig.add('Save as you go', 'Save as you go');
  await rig.until(() => existsSync(work('Draft.docx')));
  const { renameSync } = await import('node:fs');
  renameSync(work('Before.txt'), work('After.txt'));
  const id = rig.task('Save as you go')?.id ?? '';
  await rig.b.call('cancel', { task: id });
  await rig.until(() => (rig.b.state.cancelled?.[0]?.files.length ?? 0) > 0);
  await rig.b.call('retry', { task: id });
  await rig.until(() => orders.length === 2);
  expect(aside()).toEqual({ 'Draft.docx': 'Draft' });
  expect(read('After.txt')).toBe('Personal');
});

test('Deliver attachments after legacy cleanup', async () => {
  await make();
  rig.w.oldTidy = true;
  writeFileSync(work('Roster.xlsx'), 'old');
  writeFileSync(work('Other.txt'), 'Other');
  await does('Review roster, save as “Summary.txt”', 'Review roster', { files: [rig.file('Roster.xlsx', 'new')] });
  expect(read('Roster.xlsx')).toBe('new');
  expect(aside()).toEqual({ 'Roster.xlsx': 'old', 'Other.txt': 'Other' });
});

const said = 'Count 1 to 20, save as “Count1.txt”';
const twice = async (text: string, between: () => void = () => {}) => {
  await rig.tell(text);
  await rig.until(() => rig.b.state.tasks[0]?.state === 'done');
  between();
  await rig.tell(text);
  await rig.until(() => rig.b.state.tasks.length === 2 && rig.b.state.tasks.every((t) => t.state === 'done'), 6000);
  const [own, more = ''] = orders[1]?.text.split(ADDED) ?? [];
  expect(own?.trim()).toBe(text);
  return more;
};

test('Retry identical requests without prompting', async () => {
  await make();
  let first = 0;
  const more = await twice(said, () => { writeFileSync(work('unrelated.txt'), 'Other'); first = statSync(work('Count1.txt')).mtimeMs; });
  expect(orders[0]?.text).toBe(said);
  expect(tidied()).toEqual(['tidy pc-1 Count1.txt']);
  expect(aside()).toEqual({ 'Count1.txt': 'Count1.txt contents' });
  expect(statSync(work('Count1.txt')).mtimeMs).toBeGreaterThan(first);
  expect(read('unrelated.txt')).toBe('Other');
  expect(more).toContain('Files from the previous attempt (“Count1.txt”) are in the previous work folder. Start a fresh copy.');
  expect(more).not.toMatch(/ask the user|ask_user|unrelated/);
  expect(talk().filter((t) => t.includes('Previous work'))).toEqual([expect.stringMatching(/I’ve restarted .* and moved “Count1\.txt” to the Previous work folder on that computer\.$/)]);
  expect(rig.b.state.tasks.map((t) => t.files.map((f) => f.name))).toEqual([['Count1.txt'], ['Count1.txt']]);
});

test('Apply repeated edits to the original list', async () => {
  await make();
  writeFileSync(work('List.txt'), 'Original\n');
  const start = rig.hands.start;
  rig.hands.start = async (a, order) => { await start(a, order); appendFileSync(work('List.txt'), 'One row\n'); };
  await twice('Add a row to the list');
  expect(tidied()).toEqual([]);
  expect(read('List.txt')).toBe('Original\nOne row\nOne row\n');
});

test('Ask before replacing modified results on repeated requests', async () => {
  await make();
  const more = await twice(said, () => { writeFileSync(work('Count1.txt'), 'Edited by user'); });
  expect(tidied()).toEqual([]);
  expect(more).toContain('The work folder already contained “Count1.txt” before this task');
  expect(more).toMatch(/start fresh[\s\S]*ask_user once/);
});

const water = 'Write a water outage notice in 50 characters or less, including punctuation. The water will be off for one hour on Friday at 2 PM.';
test.each([
  ['no filename', water, 'If no name was specified, choose a unique filename without asking'],
  ['named and approved', water + ' Save as Notice.docx.', 'If approved, write directly without rm, mv or cp'],
  ['named and declined', water + ' Save as Notice.docx.', 'Otherwise keep the original and finish under a new name'],
])('Explain how to handle %s on a name collision', async (_, text, rule) => {
  await make();
  writeFileSync(work('Notice.docx'), 'Old notice');
  await rig.tell(text);
  await rig.until(() => orders.length === 1);
  const [original, more] = orders[0]!.text.split(ADDED);
  expect(original?.trim()).toBe(text);
  expect(more).toContain(rule);
  expect(more).toContain('Never submit an old file');
  expect(more).toContain('Only when a requested name conflicts, use ask_user once for permission to overwrite');
  expect(read('Notice.docx')).toBe('Old notice');
});

test('Flag names mentioned in different requests without moving files', async () => {
  await make();
  await does(said, 'Count 1 to 20');
  await rig.tell('Count 21 to 40, save as “Count1.txt”');
  await rig.until(() => orders.length === 2);
  expect(tidied()).toEqual([]);
  expect(orders[1]?.text).toMatch(/already contained “Count1.txt”[\s\S]*ask_user once/);
});

test('Start fresh for repeated named requests despite a follow-up plan', async () => {
  await make();
  const more = await twice('Continue Count: Count again, save as “Count1.txt”');
  expect(aside()).toEqual({ 'Count1.txt': 'Count1.txt contents' });
  expect(more).toContain('Start a fresh copy');
  expect(more).not.toMatch(/on this computer. Inspect the current screen|Earlier outputs|Never repeat|ask the user/);
});

test('Continue repeated unnamed requests in place', async () => {
  await make();
  const start = rig.hands.start;
  rig.hands.start = async (a, order) => { await start(a, order); writeFileSync(work(`Chapter ${orders.length}.txt`), 'Finished'); };
  const more = await twice('Continue Book: Book chapter');
  expect(tidied()).toEqual([]);
  expect(more).toContain('on this computer. Inspect the current screen');
  expect(readdirSync(work()).sort()).toEqual(['Chapter 1.txt', 'Chapter 2.txt']);
});

test('Clear previous files before supervised tasks', async () => {
  await make(1, { supervise: true });
  writeFileSync(work('Earlier.txt'), 'Earlier');
  await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => orders.length === 1);
  expect(tidied()).toEqual(['tidy pc-1 all']);
  expect(aside()).toEqual({ 'Earlier.txt': 'Earlier' });
});
