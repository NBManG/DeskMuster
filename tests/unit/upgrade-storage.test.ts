import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vitest';
import { Store } from '../../src/backend/real/store.ts';
import { Images } from '../../src/keeper/images.ts';
import { KeeperMachines } from '../../src/backend/machines/keeper.ts';
import * as launcher from '../../src/wire/launch.ts';
import { Keeper } from '../../src/keeper/keeper.ts';

let lock = '';
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, rmSync(...args: Parameters<typeof fs.rmSync>) {
    if (lock && String(args[0]).endsWith('/' + lock)) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    fs.rmSync(...args);
  } };
});

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'upgrade test-'));
  afterEachCleanup.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const afterEachCleanup: (() => void)[] = [];
afterEach(() => { lock = ''; for (const clean of afterEachCleanup.splice(0)) clean(); });

function upgrade(card: string | null, latest = '20261226-7', booted = true) {
  const dir = scratch(), imagesDir = join(dir, 'images'), machines = join(dir, 'machines'), pc = join(machines, 'pc-1');
  mkdirSync(pc, { recursive: true });
  const disk = join(pc, 'disk.qcow2');
  writeFileSync(disk, 'Saved document');
  if (lock === 'boot-dead.json') writeFileSync(join(pc, lock), '{}');
  if (booted) writeFileSync(join(pc, 'serial.log'), 'booted');
  if (card !== null) writeFileSync(join(pc, 'machine.json'), card);
  for (const version of ['20261226-6', latest]) {
    const image = join(imagesDir, version);
    mkdirSync(image, { recursive: true });
    writeFileSync(join(image, 'image.json'), JSON.stringify({ v: 1, version }));
    writeFileSync(join(image, 'base.qcow2'), version);
  }
  const images = new Images({ dir: imagesDir, ours: true, seen: join(dir, 'seen') });
  const keeper = new Keeper({ dir: machines, images, net: '', qemu: '', places: null, log() {}, leash() {} });
  return { disk, keeper, images, base: join(imagesDir, '20261226-6', 'base.qcow2') };
}

test('Preserve computers and base disks on upgrade', () => {
  const { keeper, base } = upgrade(JSON.stringify({ id: 'pc-1', v: 1, image: '20261226-6' }));
  expect(keeper.list.map(m => m.id)).toEqual(['pc-1']);
  expect(existsSync(base)).toBe(true);
});

test('Keep base disks with unreadable computer records', () => {
  const { disk, keeper, base } = upgrade('{"id":"pc-1","v":1,"image":"20261226-6"');
  expect(keeper.list).toEqual([]);
  expect(readFileSync(disk, 'utf8')).toBe('Saved document');
  expect(existsSync(base)).toBe(true);
});

test('Keep differencing disks with missing records', () => {
  const { disk } = upgrade(null);
  expect(existsSync(disk)).toBe(true);
});

test('Preserve newer databases on rollback', () => {
  const dir = scratch(), old = new Store(dir);
  old.save(new Map([['talk', ['previous message']]]));
  old.close();
  const db = new DatabaseSync(join(dir, 'deskmuster.db'));
  db.exec('PRAGMA user_version = 2');
  db.close();
  expect(() => new Store(dir)).toThrow('newer');
  expect(readdirSync(dir).filter((f) => f.includes('broken'))).toEqual([]);
  const back = new DatabaseSync(join(dir, 'deskmuster.db'));
  expect(back.prepare('SELECT json FROM item').all()).toEqual([{ json: '["previous message"]' }]);
  back.close();
});

test('Keep base disks despite locked temporary files', () => {
  lock = 'boot-dead.json';
  const { keeper, base } = upgrade(JSON.stringify({ id: 'pc-1', v: 1, image: '20261226-6' }));
  expect([keeper.list.length, existsSync(base)]).toEqual([1, true]);
});

test('Start the keeper despite locked cleanup directories', () => {
  lock = 'pc-1';
  expect(() => upgrade(null, '20261226-7', false)).not.toThrow();
});

test('Clean unused images after removing abandoned computers', () => {
  const half = upgrade(null, '20261226-7', false);
  expect([existsSync(half.disk), existsSync(half.base)]).toEqual([false, false]);
  const dir = scratch(), pc = join(dir, 'pc-1');
  mkdirSync(pc);
  for (const f of ['disk.qcow2', 'serial.log', 'machine.json', 'removing']) writeFileSync(join(pc, f), '');
  new Keeper({ dir, images: new Images({ dir: join(dir, 'none'), ours: true, seen: join(dir, 'seen') }), net: '', qemu: '', places: null, log() {}, leash() {} });
  expect(existsSync(pc)).toBe(false);
});

test('Preserve unknown disks and block ID reuse until explicit deletion', async () => {
  const { keeper, images, disk } = upgrade('{');
  vi.spyOn(images, 'ready').mockResolvedValue({ version: '20261226-7', dir: '', append: '' });
  await expect(keeper.create({ id: 'pc-1', spec: { cores: 2, memory: 4, disk: 40, apps: [] }, display: { width: 1, height: 1, scale: 1 }, image: null })).rejects.toThrow('another machine');
  expect(readFileSync(disk, 'utf8')).toBe('Saved document');
  expect(await keeper.remove('pc-1', true)).toBe('unknown');
  expect(readFileSync(disk, 'utf8')).toBe('Saved document');
  await keeper.remove('pc-1');
  expect(existsSync(disk)).toBe(false);
});

test('Recover from a failed address cleanup on keeper exit', async () => {
  const dir = scratch(), file = join(dir, 'keeper.json');
  const script = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const remove = fs.rmSync;
    let fail = true;
    fs.rmSync = (path, options) => {
      if (fail && path.endsWith('/keeper.json')) {
        fail = false;
        throw Object.assign(new Error('busy'), { code: 'EBUSY' });
      }
      return remove(path, options);
    };
    syncBuiltinESMExports();
    await import('./src/keeper/main.ts');`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script],
    { env: { DESKMUSTER_MACHINES: dir, DESKMUSTER_NET: dir, DESKMUSTER_QEMU: dir }, stdio: ['ignore', 'ignore', 'inherit'] });
  const gone = once(child, 'exit');
  vi.spyOn(launcher, 'launch').mockImplementation(() => {});
  const machines = new KeeperMachines({ dir, script: '', env: {} });
  try {
    await vi.waitFor(() => expect(existsSync(file)).toBe(true), { timeout: 2000 });
    expect(await machines.connect({ relay: 1 })).toEqual([]);
    await machines.close();
    await new Promise(ok => setTimeout(ok, 400));
    expect(child.exitCode).toBe(0);
  } finally {
    machines.detach();
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    await gone;
  }
});
