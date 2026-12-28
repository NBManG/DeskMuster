import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { Grants } from '../../src/backend/relay/grants.ts';
import { HandsError } from '../../src/backend/hands/index.ts';
import { files } from '../../src/backend/real/files.ts';
import { Store } from '../../src/backend/real/store.ts';
import type { Task } from '../../src/contract/index.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rig?.end(); });
const starts = (id: string) => rig.w.log.filter((l) => l.startsWith(`start ${id}-`)).length;

test('Distinguish missing tasks from unavailable resources', async () => {
  rig = await Rig.make();
  const b = rig.b;
  expect(await b.call('cancel', { task: 'gone' })).toEqual({ ok: false, why: 'not-found' });
  expect(await b.call('takeOver', { computer: 'gone' })).toEqual({ ok: false, why: 'no-computer' });
  expect(await b.call('setKey', { provider: 'gone', key: '' })).toEqual({ ok: false, why: 'no-provider' });
  expect(await b.call('setModel', { role: 'boss', model: 'gone' })).toEqual({ ok: false, why: 'no-model' });
  expect(await b.open('gone')).toEqual({ ok: false, why: 'no-file' });
  expect(await b.save(['gone'], rig.dir)).toEqual({ ok: false, why: 'no-file' });
  const files = [{ id: 'one', name: 'Roster.xls', kind: 'sheet' as const }];
  expect(await rig.tell('Check', { files })).toEqual({ ok: false, why: 'unreadable' });
  expect(b.state.talk.at(-1)?.text).toContain('can’t be read');
});

test('Reconnect running guests without losing or repeating events', async () => {
  rig = await Rig.make(2);
  rig.w.speed = 60;
  const t = await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => (rig.task('Long draft A')?.steps.filter((s) => s.state === 'done').length ?? 0) >= 2);
  await rig.crash();
  await new Promise((ok) => setTimeout(ok, 150));
  rig.open();
  expect(rig.task('Long draft A')?.state).toBe('working');
  await rig.until(rig.is('Long draft A', 'done'));
  expect(starts(t.id)).toBe(1);
  expect(rig.w.log.filter((l) => l.startsWith('boot'))).toHaveLength(2);
  expect(rig.task('Long draft A')?.redo).toBeNull();
});

test('Resume interrupted reviews', async () => {
  rig = await Rig.make(1);
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => rig.task('Draft A')?.line === 'Done, checking' || rig.is('Draft A', 'done')());
  await rig.crash();
  rig.open();
  await rig.until(rig.is('Draft A', 'done'));
  expect(starts(t.id)).toBe(1);
});

test('Restart active work after quit and explain why', async () => {
  rig = await Rig.make(1);
  await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(rig.is('Draft A', 'done'));
  rig.w.speed = 0;
  const t = await rig.add('Prepare Long draft B', 'Long draft B');
  await rig.add('Prepare Draft C', 'Draft C');
  await rig.until(() => starts(t.id) === 1);
  await rig.b.close('quit');
  expect(rig.w.log.at(-1)).toBe('close');
  expect([...rig.w.machines.values()].every((m) => m.state === 'off')).toBe(true);
  rig.open();
  expect(rig.b.state.tasks.map((x) => x.title).sort()).toEqual(['Draft C', 'Draft A', 'Long draft B'].sort());
  await rig.until(() => starts(t.id) === 2);
  expect(rig.task('Long draft B')?.redo).toBe('restarted');
  expect(rig.b.state.computers[0]?.state).toBe('on');
  rig.w.speed = 10;
  await rig.until(() => rig.b.state.tasks.every((x) => x.state === 'done'));
  expect(await rig.b.save([rig.task('Draft A')?.files[0]?.id ?? ''], rig.dir)).toEqual({ ok: true });
});

