import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { MachineError } from '../../src/backend/machines/index.ts';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { labels } from './zh/labels.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
beforeEach(async () => { rig = await Rig.make(); await rig.until(() => rig.b.state.memory.total > 0); });
afterEach(async () => rig.end());
const folder = 'untrusted-folder-from-client';
const create = (count = 1) => {
  const f = rig.file('system.img', 'disk');
  return rig.b.call('createComputers', { name: 'Design', count, flag: 'teal', spec: { cores: 2, memory: 3, disk: 40, apps: [] },
    image: { file: { id: f.id, name: f.name, folder, size: 4 } } });
};
const pc = () => rig.b.state.computers[0]!;
const preparing = () => rig.b.state.tasks.find((t) => t.kind === 'setup');
const clean = () => {
  expect([...rig.w.secrets.keys()].filter((key) => key.startsWith('own/'))).toEqual([]);
  expect(JSON.stringify([rig.b.state, rig.w.log, rig.w.asked])).not.toContain(folder);
  for (const f of readdirSync(join(rig.dir, 'data'), { recursive: true, withFileTypes: true })) {
    if (f.isFile()) expect(readFileSync(join(f.parentPath, f.name)).includes(folder)).toBe(false);
  }
  expect(readFileSync(join(rig.dir, 'system.img'), 'utf8')).toBe('disk');
};

test('Prepare, use, reopen and delete a custom computer', async () => {
  await rig.key();
  const lines = new Set<string>();
  rig.b.onUpdate = () => { if (preparing()) lines.add(preparing()!.line); };
  expect(await create()).toEqual({ ok: true });
  expect(pc().own).toBe(true);
  const id = pc().id;
  expect(preparing()?.state).toBe('working');
  await rig.tell('Prepare Draft A', { to: id });
  await rig.until(rig.is('Draft A', 'done'));
  expect(lines).toContain('Downloading components, 120 MB of 324 MB');
  expect(preparing()).toBeUndefined();
  expect(await rig.b.save([rig.task('Draft A')!.files[0]!.id], rig.dir)).toEqual({ ok: true });
  expect(await rig.b.call('takeOver', { computer: id })).toEqual({ ok: true });
  expect(await rig.b.typeText(id, 'Hello, the meeting is today.')).toEqual({ ok: true });
  expect(await rig.b.setClipboard(id, 'sample')).toEqual({ ok: true });
  await rig.b.call('handBack', { computer: id });
  clean();
  await rig.b.call('shutDown', { computer: id });
  await rig.until(() => rig.w.machines.get(id)?.state === 'off');
  await rig.b.call('start', { computer: id });
  await rig.until(() => pc().state === 'on');
  expect(rig.w.log.filter((x) => x.startsWith('create '))).toHaveLength(1);
  await rig.b.call('remove', { computer: id });
  await rig.until(() => !rig.w.machines.size);
  clean();
});

test.each(['cancel', 'crash', 'quit', 'boot'] as const)('Clean up interrupted setup without switching images on %s', async (how) => {
  expect(await create()).toEqual({ ok: true });
  const id = pc().id;
  await rig.until(() => rig.w.machines.has(id));
  if (how === 'cancel') await rig.b.call('cancel', { task: preparing()!.id });
  else if (how === 'boot') rig.w.failBoot.add(id);
  else { await rig.b.close(how === 'quit' ? 'quit' : 'signal'); rig.open(); }
  await rig.until(() => !rig.b.state.computers.length && !rig.w.machines.size && !rig.w.secrets.size);
  if (how === 'boot') {
    const row = preparing()!;
    expect(row.computer).toBeNull();
    expect(row.steps.find((s) => s.state === 'asking')?.note).toContain('Start');
    expect(row.question?.text).toContain('Design');
    expect((await rig.b.call('answer', { task: row.id, text: row.question!.options[0]! })).ok).toBe(true);
  }
  expect(preparing()).toBeUndefined();
  expect(rig.b.state.talk.at(-1)?.text).toContain('Design');
  expect(rig.w.log.filter((x) => x.startsWith('create '))).toHaveLength(1);
  clean();
});

