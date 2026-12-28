import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { await rig?.end(); });
const texts = () => rig.b.state.talk.map((m) => m.text);

test('Complete dependent work with parallel tasks, answers, revisions and export', async () => {
  rig = await Rig.make(2);
  await rig.tell('Prepare for 20 visiting clients using the attachment.', { files: [rig.file('Clients.xlsx')] });
  await rig.until(rig.is('restaurant', 'queued'));
  expect(rig.task('Supply list')?.waitsFor?.name).toBe('Remove duplicates');
  await rig.until(rig.is('restaurant', 'asking'));
  expect(rig.task('restaurant')?.question?.text).toContain('$500 deposit');
  const food = rig.task('restaurant'), buy = rig.task('Supply list');
  expect(new Set([food?.computer, buy?.computer]).size).toBe(2);
  await rig.b.call('answer', { task: food?.id ?? '', text: 'Include it' });
  await rig.until(() => rig.b.state.tasks.every((t) => t.state === 'done'));
  expect(rig.b.state.headline?.text).toBe('All 3 tasks are done. I checked every one.');
  expect(texts()).toContain('I checked “Supply list” and sent it back. The list is short two gifts.');
  const done = rig.task('Supply list');
  expect(done?.steps.map((s) => s.state)).toContain('sent-back');
  expect(done?.result?.preview && existsSync(join(rig.b.media, done.result.preview))).toBe(true);
  const out = join(rig.dir, 'out');
  mkdirSync(out);
  expect(await rig.b.save(rig.b.state.tasks.flatMap((t) => t.files.slice(0, 1).map((f) => f.id)), out)).toEqual({ ok: true });
  expect(readdirSync(out).sort()).toEqual(['Clients.xlsx', 'Supplies.xlsx', 'Restaurants.docx'].sort());
  expect(readFileSync(join(out, 'Supplies.xlsx'), 'utf8')).toContain('Gifts 22 65 1430');
  expect((await rig.b.open(done?.files[0]?.id ?? '')).ok).toBe(true);
});

test('Distinguish chat from computer creation', async () => {
  rig = await Rig.make();
  await rig.key();
  await rig.until(() => rig.b.state.memory.total > 0);
  await rig.tell('Thanks');
  await rig.until(() => rig.b.state.headline?.text === 'You’re welcome.');
  expect(rig.b.state.tasks).toEqual([]);
  await rig.tell('Create two office computers');
  await rig.until(() => rig.b.state.computers.length === 2 && rig.b.state.computers.every((c) => c.state === 'on'));
  expect(rig.b.state.computers.map((c) => c.name)).toEqual(['Office 1', 'Office 2']);
});

test('Resume pending requests after key setup', async () => {
  rig = await Rig.make();
  await rig.tell('Thanks');
  expect(rig.b.state.trouble).toEqual({ kind: 'key', provider: 'openrouter' });
  await rig.key();
  await rig.until(() => rig.b.state.headline?.text === 'You’re welcome.');
  expect(rig.b.state.trouble).toBeNull();
});
