import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vitest';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { Rig } from '../fake/start.ts';

let rig: Rig;
afterEach(async () => { vi.unstubAllEnvs(); vi.restoreAllMocks(); await rig?.end(); });

test.each(['takeover', 'takeover after shutdown', 'new assignment'])('Preserve damaged stores, files and computers and stop old work before %s', async action => {
  vi.stubEnv('DESKMUSTER_LANGUAGE', 'en');
  rig = await Rig.make(1);
  const dir = join(rig.dir, 'data');
  const pc = rig.b.state.computers[0]!.id;
  const done = await rig.add('Prepare Draft A', 'Draft A');
  await rig.until(() => done.state === 'done');
  const file = join(dir, 'tasks', done.id, done.files[0]!.name);
  const original = readFileSync(file);
  rig.w.speed = 0;
  await rig.add('Prepare Long draft B', 'Long draft B');
  const vm = rig.w.machines.get(pc)!;
  await rig.until(() => vm.job?.state === 'working');
  const old = vm.job!.order.id;
  await rig.crash();
  if (action === 'takeover after shutdown') rig.w.breakMachine(pc, 'off');
  const path = join(dir, 'deskmuster.db');
  const db = new DatabaseSync(path);
  db.exec("UPDATE item SET json = substr(json,1,20) || char(0) || substr(json,22) WHERE key='talk'");
  expect(db.prepare('PRAGMA quick_check').get()?.quick_check).toBe('ok');
  db.close();
  const bytes = readFileSync(path);
  rig.open();
  if (action === 'takeover after shutdown') {
    await rig.until(() => rig.b.state.computers.some(c => c.id === pc && c.state === 'off'));
    await rig.b.call('start', { computer: pc });
  }
  await rig.until(() => rig.b.state.computers.some(c => c.id === pc && c.state === 'on'));
  const backup = readdirSync(dir).find(n => /^deskmuster\.db\.broken-\d+$/.test(n))!;
  expect(readFileSync(join(dir, backup)).equals(bytes)).toBe(true);
  expect(readFileSync(file)).toEqual(original);
  const text = rig.b.state.talk.map(m => m.text).join();
  for (const part of ['tasks and messages', 'computers and finished files', dir, backup]) expect(text).toContain(part);
  if (action !== 'new assignment') {
    expect((await rig.b.call('takeOver', { computer: pc })).ok).toBe(true);
    expect(vm.job?.state).toBe('stopped');
  } else {
    await rig.key();
    await rig.until(() => vm.job?.state === 'stopped');
    const next = await rig.add('Prepare Draft C', 'Draft C');
    await rig.until(() => vm.job?.order.id !== old);
    rig.w.speed = 5;
    await rig.until(() => next.state === 'done');
    expect(rig.w.log.indexOf('stop ' + old)).toBeLessThan(rig.w.log.findIndex(l => l.startsWith('start ' + next.id + '-')));
  }
  expect(rig.w.log).toContain('stop ' + old);
});

test('Prevent slow credential writes from replacing newer values', async () => {
  rig = await Rig.make();
  await rig.crash();
  const { secrets } = fakeParts(rig.w.url), set = secrets.set.bind(secrets);
  const release = Promise.withResolvers<void>();
  const saved: string[] = [];
  secrets.set = async (p, key) => {
    if (key.includes('older')) await release.promise;
    await set(p, key);
    saved.push(key);
  };
  rig.more = { secrets };
  rig.open();
  const provider = 'openrouter';
  await rig.b.call('setKey', { provider, key: 'test-good-older-1234' });
  await rig.until(() => rig.b.state.providers[0]?.state === 'ok');
  await rig.b.call('setKey', { provider, key: 'test-good-newer-1234' });
  await rig.until(() => rig.b.state.providers[0]?.state === 'ok');
  await new Promise(ok => setTimeout(ok, 40));
  release.resolve();
  await rig.until(() => saved.length === 2);
  expect(saved.at(-1)?.includes('newer')).toBe(true);
});

test('Reserve previous task IDs even without output files', async () => {
  vi.stubEnv('DESKMUSTER_LANGUAGE', 'en');
  rig = await Rig.make(1);
  rig.w.speed = 0;
  const old = await rig.add('Prepare Draft A', 'Draft A');
  const vm = [...rig.w.machines.values()][0]!;
  await rig.until(() => vm.job?.state === 'working');
  await rig.crash();
  const db = new DatabaseSync(join(rig.dir, 'data', 'deskmuster.db'));
  db.exec("UPDATE item SET json = char(0) WHERE key='order'");
  db.close();
  rig.open();
  await rig.key();
  const next = await rig.add('Prepare Draft B', 'Draft B');
  expect(next.id).not.toBe(old.id);
});