test('Confirm external submissions after Windows restart', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 60;
  const t = await rig.add('Get a parking permit.', 'Parking permit');
  await rig.until(() => rig.w.log.some((l) => l.startsWith('submit')));
  await rig.until(() => (rig.task('Parking permit')?.steps.filter((s) => s.state === 'done').length ?? 0) >= 2);
  await rig.crash();
  for (const id of rig.w.machines.keys()) rig.w.breakMachine(id, 'off');
  rig.open();
  await rig.until(rig.is('Parking permit', 'asking'));
  expect(rig.task('Parking permit')?.question).toEqual({ kind: 'again', text: 'The AI may already have done this: Parking registration. Trying again could do it twice. Do it anyway?', options: [] });
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  expect(starts(t.id)).toBe(1);
  await rig.b.call('retry', { task: t.id });
  await rig.until(rig.is('Parking permit', 'done'));
  expect(starts(t.id)).toBe(2);
});

test('Reconnect after sleep', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 40;
  const t = await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => starts(t.id) === 1);
  for (let k = 0; k < 4; k++) { rig.w.drop(); await new Promise((ok) => setTimeout(ok, 60)); }
  await rig.until(rig.is('Long draft A', 'done'));
  expect(starts(t.id)).toBe(1);
  expect(rig.b.state.trouble).toBeNull();
});

test('Restore the last complete save after power loss', async () => {
  rig = await Rig.make(1);
  await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(rig.is('Draft A', 'done'));
  await rig.crash();
  const at = join(rig.dir, 'cut');
  const store = new Store(at);
  store.save(new Map([['a', 1], ['b', 1]]));
  store.save(new Map([['a', 2], ['b', 2]]));
  const wal = join(at, 'deskmuster.db-wal');
  execFileSync('cp', ['-r', at, `${at}2`]);
  truncateSync(join(`${at}2`, 'deskmuster.db-wal'), statSync(wal).size - 100);
  const again = new Store(`${at}2`);
  expect(Object.fromEntries(again.read())).toEqual({ a: 1, b: 1 });
  again.close(); store.close();
  vi.stubEnv('DESKMUSTER_LANGUAGE', 'en');
  writeFileSync(join(rig.dir, 'data', 'deskmuster.db'), 'damaged'.repeat(5000));
  rig.open();
  expect(rig.b.state.headline?.text).toContain('earlier tasks and messages couldn’t be opened');
  expect(readdirSync(join(rig.dir, 'data')).some((f) => f.includes('.broken-'))).toBe(true);
});

const half = async (): Promise<Task> => {
  rig = await Rig.make(1);
  rig.w.speed = 60;
  const t = await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => (rig.task('Long draft A')?.steps.filter((s) => s.state === 'done').length ?? 0) >= 2);
  return t;
};
const pc = () => rig.b.state.computers[0]?.id as string;

test('Release computers after cancelling restarted tasks', async () => {
  const t = await half();
  await rig.b.close('quit');
  rig.open();
  await rig.b.call('cancel', { task: t.id });
  await rig.add('Prepare Draft B', 'Draft B');
  await rig.until(rig.is('Draft B', 'done'));
});

test('Retry interrupted work after guest shutdown', async () => {
  const t = await half();
  rig.w.breakMachine(pc(), 'off');
  await rig.until(() => rig.b.state.computers[0]?.state === 'off');
  await rig.b.call('start', { computer: pc() });
  await rig.until(rig.is('Long draft A', 'done'));
  expect(starts(t.id)).toBe(2);
});

test('Restart work after network recovery', async () => {
  const t = await half();
  rig.w.breakMachine(pc(), 'failed');
  await rig.until(() => rig.b.state.computers[0]?.state === 'failed');
  await rig.b.call('start', { computer: pc() });
  await rig.until(rig.is('Long draft A', 'done'));
  expect(starts(t.id)).toBe(2);
});

test('Ask again after quitting during a question', async () => {
  rig = await Rig.make(1);
  await rig.add('Send an email to the team.', 'Send email');
  await rig.until(rig.is('Send email', 'asking'));
  await rig.b.close('quit');
  rig.open();
  await rig.until(() => rig.w.log.filter((l) => l.startsWith('start')).length === 2);
  await rig.until(() => rig.is('Send email', 'asking')() && rig.task('Send email')?.question?.kind === 'ask');
  await rig.b.call('answer', { task: rig.task('Send email')?.id ?? '', text: 'Allow' });
  await rig.until(rig.is('Send email', 'done'));
});

