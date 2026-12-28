import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { PROTOCOL } from '../../src/contract/index.ts';
import { KeeperMachines } from '../../src/backend/machines/keeper.ts';
import { BackendLink } from '../../src/shell/link.ts';
import { KEEPER, keeperPipe } from '../../src/wire/keeper.ts';
import { readLines } from '../../src/wire/lines.ts';
import * as launcher from '../../src/wire/launch.ts';
import { Vm } from '../../src/keeper/vm.ts';
import { Store } from '../../src/backend/real/store.ts';
import { Book, newJob } from '../../src/backend/real/book.ts';
import { Grants } from '../../src/backend/relay/grants.ts';
import { DEFAULT_MODEL } from '../../src/backend/models.ts';
import { Images } from '../../src/keeper/images.ts';
import { Keeper } from '../../src/keeper/keeper.ts';

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'upgrade test-'));
  afterEachCleanup.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const afterEachCleanup: (() => void)[] = [];
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); for (const clean of afterEachCleanup.splice(0)) clean(); });

const validCard = JSON.stringify({ id: 'pc-1', v: 1, image: '20261226-6', spec: { cores: 2, memory: 3, disk: 40, apps: [] },
  display: { width: 2560, height: 1440, scale: 1.5 } });
function upgrade(card: string, latest = '20261226-7', ...older: string[]) {
  const dir = scratch(), imagesDir = join(dir, 'images'), machines = join(dir, 'machines'), pc = join(machines, 'pc-1');
  mkdirSync(pc, { recursive: true });
  const disk = join(pc, 'disk.qcow2');
  writeFileSync(disk, 'Saved document');
  writeFileSync(join(pc, 'machine.json'), card);
  for (const version of ['20261226-6', ...older, latest]) {
    const image = join(imagesDir, version);
    mkdirSync(image, { recursive: true });
    const sha256: Record<string, string> = {};
    for (const name of ['base.qcow2', 'vmlinuz', 'initrd.img']) {
      writeFileSync(join(image, name), version);
      sha256[name] = createHash('sha256').update(version).digest('hex');
    }
    writeFileSync(join(image, 'image.json'), JSON.stringify({ v: 1, version, append: '', sha256 }));
  }
  const images = new Images({ dir: imagesDir, ours: true, seen: join(dir, 'seen') });
  const keeper = new Keeper({ dir: machines, images, net: '', qemu: '', places: null, log() {}, leash() {} });
  return { disk, keeper, images, base: join(imagesDir, '20261226-6', 'base.qcow2'), newest: join(imagesDir, latest, 'base.qcow2') };
}

test('Find existing computers and base disks after upgrade', async () => {
  const { keeper, base, images } = upgrade(validCard);
  expect(keeper.list.map(m => m.id)).toEqual(['pc-1']);
  expect(existsSync(base)).toBe(true);
  expect((await images.ready('20261226-6')).version).toBe('20261226-6');
  expect((await images.ready(images.newest())).version).toBe('20261226-7');
});

