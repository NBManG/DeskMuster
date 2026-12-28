import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { Store } from '../../src/backend/real/store.ts';
import { setupEn as setup } from '../../src/text/setup-en.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); await rig?.end(); });

const spec = { cores: 2, memory: 3, disk: 40, apps: [] };
async function prepare(other = 0) {
  rig = await Rig.make(other);
  await rig.until(() => rig.b.state.memory.total > 0);
  rig.w.users = ['office', 'worker'];
  const f = rig.file('System.img', 'disk');
  const image = { file: { id: f.id, name: f.name, folder: '', size: 4 } };
  expect((await rig.b.call('createComputers', { name: 'Design', count: 1, flag: 'teal', spec, image })).ok).toBe(true);
  const pc = rig.b.state.computers.find((c) => c.own)!;
  const task = pc.task!;
  await rig.until(() => rig.b.state.tasks.some((t) => t.id === task && t.state === 'asking'));
  return { pc, task };
}

for (const shut of [false, true]) test(`Preserve delivered computers after write failure with shutdown ${shut}`, async () => {
  const { pc, task } = await prepare();
  const save = vi.spyOn(Store.prototype, 'save').mockImplementation(() => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); });
  await rig.b.call('answer', { task, text: 'office' });
  await rig.until(() => pc.state === 'on');
  expect((await rig.b.call('takeOver', { computer: pc.id })).ok).toBe(true);
  const file = join(rig.w.machines.get(pc.id)!.keep, 'New document');
  writeFileSync(file, 'contents');
  if (shut) { await rig.b.call('shutDown', { computer: pc.id }); await rig.until(() => pc.state === 'off'); }
  await rig.crash();
  save.mockRestore();
  rig.open();
  await rig.until(() => rig.w.log.includes('remove ' + pc.id) || rig.b.state.computers.some((c) => c.id === pc.id && c.state === 'on'));
  expect(existsSync(file)).toBe(true);
  expect(rig.b.state.computers.find((c) => c.id === pc.id)?.state).toBe('on');
  expect(rig.b.state.tasks.some((t) => t.kind === 'setup')).toBe(false);
});

test('Recover keeper verification after a lost reply', async () => {
  const { pc, task } = await prepare();
  let leaving: Promise<void> | undefined;
  rig.w.onImported = () => { leaving = rig.b.close('quit'); };
  await rig.b.call('answer', { task, text: 'office' });
  await rig.until(() => !!leaving);
  await leaving;
  rig.open();
  await rig.until(() => rig.b.state.memory.total > 0);
  expect(rig.b.state.computers.map((c) => c.id)).toContain(pc.id);
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  expect(rig.b.state.tasks.some((t) => t.kind === 'setup')).toBe(false);
  expect(rig.w.log.filter((x) => x.startsWith('create '))).toHaveLength(1);
});

test('Keep pinned work on its assigned computer after setup failure', async () => {
  const { pc, task } = await prepare(1);
  await rig.tell('Prepare Draft A', { to: pc.id });
  await rig.until(rig.is('Draft A', 'queued'));
  const t = rig.task('Draft A')!;
  expect(t.computer).toBe(pc.id);
  rig.w.speed = 0;
  rig.w.failBoot.add(pc.id);
  await rig.b.call('answer', { task, text: 'office' });
  await rig.until(() => !rig.w.machines.has(pc.id));
  await rig.until(() => !rig.b.state.computers.some(c => c.id === pc.id));
  await rig.b.call('setSettings', { theme: 'dark' });
  expect(t.state).toBe('asking');
  expect(t.question?.options).toEqual(['Office 1']);
  expect(rig.w.log.filter((x) => x.startsWith('start '))).toEqual([]);
  await rig.crash();
  rig.open();
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  expect((await rig.b.call('answer', { task: t.id, text: 'example' })).ok).toBe(false);
  expect((await rig.b.call('answer', { task: t.id, text: 'Office 1' })).ok).toBe(true);
  await rig.until(rig.is('Draft A', 'working'));
  expect(rig.task('Draft A')?.computer).toBe(rig.b.state.computers[0]!.id);
});

test('Count installer memory once', async () => {
  await prepare();
  rig.w.total = 40;
  rig.w.others = 33;
  await rig.until(() => rig.b.state.memory.total === 40);
  expect(await rig.b.call('createComputers', { name: 'Office', count: 1, flag: 'teal', spec, image: null })).toEqual({ ok: true });
});

test('Explain remaining downloads and verification after copying', () => {
  expect(setup.moving).not.toContain('see the screen after copying');
});

