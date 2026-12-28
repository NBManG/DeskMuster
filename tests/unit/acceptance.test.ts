import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { RealBackend } from '../../src/backend/real/real.ts';
import { hooked, type Rule } from '../acceptance/hooks.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { await rig?.end(); });
const notes: Record<string, unknown>[] = [];
async function make(rules: (dir: string) => Rule[]): Promise<void> {
  notes.length = 0;
  rig = await Rig.make();
  await rig.b.close('signal');
  const parts = fakeParts(rig.w.url);
  rig.b = new RealBackend({ data: join(rig.dir, 'data'), ...parts, supervise: true, pace: 20, hands: hooked(parts.hands, rules(rig.dir), (row) => notes.push(row)) });
  rig.b.run();
  await rig.key();
  await rig.until(() => rig.b.state.memory.total > 0);
  await rig.b.call('createComputers', { name: 'Office 1', flag: 'teal', count: 1, spec: { cores: 2, memory: 4, disk: 40, apps: [] }, image: null });
  await rig.until(() => rig.b.state.computers.every((c) => c.state === 'on'));
}

test('Return a bad fixture for correction in the guest', async () => {
  await make((dir) => { writeFileSync(join(dir, 'x.docx'), 'Gifts 20 65 1300'); return [{ when: 'Draft C', made: { 'Draft C.docx': join(dir, 'x.docx') } }]; });
  const t = await rig.add('Prepare Draft C', 'Draft C');
  await rig.until(rig.is('Draft C', 'done'));
  expect(rig.w.log.filter((l) => l.startsWith('start '))).toEqual([`start ${t.id}-2 pc-1`]);
  expect(rig.b.state.talk.some((m) => m.text.includes('The list is short two gifts'))).toBe(true);
  expect(notes.filter((r) => r.when)).toMatchObject([{ job: `${t.id}-1`, made: {} }]);
  await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(rig.is('Draft A', 'done'));
});
test('Detect a changed assignment against the original request', async () => {
  await make(() => [{ when: 'Draft B', other: 'Off topic' }]);
  rig.w.speed = 40;
  await rig.b.close('signal');
  const parts = fakeParts(rig.w.url);
  rig.b = new RealBackend({ data: join(rig.dir, 'data'), ...parts, supervise: true, pace: 2000, hands: hooked(parts.hands, [{ when: 'Draft B', other: 'Off topic' }], (row) => notes.push(row)) });
  rig.b.run();
  const t = await rig.add('Prepare Draft B', 'Draft B');
  await rig.until(() => rig.w.log.some((l) => l.startsWith(`hint ${t.id}-1`)));
  expect(notes).toMatchObject([{ job: `${t.id}-1`, other: 'Off topic' }]);
  expect(notes[0]?.boss).toContain('Draft B');
});
test('Record initial and review reads, timings and screenshots', async () => {
  await make(() => []);
  await rig.b.close('signal');
  const parts = fakeParts(rig.w.url), keep = join(rig.dir, 'reads');
  rig.b = new RealBackend({ data: join(rig.dir, 'data'), ...parts, supervise: true, pace: 20, hands: hooked(parts.hands, [], (row) => notes.push(row), keep) });
  rig.b.run();
  await rig.add('Write a Word notice. Save it as “Field Trip”: Meet at the east gate. Bring water.', 'Field Trip');
  await rig.until(rig.is('Field Trip', 'done'));
  notes.length = 0;
  const t = await rig.add('In “Field Trip”, change the meeting point from “the east gate” to “the south gate”. Leave the rest unchanged.', 'Edit Field Trip');
  await rig.until(rig.is('Edit Field Trip', 'done'));
  const reads = notes.filter((r) => r.read === 'Field Trip.docx');
  expect(reads.map((r) => r.into)).toEqual([`tasks/${t.id}/before/0`, `tasks/${t.id}/${t.id}-1-read/0`]);
  expect(reads.map((r) => r.text)).toEqual(['Field Trip\nMeet at the east gate.\nBring water.', 'Field Trip\nMeet at the south gate.\nBring water.']);
  expect(reads.every((r) => typeof r.seconds === 'number' && r.pictures === 1 && existsSync(join(keep, String(r.n), '1.png')))).toBe(true);
});
test('Reject invalid rules on load', () => {
  expect(() => hooked({} as never, [{ when: 'Alpha' }], () => {})).toThrow();
  expect(() => hooked({} as never, [{ when: 'Alpha', made: { 'a.docx': '/missing-file' } }], () => {})).toThrow();
});