test('Reconnect after a crash before dispatch acknowledgment', async () => {
  let heard = false;
  rig = await Rig.make(1);
  rig.w.speed = 60;
  const real = fakeParts(rig.w.url).hands;
  await rig.crash();
  rig.more = { hands: { ...real, watch: () => () => {}, start: async (a, job) => { await real.start(a, job); heard = true; await new Promise(() => {}); } } };
  rig.open();
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  const t = await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => heard);
  await rig.crash();
  rig.more = {};
  rig.open();
  await rig.until(rig.is('Long draft A', 'done'));
  expect(starts(t.id)).toBe(1);
});

test('Report dispatch failure accurately and allow retry', async () => {
  rig = await Rig.make(1);
  const real = fakeParts(rig.w.url).hands;
  let times = 1;
  await rig.crash();
  rig.more = { hands: { ...real, start: async (a, job) => { if (times-- > 0) throw new HandsError('not-now', '409 busy'); await real.start(a, job); } } };
  rig.open();
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(rig.is('Draft A', 'asking'));
  expect(rig.task('Draft A')?.question).toEqual({ kind: 'failed', text: 'I couldn’t assign this to Office 1, so it hasn’t started. Try again, and if that doesn’t work, quit DeskMuster and open it again.', options: [] });
  await rig.b.call('retry', { task: t.id });
  await rig.until(rig.is('Draft A', 'done'));
});

const cutAndBoot = async () => {
  rig.w.breakMachine(pc(), 'cut');
  await rig.until(() => rig.b.state.computers[0]?.state === 'off');
  await rig.b.call('start', { computer: pc() });
};

test('Restore events after losing a fresh assignment to power failure', async () => {
  rig = await Rig.make(1);
  await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(rig.is('Draft A', 'done'));
  rig.w.speed = 60;
  const t = await rig.add('Draft a note for our contact in Chinese.', 'Contact question');
  await rig.until(() => (rig.task('Contact question')?.steps.filter((s) => s.state === 'done').length ?? 0) >= 2);
  await cutAndBoot();
  await rig.until(rig.is('Contact question', 'done'));
  expect(starts(t.id)).toBe(2);
});

test('Restart after power loss with leftover guest work', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 60;
  const t = await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(() => (rig.task('Long draft A')?.steps.filter((s) => s.state === 'done').length ?? 0) >= 7);
  await cutAndBoot();
  await rig.until(rig.is('Long draft A', 'done'));
  expect(starts(t.id)).toBe(2);
});

test('Accept reset event IDs after power loss on the first task', async () => {
  rig = await Rig.make(1);
  rig.w.speed = 60;
  await rig.add('Draft a note for our contact in Chinese.', 'Contact question');
  await rig.until(() => (rig.task('Contact question')?.steps.filter((s) => s.state === 'done').length ?? 0) >= 2);
  await cutAndBoot();
  await rig.until(rig.is('Contact question', 'done'));
});

test('Wait for slow credential retrieval after a crash', async () => {
  const t = await half();
  await rig.crash();
  const { secrets } = fakeParts(rig.w.url);
  rig.more = { secrets: { ...secrets, get: async (n) => { await new Promise((ok) => setTimeout(ok, 300)); return secrets.get(n); } } };
  rig.open();
  await rig.until(rig.is('Long draft A', 'done'));
  expect(starts(t.id)).toBe(1);
  expect(rig.b.state.trouble).toBeNull();
  expect(rig.b.state.talk.some((m) => m.text.includes('key'))).toBe(false);
});

test('Start once when creating before keeper connection', async () => {
  rig = await Rig.make(0);
  await rig.key();
  await rig.crash();
  const { machines } = fakeParts(rig.w.url), connect = machines.connect.bind(machines), create = machines.create.bind(machines);
  machines.create = async (want) => { await new Promise((ok) => setTimeout(ok, 500)); return create(want); };
  machines.connect = async (to) => { await new Promise((ok) => setTimeout(ok, 200)); return connect(to); };
  const begun: string[] = [], start = machines.start.bind(machines);
  machines.start = (id) => { begun.push(id); return start(id); };
  rig.more = { machines };
  rig.open();
  expect(await rig.b.call('createComputers', { name: 'Office 1', flag: 'teal', count: 1, spec: { cores: 2, memory: 4, disk: 40, apps: [] }, image: null })).toEqual({ ok: true });
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  await new Promise((ok) => setTimeout(ok, 200));
  expect(begun).toHaveLength(1);
});