test.each([true, false])('Keep verified computers after cancellation with notification %s', async (notify) => {
  const { pc, task } = await prepare();
  let cancel: Promise<unknown> | undefined;
  rig.w.onImported = () => { cancel = rig.b.call('cancel', { task }); if (!notify) return false; };
  await rig.b.call('answer', { task, text: 'office' });
  await rig.until(() => !!cancel);
  await cancel;
  expect(pc.state).toBe('on');
  expect(rig.b.state.computers).toContain(pc);
  expect(rig.b.state.tasks.some((t) => t.id === task)).toBe(false);
  expect(rig.b.state.talk.filter((m) => m.text === setup.ready(pc.name))).toHaveLength(1);
  await rig.crash();
  rig.open();
  await rig.until(() => rig.b.state.memory.total > 0);
  expect(rig.b.state.computers.map((c) => c.id)).toEqual([pc.id]);
  expect(rig.w.machines.has(pc.id)).toBe(true);
  expect((await rig.b.call('remove', { computer: pc.id })).ok).toBe(true);
  await rig.until(() => !rig.w.machines.has(pc.id));
});

test('Retain uncertain deletions for retry', async () => {
  const { pc, task } = await prepare();
  rig.w.failRemove = true;
  await rig.b.call('cancel', { task });
  expect(rig.b.state.computers).toContain(pc);
  expect(rig.b.state.talk.at(-1)?.text).toBe(setup.cleanup(pc.name));
  rig.w.failRemove = false;
  await rig.b.call('cancel', { task });
  expect(rig.b.state.computers).toEqual([]);
  expect(rig.w.machines.has(pc.id)).toBe(false);
});

test('Recover custom computers after task store corruption', async () => {
  const { pc, task } = await prepare();
  await rig.b.call('answer', { task, text: 'office' });
  await rig.until(() => pc.state === 'on');
  await rig.crash();
  writeFileSync(join(rig.dir, 'data', 'deskmuster.db'), 'bad database');
  rig.open();
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  expect(rig.b.state.computers[0]).toMatchObject({ id: pc.id, own: true, spec });
  await rig.b.call('shutDown', { computer: pc.id });
  await rig.until(() => rig.w.machines.get(pc.id)?.state === 'off');
  await rig.b.call('start', { computer: pc.id });
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  expect(rig.w.log.filter(x => x.startsWith('create '))).toEqual(['create ' + pc.id]);
});

test.each(['sufficient', 'insufficient', 'timeout', 'cancel'])('Measure memory after keeper connection for %s', async how => {
  rig = await Rig.make();
  await rig.crash();
  const { machines } = fakeParts(rig.w.url), connect = machines.connect.bind(machines);
  const ready = Promise.withResolvers<void>();
  machines.connect = async to => { await ready.promise; return connect(to); };
  rig.more = { machines };
  rig.open();
  const f = rig.file('Custom.img', 'disk');
  const image = { file: { id: f.id, name: f.name, folder: '', size: 4 } };
  const args = { name: 'Design', count: 1, flag: 'teal' as const, spec, image };
  if (how === 'insufficient') {
    rig.w.others = rig.w.total - 1;
    expect(await rig.b.call('createComputers', args)).toEqual({ ok: false, why: 'no-memory' });
    expect(rig.b.state.computers).toEqual([]);
    rig.w.others = 9;
  }
  expect(await rig.b.call('createComputers', args)).toEqual({ ok: true });
  if (how === 'insufficient') rig.w.others = rig.w.total - 1;
  const pc = rig.b.state.computers[0]!;
  if (how === 'timeout') vi.spyOn(machines, 'memory').mockRejectedValueOnce(new Error('timeout')).mockRejectedValueOnce(new Error('timeout'));
  const cancel = how === 'cancel' && rig.b.call('cancel', { task: pc.task! });
  ready.resolve();
  await cancel;
  await rig.until(() => rig.b.state.memory.total > 0);
  if (how === 'sufficient') {
    await rig.until(() => pc.state === 'on' || pc.state === 'failed');
    expect(pc.state).toBe('on');
    expect(rig.w.machines.get(pc.id)?.imported).toBe(true);
  } else {
    await rig.until(() => pc.state === 'off' || !rig.b.state.computers.length);
    expect(rig.b.state.computers).toEqual([]);
    expect(rig.w.log.filter(x => x.startsWith('create '))).toEqual([]);
    if (how === 'insufficient') expect(rig.b.state.tasks[0]?.question?.text).toContain('memory');
    if (how === 'timeout') expect(rig.b.state.tasks[0]?.question?.text).toContain('check how much memory');
  }
});

test('Remove incomplete custom computers after store corruption', async () => {
  const { pc } = await prepare();
  await rig.crash();
  writeFileSync(join(rig.dir, 'data', 'deskmuster.db'), 'bad database');
  rig.open();
  await rig.until(() => rig.b.state.memory.total > 0 && !rig.w.machines.has(pc.id));
  await rig.until(() => !rig.b.state.computers.length);
  expect(rig.w.log.some(x => x.startsWith('boot '))).toBe(false);
});
