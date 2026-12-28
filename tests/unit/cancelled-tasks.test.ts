import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test } from 'vitest';
import type { Task } from '../../src/contract/index.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { await rig.end(); });
const off = (title: string): Task | undefined => rig.b.state.cancelled?.find((t) => t.title.includes(title));
const cancel = (title: string) => rig.b.call('cancel', { task: rig.task(title)?.id ?? '' });
const plain = { supervise: false };

test('Preserve cancelled steps, frames and files across restart', async () => {
  rig = await Rig.make(1, plain);
  await rig.add('Save as you go', 'Save as you go');
  await rig.until(() => rig.task('Save as you go')?.steps.filter((s) => s.state === 'done').length === 2);
  rig.w.speed = 0;
  expect(await cancel('Save as you go')).toEqual({ ok: true });
  expect(rig.b.state.tasks).toEqual([]);
  expect(off('Save as you go')?.state).toBe('cancelled');
  await rig.until(() => off('Save as you go')?.files.length === 1);
  const t = off('Save as you go');
  expect(t?.steps.map((s) => s.state).slice(0, 2)).toEqual(['done', 'done']);
  expect(t?.steps.some((s) => s.state === 'doing')).toBe(true);
  expect(t?.files[0]?.name).toBe('Draft.docx');
  expect(existsSync(join(rig.dir, 'data', 'tasks', t?.id ?? '', 'Draft.docx'))).toBe(true);
  expect(existsSync(join(rig.dir, 'data', 'media', t?.result?.screen ?? 'missing'))).toBe(true);
  expect(await rig.b.open(t?.files[0]?.id ?? '')).toMatchObject({ ok: true });
  await rig.crash();
  rig.open();
  expect(off('Save as you go')).toEqual(t);
});

test('Retry from the original location', async () => {
  rig = await Rig.make(1, plain);
  await rig.add('Long draft', 'Long draft');
  await rig.until(() => (rig.task('Long draft')?.steps.length ?? 0) > 3);
  await cancel('Long draft');
  const id = off('Long draft')?.id ?? '';
  expect(await rig.b.call('retry', { task: id })).toEqual({ ok: true });
  expect(rig.b.state.cancelled).toEqual([]);
  expect(rig.b.state.tasks.map((t) => t.id)).toEqual([id]);
  await rig.until(rig.is('Long draft', 'done'), 6000);
  expect(rig.w.log.filter((l) => l.startsWith(`start ${id}`)).length).toBe(2);
});

test('Keep early cancellations and wait for frame capture', async () => {
  rig = await Rig.make(1, plain);
  rig.w.speed = 60;
  await rig.add('Save as you go', 'Save as you go');
  await rig.until(() => (rig.task('Save as you go')?.steps.filter((s) => s.state === 'done').length ?? 0) >= 2);
  await rig.add('Draft B, save as “Beta.docx”', 'Draft B');
  await rig.add('Draft C, save as “Gamma.docx”', 'Draft C');
  await cancel('Draft C');
  expect(off('Draft C')).toMatchObject({ state: 'cancelled', steps: [], files: [] });
  await cancel('Save as you go');
  await rig.until(rig.is('Draft B', 'done'), 6000);
  expect(off('Save as you go')?.files.map((f) => f.name)).toEqual(['Draft.docx']);
  const { log } = rig.w, second = rig.task('Draft B')?.id ?? '';
  expect(log.findIndex((l) => l.startsWith('shot'))).toBeLessThan(log.findIndex((l) => l.startsWith(`start ${second}`)));
});

test('Skip capture during user control', async () => {
  rig = await Rig.make(1, plain);
  await rig.add('Long draft', 'Long draft');
  await rig.until(() => (rig.task('Long draft')?.steps.length ?? 0) > 3);
  await rig.b.call('takeOver', { computer: 'pc-1' });
  await cancel('Long draft');
  await new Promise((ok) => setTimeout(ok, 200));
  expect(rig.w.log.some((l) => l.startsWith('shot'))).toBe(false);
  expect(off('Long draft')?.result?.screen).toBeUndefined();
});

test('Read older records without cancellation data', async () => {
  rig = await Rig.make(1, plain);
  await rig.add('Draft A, save as “Alpha.docx”', 'Draft A');
  await rig.until(rig.is('Draft A', 'done'));
  await rig.crash();
  const db = new DatabaseSync(join(rig.dir, 'data', 'deskmuster.db'));
  expect(db.prepare("SELECT count(*) AS n FROM item WHERE key LIKE 'gone%'").get()).toEqual({ n: 0 });
  db.close();
  rig.open();
  expect(rig.b.state.cancelled).toEqual([]);
  expect(rig.task('Draft A')?.state).toBe('done');
});

test('Dispatch after reboot despite a stalled cancellation capture', async () => {
  rig = await Rig.make(1, plain);
  const { hands } = rig;
  await rig.add('Long draft', 'Long draft');
  await rig.until(() => (rig.task('Long draft')?.steps.length ?? 0) > 3);
  const files = hands.everywhere.bind(hands);
  let asked = false;
  hands.everywhere = (a) => { if (asked) return files(a); asked = true; return new Promise(() => {}); };
  await cancel('Long draft');
  await rig.until(() => asked);
  await rig.b.call('shutDown', { computer: 'pc-1' });
  await rig.until(() => rig.w.log.includes('off pc-1'));
  await rig.b.call('start', { computer: 'pc-1' });
  await rig.add('Draft B, save as “Beta.docx”', 'Draft B');
  await rig.until(rig.is('Draft B', 'working'), 700);
});