test.each(['address', 'reply'])('Wait for a new backend after detecting an older version via %s', async where => {
  const data = scratch(), file = join(data, 'backend.json');
  const launch = vi.spyOn(launcher, 'launch').mockImplementation(() => {});
  let dials = 0, old = true;
  const server = createServer(s => {
    dials++;
    readLines(s, () => {
      const protocol = old ? PROTOCOL - 1 : PROTOCOL;
      s.write(JSON.stringify({ hello: { protocol, pid: process.pid, media: 'fake' } }) + '\n' + JSON.stringify({ update: { thinking: old } }) + '\n');
    });
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address() as { port: number };
  const address = { pid: process.pid, port, protocol: PROTOCOL, token: 'new' };
  writeFileSync(file, JSON.stringify({ ...address, protocol: where === 'address' ? PROTOCOL - 1 : PROTOCOL, token: 'old' }));
  const link = new BackendLink({ data, script: '', env: {} });
  try {
    await vi.waitFor(() => expect(link.link).toBe('incompatible'));
    await new Promise(ok => setTimeout(ok, 400));
    expect(link.state).toBeNull();
    expect(dials).toBeLessThanOrEqual(1);
    expect(launch).not.toHaveBeenCalled();
    old = false;
    writeFileSync(file, JSON.stringify(address));
    await vi.waitFor(() => expect(link.state?.thinking).toBe(false), { timeout: 3000 });
    expect(link.link).toBe('up');
    expect(launch).not.toHaveBeenCalled();
  } finally { link.stop(); server.close(); }
});

test('Return inventory to the original connection after keeper replacement', async () => {
  const dir = scratch();
  const file = join(dir, 'keeper.json');
  let old = true;
  const server = createServer(s => readLines(s, line => {
    const { hello, id, call } = JSON.parse(line);
    if (hello) s.write(JSON.stringify({ hello: { v: old ? KEEPER - 1 : KEEPER, pid: process.pid } }) + '\n');
    if (call === 'close') { old = false; s.end(); }
    if (call === 'connect') s.write(JSON.stringify({ id, value: [] }) + '\n');
    if (call === 'memory') s.write(JSON.stringify({ id, value: { total: 40, free: 6 } }) + '\n');
  }));
  await new Promise<void>(ok => server.listen(keeperPipe(dir), ok));
  writeFileSync(file, JSON.stringify({ pid: process.pid, v: KEEPER - 1, token: 'fake' }));
  const machines = new KeeperMachines({ dir, script: '', env: {} });
  try {
    const first = machines.connect({ relay: 1 });
    const memory = machines.memory();
    expect(await Promise.all([first, memory])).toEqual([[], { total: 40, free: 6 }]);
    expect(old).toBe(false);
  } finally { machines.detach(); server.close(); }
});

test('Require matching protocol versions', async () => {
  const dir = scratch();
  for (const name of ['qemu-system-x86_64', 'quicksand-net']) writeFileSync(join(dir, name),
    `#!/bin/sh\nexec '${process.execPath}' '${resolve('tests/fake/qemu.ts')}' ${name} '${dir}' "$@"\n`, { mode: 0o755 });
  writeFileSync(join(dir, 'initrd.img'), 'initrd');
  const hello = { protocol: 1, daemon: '0.1.0', noca: '0.0.2', services: { computer: true, terminal: true, browser: true } };
  const vm = new Vm({ id: 'pc-1', dir, qemu: dir, net: dir, relay: 1, leash() {}, cores: 2, memory: 3,
    display: { width: 2560, height: 1440, scale: 1.5 }, image: { dir, version: 'old', append: '' } });
  await vm.begin();
  try {
    for (const wrong of [{ protocol: 0 }, { protocol: 2 }, { protocol: undefined }]) {
      vi.stubGlobal('fetch', async () => Response.json({ ...hello, ...wrong }));
      await expect(vm.ready(AbortSignal.timeout(2000))).rejects.toMatchObject({ why: 'guest-version' });
    }
    for (const versions of [{ daemon: '0.0.9', noca: '0.0.1' }, { daemon: '0.2.0', noca: '0.1.0' }, { daemon: undefined, noca: undefined }]) {
      vi.stubGlobal('fetch', async () => Response.json({ ...hello, ...versions }));
      await vm.ready(AbortSignal.timeout(2000));
    }
  }
  finally { await vm.stop(0); }
});

test('Preserve the latest image and older images still in use', () => {
  const { images, newest, base } = upgrade(validCard, '20261226-10', '20261226-9');
  expect([images.newest(), existsSync(newest), existsSync(base)]).toEqual(['20261226-10', true, true]);
  writeFileSync(resolve(base, '../../current.txt'), '20261226-6');
  expect(images.newest()).toBe('20261226-6');
});

test('Read legacy settings, tasks and grants without display or busy fields', () => {
  const dir = scratch(), old = new Store(dir);
  const settings = { language: 'zh', theme: 'dark', autoUpdate: false };
  const job = newJob('t-4', { title: 'Notice', text: 'Write a notice', brief: 'Notice', short: 'Notice', rules: ['Includes contact'],
    files: [], inputs: [], makes: ['Notice.docx'], after: [], pin: null });
  Reflect.deleteProperty(job, 'busy');
  old.save(new Map<string, unknown>([['state', { settings }], ['order', ['t-4']], ['job/t-4', job], ['misc', { ids: 4 }]]));
  old.close();
  const book = new Book(dir);
  try {
    expect(book.state.tasks[0]?.title).toBe('Notice');
    expect(book.state.settings).toEqual(settings);
    expect(book.misc.display).toEqual({ width: 2560, height: 1440, scale: 1.5 });
  } finally { book.close(); }
  const path = join(dir, 'grants.json');
  const saved = { holder: 't-4', model: DEFAULT_MODEL, calls: 17, usd: 0.5, hash: 'a'.repeat(64) };
  writeFileSync(path, JSON.stringify([saved]));
  expect(new Grants(path).list()).toEqual([saved]);
  writeFileSync(path, '[');
  expect(new Grants(path).list()).toEqual([]);
});

test('Mark missing computers offline on reconnection', async () => {
  const dir = scratch();
  writeFileSync(join(dir, 'keeper.json'), JSON.stringify({ pid: process.pid, v: KEEPER, token: 'fake' }));
  let connections = 0;
  let drop: (() => void) | undefined;
  const server = createServer(s => readLines(s, line => {
    const { hello, id, call } = JSON.parse(line);
    if (hello) s.write(JSON.stringify({ hello: { v: KEEPER, pid: process.pid } }) + '\n');
    if (call === 'connect') {
      const vm = { id: 'pc-1', state: 'on', pid: 999, agent: { url: 'http://fake', token: 'fake' }, why: null };
      drop = () => s.end();
      connections++;
      s.write(JSON.stringify({ id, value: connections === 1 || connections === 4 ? [vm] : [] }) + '\n');
    }
    if (call === 'memory') s.write(JSON.stringify({ id, value: { total: 40, free: 6 } }) + '\n');
  }));
  await new Promise<void>(ok => server.listen(keeperPipe(dir), ok));
  const machines = new KeeperMachines({ dir, script: '', env: {} });
  const heard: unknown[] = [];
  machines.onChange = m => heard.push(m);
  try {
    const list = await machines.connect({ relay: 1 });
    expect(list[0]?.state).toBe('on');
    for (const n of [2, 3, 4]) {
      drop!();
      await vi.waitFor(() => expect(connections).toBe(n));
      expect((await machines.memory()).free).toBe(6);
    }
    expect(heard).toEqual([{ id: 'pc-1', state: 'failed', why: 'missing', pid: null, agent: null }, list[0]]);
  } finally { machines.detach(); server.close(); }
});

test('Use the default image for new computers and retain legacy images', async () => {
  const old = '20261227-8', current = '20261228-1';
  const card = validCard.replace('20261226-6', old);
  expect((await upgrade(card, old).images.forNew(() => {})).version).toBe(old);
  const { keeper, images, newest } = upgrade(card, current, old, current + '-test');
  expect(keeper.list.map(m => m.id)).toEqual(['pc-1']);
  expect((await images.ready(old)).version).toBe(old);
  expect((await images.forNew(() => {})).version).toBe(current);
  writeFileSync(resolve(newest, '../../current.txt'), old);
  expect(images.newest()).toBe(old);
});