test('Preserve English account choices and installation messages on language changes', async () => {
  await rig.b.call('setSettings', { language: 'en' });
  rig.w.users = ['office', 'worker'];
  const lines = new Set<string>();
  rig.b.onUpdate = () => { if (preparing()) lines.add(preparing()!.line); };
  await create();
  await rig.until(() => preparing()?.state === 'asking');
  const task = preparing()!;
  expect(task.title).toBe('Set up Design');
  expect(task.question?.text).toBe('Design has more than one account. Which one should the AI use?');
  expect(task.steps.map(s => s.text).join(' ')).not.toMatch(/\p{Script=Han}/u);
  await rig.b.call('answer', { task: task.id, text: 'office' });
  await rig.until(() => pc().state === 'on');
  expect(lines).toContain('Downloading components, 120 MB of 324 MB');
  expect(rig.b.state.headline?.text).toBe('Design is ready for tasks.');
  await rig.b.call('setSettings', { language: 'zh' });
  expect(rig.b.state.talk.at(-1)?.text).toBe('Design is ready for tasks.');
  expect(rig.w.asked).toEqual([]);
});

test('Accept only listed accounts and bypass the model', async () => {
  rig.w.users = ['office', 'worker'];
  await create();
  await rig.until(() => preparing()?.state === 'asking');
  const task = preparing()!.id;
  expect(preparing()?.question?.options).toEqual(rig.w.users);
  expect((await rig.b.call('answer', { task, text: 'root' })).ok).toBe(false);
  expect((await rig.b.call('answer', { task, text: 'worker' })).ok).toBe(true);
  await rig.until(() => pc().state === 'on');
  expect(rig.w.log).toContain('user worker');
  expect(rig.w.asked).toEqual([]);
  clean();
});

test('Require paths from the file picker', async () => {
  const image = { file: { id: 'forged', name: 'system.img', size: 12, folder } };
  expect(await rig.b.call('createComputers', { name: 'Design', count: 1, flag: 'teal', spec: { cores: 2, memory: 3, disk: 40, apps: [] }, image }))
    .toEqual({ ok: false, why: 'bad-image' });
  expect(rig.b.state.computers).toHaveLength(0);
  expect(rig.w.machines.size).toBe(0);
});

test.each(['zh', 'en'] as const)('Explain removed and rejected settings with recovery steps in %s', async language => {
  await rig.crash();
  const { machines } = fakeParts(rig.w.url);
  machines.create = async ({ id }) => {
    const m = { id, state: 'starting', why: null, agent: null, pid: null } as const;
    machines.onChange({ ...m, setup: { stage: 'copy', removed: { count: 12, paths: ['/etc/udev/rules.d/99-local.rules', '/etc/logrotate.d/old', '/etc/apt/apt.conf.d/work'] } } });
    machines.onChange({ ...m, setup: { stage: 'copy', unsafe: { path: '/etc/pam.d/common-session', reason: 'path' } } });
    throw new MachineError('image', '', 'secure');
  };
  machines.remove = async () => 'removed';
  rig.more = { machines };
  rig.open();
  await rig.until(() => rig.b.state.memory.total > 0);
  await rig.b.call('setSettings', { language });
  await create();
  await rig.until(() => preparing()?.state === 'asking');
  const warning = preparing()?.question?.text;
  expect(warning).toContain('/etc/pam.d/common-session');
  expect(warning).toMatch(language === 'zh' ? labels.account : /AI’s account.*remove.*create the computer again/);
  const removed = rig.b.state.talk.filter(m => m.text.includes('/etc/udev/rules.d/99-local.rules'));
  expect(removed).toHaveLength(1);
  expect(removed[0]?.text).toMatch(language === 'zh' ? labels.packages : /12 .*apt.*original.*wasn’t changed/);
  expect(rig.b.state.computers).toEqual([]);
});