const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const locked = () => Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });

test('Invalidate inactive task tokens after crashes', async () => {
  const t = await half();
  await rig.crash();
  const file = join(rig.dir, 'data', 'grants.json');
  new Grants(file).add({ holder: 't-999', model: 'openrouter:x', calls: 1, usd: 1, hash: 'a'.repeat(64) });
  rig.open();
  await rig.until(() => !new Grants(file).list().some((g) => g.holder === 't-999'));
  expect(new Grants(file).list().map((g) => g.holder)).toEqual([t.id]);
  await rig.until(rig.is('Long draft A', 'done'));
});

test('Include computers started just after inventory', async () => {
  rig = await Rig.make(1);
  await rig.crash();
  const { machines } = fakeParts(rig.w.url), connect = machines.connect.bind(machines), memory = machines.memory.bind(machines);
  machines.connect = async (to) => {
    const list = await connect(to);
    setTimeout(() => { for (const m of list) machines.onChange(m); }, 50);
    return list.map((m) => ({ ...m, state: 'starting', agent: null }));
  };
  machines.memory = async () => { await wait(200); return memory(); };
  rig.more = { machines };
  rig.open();
  await wait(500);
  expect(rig.b.state.computers[0]?.state).toBe('on');
});

test('Preserve results despite token storage failures', async () => {
  const t = await half();
  const file = join(rig.dir, 'data', 'grants.json');
  rmSync(file); mkdirSync(join(file, 'x'), { recursive: true });
  await rig.until(rig.is('Long draft A', 'done'));
  await rig.b.close('quit');
  rig.open();
  expect(rig.b.state.tasks.map((x) => [x.id, x.state])).toEqual([[t.id, 'done']]);
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
});

test('Dispatch dependents despite temporary directory cleanup failures', async () => {
  rig = await Rig.make(1);
  vi.spyOn(files, 'wipe').mockImplementation(() => { throw locked(); });
  await rig.tell('First prepare Draft A, then prepare Draft B');
  await rig.until(rig.is('Draft B', 'done'));
});

test('Keep acceptance pending until storage recovers', async () => {
  rig = await Rig.make(1);
  const copy = vi.spyOn(files, 'keepCopy').mockImplementation(() => { throw locked(); });
  const t = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(rig.is('Draft A', 'asking'));
  const accept = rig.task('Draft A')?.question?.options[0] as string;
  expect(await rig.b.call('answer', { task: t.id, text: accept })).toEqual({ ok: false, why: 'no-room' });
  expect(rig.task('Draft A')?.question?.options[0]).toBe(accept);
  copy.mockRestore();
  expect(await rig.b.call('answer', { task: t.id, text: accept })).toEqual({ ok: true });
  expect(rig.task('Draft A')?.state).toBe('done');
});

test('Catch up on failed writes and shut down on quit', async () => {
  rig = await Rig.make(1);
  const real = Store.prototype.save;
  const broken = vi.spyOn(Store.prototype, 'save').mockImplementation(() => { throw locked(); });
  await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(rig.is('Draft A', 'done'));
  broken.mockImplementation(function (this: Store, all) { return real.call(this, all); });
  await rig.add('Prepare Draft B', 'Draft B');
  await rig.until(rig.is('Draft B', 'done'));
  await rig.crash();
  rig.open();
  expect(rig.b.state.tasks.map((t) => t.state)).toEqual(['done', 'done']);
  await rig.until(() => rig.b.state.computers[0]?.state === 'on');
  broken.mockImplementation(() => { throw locked(); });
  await rig.b.close('quit');
  expect([...rig.w.machines.values()].every((m) => m.state === 'off')).toBe(true);
});
