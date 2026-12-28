import { labels } from './zh/labels.ts';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { publish } from '../../scripts/release.ts';
import { check, compare, configure, MAX_JSON, type Feed } from '../../src/updates/manifest.ts';
import { download, manifest, redirect } from '../../src/updates/download.ts';
import { Updates, attempts, pending, remember } from '../../src/updates/updates.ts';
import { Images } from '../../src/keeper/images.ts';
import { KEY, Rig } from '../fake/start.ts';
import { Book } from '../../src/backend/real/book.ts';
import { Store } from '../../src/backend/real/store.ts';
import { fakeParts } from '../../src/backend/fake/index.ts';
import { Keeper } from '../../src/keeper/keeper.ts';
import { textIn } from '../../src/text/index.ts';
import { apply, backup, stage, stopped } from '../../src/updates/install.ts';

let dir: string, web: string, data: string, image: string, key: string, installer: string, feed: Feed;
let requests: string[], close: () => void;
let intercept: (file: string, out: ServerResponse) => boolean;
const sha = (body: string) => createHash('sha256').update(body).digest('hex');
const disk = '1234567890ABCDEFGHIJ';
const edition = '20261226-10';
const piece = (n: number) => '0.2.0-base.qcow2-' + n;
const read = (file: string) => readFileSync(join(web, file), 'utf8');
const images = () => new Images({ dir: join(data, 'images'), seen: join(data, 'seen.json'), ours: true, feed });
const status: string[] = [];
let updates: Updates;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'offline release-'));
  web = join(dir, 'web'); data = join(dir, 'data'); image = join(dir, edition);
  mkdirSync(image); mkdirSync(data);
  const pair = generateKeyPairSync('ed25519');
  key = join(dir, 'test.pem');
  writeFileSync(key, pair.privateKey.export({ format: 'pem', type: 'pkcs8' }));
  installer = join(dir, 'test.exe');
  writeFileSync(installer, 'installer');
  const files = { 'base.qcow2': disk, 'vmlinuz': 'kernel', 'initrd.img': 'start' };
  const sha256: Record<string, string> = {};
  for (const [name, body] of Object.entries(files)) { writeFileSync(join(image, name), body); sha256[name] = sha(body); }
  writeFileSync(join(image, 'image.json'), JSON.stringify({ v: 1, version: edition, append: 'quiet', sha256 }));
  await publish(key, '0.2.0', installer, image, web, 8);
  requests = []; status.length = 0;
  intercept = () => false;
  const server = createServer((req, res) => {
    const name = req.url!.slice(1);
    requests.push(name + (req.headers.range ?? ''));
    if (intercept(name, res)) return;
    if (!existsSync(join(web, name))) { res.writeHead(404); res.end(); return; }
    const body = readFileSync(join(web, name));
    if (!req.headers.range) { res.end(body); return; }
    const from = Number(req.headers.range.slice(6, -1));
    res.writeHead(206, { 'Content-Range': `bytes ${from}-${body.length - 1}/${body.length}` });
    res.end(body.subarray(from));
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  close = () => { server.close(); server.closeAllConnections(); };
  const port = (server.address() as { port: number }).port;
  feed = { url: 'http://127.0.0.1:' + port + '/', key: pair.publicKey.export({ format: 'pem', type: 'spki' }).toString(), version: '0.1.0', timeout: 1000, retryMs: 2 };
  updates = new Updates(feed, data, state => status.push(state));
});
afterEach(() => { updates?.stop(); close?.(); vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

test('Sign the whole manifest, including chunk lengths and hashes', () => {
  const raw = read('latest.json');
  const card = check(feed, raw);
  expect(card.version).toBe('0.2.0');
  expect(card.installer).toEqual({ size: 9, sha256: sha('installer') });
  expect(card.image.version).toBe(edition);
  const base = card.image.files.find(f => f.name === 'base.qcow2')!;
  expect(base.size).toBe(disk.length);
  expect(base.sha256).toBe(sha(disk));
  expect(base.parts.map(p => p.size)).toEqual([8, 8, 4]);
  expect(base.parts[1]!.sha256).toBe(sha(disk.slice(8, 16)));
  expect(compare('0.2.10', '0.2.9')).toBeGreaterThan(0);
  expect(compare('1.0.0', '0.2.99')).toBeGreaterThan(0);
  expect(() => check(feed, raw.replace(edition, '20261227-11'))).toThrow();
});

test.each(['body', 'signature', 'installer', 'redirect', 'timeout'] as const)('Reject a bad release response: %s', async how => {
  feed.timeout = 130;
  intercept = (name, out) => {
    if (name === 'latest.json') {
      const raw = read(name);
      if (how === 'body') out.end(raw.replace('0.2.0', '0.3.0'));
      else if (how === 'signature') out.end(JSON.stringify({ ...JSON.parse(raw), signature: 'broken' }));
      else if (how === 'redirect') { out.writeHead(302, { Location: 'file:///elsewhere' }); out.end(); }
      else if (how === 'installer') return false;
    } else out.end('corrupted');
    return true;
  };
  await updates.set(true);
  expect(status.at(-1)).toBe('failed');
  expect(requests.some(x => x.includes('elsewhere'))).toBe(false);
  if (how === 'timeout') expect(requests).toEqual(Array(5).fill('latest.json'));
  else if (how !== 'installer') expect(requests).toEqual(['latest.json']);
  await expect(pending(feed, data)).rejects.toThrow();
});

test('A disabled private feed sends no requests. Recheck the file before installation', async () => {
  await new Updates(null, data, () => {}).set(true);
  await updates.set(false);
  expect(requests).toEqual([]);
  await updates.set(true);
  expect(status).toEqual(['off', 'checking', 'downloading', 'ready']);
  const file = await pending(feed, data);
  expect(readFileSync(file, 'utf8')).toBe('installer');
  writeFileSync(file, 'corrupted');
  await expect(pending(feed, data)).rejects.toThrow();
});

test('Ignore a cached manifest signed by another build but reject the same signature from the network', async () => {
  const previous = join(dir, 'previous.pem');
  writeFileSync(previous, generateKeyPairSync('ed25519').privateKey.export({ format: 'pem', type: 'pkcs8' }));
  const cache = join(data, 'updates');
  await publish(previous, '0.3.0', installer, image, cache, 8);
  const saved = join(cache, 'latest.json');
  const foreign = readFileSync(saved, 'utf8');
  expect(() => check(feed, foreign)).toThrow('signature');
  mkdirSync(join(web, 'latest/download'), { recursive: true });
  const online = join(web, 'latest/download/latest.json');
  writeFileSync(online, read('latest.json'));
  updates = new Updates({ ...feed, github: true }, data, state => status.push(state));
  await updates.set(false);
  expect(status.at(-1)).toBe('available');
  expect(readFileSync(saved, 'utf8')).toBe(read('latest.json'));
  writeFileSync(online, foreign);
  await updates.set(false, true);
  expect(status.at(-1)).toBe('failed');
  expect(readFileSync(saved, 'utf8')).toBe(read('latest.json'));
  expect(requests).toEqual(['latest/download/latest.json', 'latest/download/latest.json']);
});

test('Reject downgrades and replays of an older release', async () => {
  feed.version = '0.2.0';
  await updates.set(true);
  expect(status.at(-1)).toBe('current');
  expect(requests).toEqual(['latest.json']);
  await updates.set(false);
  feed.version = '0.1.0';
  await updates.set(true);
  await updates.set(false);
  await publish(key, '0.1.1', installer, image, join(dir, 'old'), 8);
  writeFileSync(join(web, 'latest.json'), readFileSync(join(dir, 'old/latest.json')));
  await updates.set(true);
  expect(status.at(-1)).toBe('failed');
  expect(requests.filter(x => x.endsWith('.exe'))).toHaveLength(1);
});

test('Share a resumable download and retry only the bad chunk before publishing the image', async () => {
  feed.version = '0.2.0';
  let broken = true, wrong = true;
  intercept = (name, res) => {
    if (name === piece(1) && broken) {
      res.writeHead(200, { 'Content-Length': 8 }); res.write('90A');
      setTimeout(() => res.destroy(), 10); return true;
    }
    if (name === piece(2) && wrong) { wrong = false; res.end('bad!'); return true; }
    return false;
  };
  const meter: number[] = [];
  await expect(images().forNew(p => meter.push(p.done))).rejects.toThrow();
  expect(existsSync(join(data, 'images', edition))).toBe(false);
  broken = false;
  const next = images();
  const [a, b] = await Promise.all([next.forNew(p => meter.push(p.done)), next.forNew(() => {})]);
  expect(a).toEqual(b);
  expect(a.version).toBe(edition);
  expect(readFileSync(join(a.dir, 'base.qcow2'), 'utf8')).toBe(disk);
  expect(requests.filter(x => x === piece(0))).toHaveLength(1);
  expect(requests).toContain(piece(1) + 'bytes=3-');
  expect(requests.filter(x => x === piece(2))).toHaveLength(2);
  expect(meter.at(-1)).toBeGreaterThan(meter[0]!);
  requests.length = 0;
  expect((await images().forNew(() => {})).version).toBe(edition);
  expect(requests).toEqual([]);
});

test('Check free space before requesting image chunks', async () => {
  feed.version = '0.2.0';
  const diskSpace = await import('../../src/updates/download.ts');
  vi.spyOn(diskSpace, 'available').mockReturnValue(10);
  await expect(images().forNew(() => {})).rejects.toMatchObject({ why: 'no-disk' });
  expect(requests).toEqual(['0.2.0.json']);
});

test('Keep preferences from 0.1.5 without treating the old default as consent', () => {
  const old = new Store(data);
  old.save(new Map([['state', { settings: { language: 'zh', theme: 'dark', autoUpdate: true } }]]));
  old.close();
  const book = new Book(data);
  try { expect(book.state.settings).toEqual({ language: 'zh', theme: 'dark', autoUpdate: false }); }
  finally { book.close(); }
});

test('A private feed stays off across restarts until explicitly enabled', async () => {
  expect(textIn('zh').settings.versionNote).toContain(labels.manualUpdates);
  const rig = await Rig.make(0, { feed });
  try {
    expect(rig.b.state.settings.autoUpdate).toBe(false);
    await rig.b.call('setSettings', { autoUpdate: true });
    await rig.until(() => rig.b.state.updateStatus === 'ready');
    expect(textIn('zh').settings.updateNote('0.1.0', rig.b.state.updateStatus!)).toContain(labels.quit);
    await rig.b.call('setSettings', { autoUpdate: false });
    expect(rig.b.state.updateStatus).toBe('off');
    await rig.crash();
    requests.length = 0;
    rig.open();
    await rig.until(() => rig.b.state.updateStatus === 'off');
    expect(requests).toEqual([]);
  } finally { await rig.end(); }
});

test('Report keeper download progress and resume startup after retry', async () => {
  feed.version = '0.2.0';
  const rig = await Rig.make();
  try {
    await rig.crash();
    const { machines } = fakeParts(rig.w.url);
    const keeper = new Keeper({ dir: join(data, 'machines'), qemu: dir, net: dir, images: images(),
      places: null, leash() {}, log() {} });
    keeper.onChange = change => machines.onChange(change);
    // Use the real keeper with a placeholder disk and a fake boot.
    writeFileSync(join(dir, 'qemu-img'), '#!/bin/sh\n: > disk.qcow2\n', { mode: 0o755 });
    const create = machines.create.bind(machines);
    machines.create = async want => { await keeper.create(want); await create(want); };
    rig.more = { machines };
    rig.open();
    await rig.until(() => rig.b.state.memory.total > 0);
    const progress: number[] = [];
    rig.b.onUpdate = u => {
      const first = u.computers?.[0];
      if (first?.state === 'downloading') progress.push(first.download!.done);
    };
    intercept = (name, res) => { if (name !== piece(1)) return false; res.destroy(); return true; };
    await rig.b.call('createComputers', { name: 'Office', count: 1, spec: { cores: 2, memory: 3, disk: 40, apps: [] }, flag: 'teal', image: null });
    const pc = rig.b.state.computers[0]!;
    await rig.until(() => pc.state === 'failed');
    expect(pc.why).toBe('download');
    expect(progress[0]).toBe(0);
    intercept = () => false;
    await rig.b.call('start', { computer: pc.id });
    await rig.until(() => pc.state === 'on');
    expect(pc.download).toBeNull();
    expect(JSON.parse(readFileSync(join(data, 'machines', pc.id, 'machine.json'), 'utf8')).image).toBe(edition);
    expect(progress.at(-1)).toBeGreaterThan(0);
    await keeper.close();
  } finally { await rig.end(); }
});

test('Reject a mismatched or unsigned manifest before downloading any chunks', async () => {
  intercept = (_name, res) => { res.end(read('latest.json')); return true; };
  await expect(images().forNew(() => {})).rejects.toThrow();
  expect(requests).toEqual(['0.1.0.json']);
  feed.version = '0.2.0';
  intercept = (_name, res) => { res.end(read('latest.json').replace(edition, '20261227-11')); return true; };
  await expect(images().forNew(() => {})).rejects.toThrow();
  expect(requests).toEqual(['0.1.0.json', '0.2.0.json']);
});

test('Do not install until the backend and keeper have both exited', async () => {
  mkdirSync(join(data, 'machines'));
  const files = ['backend.json', 'machines/keeper.json'].map(file => join(data, file));
  for (const file of files) writeFileSync(file, '{}');
  expect(await stopped(data, [], 5)).toBe(false);
  rmSync(files[0]!);
  expect(await stopped(data, [], 5)).toBe(false);
  rmSync(files[1]!);
  expect(await stopped(data, [process.pid], 5)).toBe(false);
  expect(await stopped(data, [], 5)).toBe(true);
});

// Simulate a nonzero offset for package.json in an Electron archive.
function archive(version: string) {
  const json = Buffer.from(JSON.stringify({ version }));
  const index = Buffer.from(JSON.stringify({ files: { 'package.json': { offset: '5', size: json.length } } }));
  const header = Buffer.alloc(16 + Math.ceil(index.length / 4) * 4);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(header.length - 8, 4);
  header.writeUInt32LE(header.length - 12, 8);
  header.writeUInt32LE(index.length, 12);
  index.copy(header, 16);
  return Buffer.concat([header, Buffer.from('first'), json, Buffer.from('last')]);
}

function put(app: string, version: string) {
  mkdirSync(join(app, 'resources'), { recursive: true });
  writeFileSync(join(app, 'DeskMuster.exe'), version);
  writeFileSync(join(app, 'Uninstall DeskMuster.exe'), version);
  writeFileSync(join(app, 'resources', 'app.asar'), archive(version));
}

test.each(['success', 'failure', 'partial', 'replacement'])('Preserve tasks and disks when the installer exits: %s', async how => {
  await updates.set(true);
  const app = join(dir, 'Programs', 'DeskMuster');
  put(app, '0.1.0');
  const kept = ['deskmuster.db', 'machines/pc-1/disk.qcow2', 'tasks/t-2/report.docx', 'window.json'];
  for (const name of kept) {
    const path = join(data, name);
    mkdirSync(join(path, '..'), { recursive: true }); writeFileSync(path, 'unchanged');
  }
  const old = await backup(app, data);
  if (how === 'replacement') writeFileSync(await pending(feed, data), 'changed');
  const run = vi.fn(async (file: string) => {
    expect(readFileSync(file, 'utf8')).toBe('installer');
    rmSync(app, { recursive: true });
    if (how === 'failure') throw new Error('install failed');
    if (how === 'success') put(app, '0.2.0');
  });
  const result = apply(feed, data, app, old, run);
  if (how === 'replacement') await expect(result).rejects.toThrow();
  else expect(await result).toBe(how === 'success');
  expect(run).toHaveBeenCalledTimes(how === 'replacement' ? 0 : 1);
  for (const file of ['DeskMuster.exe', 'Uninstall DeskMuster.exe']) {
    expect(readFileSync(join(app, file), 'utf8')).toBe(how === 'success' ? '0.2.0' : '0.1.0');
  }
  for (const name of kept) expect(readFileSync(join(data, name), 'utf8')).toBe('unchanged');
});

test('Disabling an update during download prevents installation on exit', async () => {
  const started = Promise.withResolvers<void>();
  intercept = (name, res) => {
    if (!name.endsWith('.exe')) return false;
    res.write('inst'); started.resolve(); return true;
  };
  const checking = updates.set(true);
  await started.promise;
  await updates.set(false);
  await checking;
  expect(status.at(-1)).toBe('off');
  await expect(pending(feed, data)).rejects.toThrow();
});

test('Accept only the canonical public key and require HTTPS except on loopback', () => {
  const other = generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' }).toString();
  expect(() => configure('http://download.invalid/', feed.key, feed.version)).toThrow();
  expect(() => configure(feed.url, readFileSync(key, 'utf8'), feed.version)).toThrow();
  expect(() => check({ ...feed, key: other }, read('latest.json'))).toThrow();
  expect(configure(feed.url + 'v1', feed.key + 'trailing text', feed.version)).toEqual({
    url: feed.url + 'v1/', key: feed.key, version: feed.version,
  });
});

test('Resume the installer after restart and reject an incorrect byte range', async () => {
  intercept = (name, res) => {
    if (!name.endsWith('.exe')) return false;
    res.writeHead(200, { 'Content-Length': 9 });
    res.write('inst');
    setTimeout(() => res.destroy(), 25);
    return true;
  };
  await updates.set(true);
  expect(status.at(-1)).toBe('failed');
  requests.length = 0;
  updates.stop();
  intercept = (name, res) => {
    if (!name.endsWith('.exe')) return false;
    res.writeHead(206, { 'Content-Range': 'bytes 0-4/9' });
    res.end('aller');
    return true;
  };
  await updates.set(true);
  expect(status.at(-1)).toBe('failed');
  updates.stop();
  intercept = () => false;
  updates = new Updates(feed, data, state => status.push(state));
  await updates.set(true);
  expect(requests.filter(name => name.endsWith('.exebytes=4-'))).toHaveLength(2);
  expect(readFileSync(await pending(feed, data), 'utf8')).toBe('installer');
});

test('Stop after the manifest when there is no room for the installer', async () => {
  const storage = await import('../../src/updates/download.ts');
  vi.spyOn(storage, 'available').mockReturnValue(1);
  await updates.set(true);
  expect(status.at(-1)).toBe('failed');
  expect(requests).toEqual(['latest.json']);
  await expect(pending(feed, data)).rejects.toThrow();
});

test('Keep the image used by existing computers when fetching a new one', async () => {
  feed.version = '0.2.0';
  const old = '20261226-9', folder = join(data, 'images', old);
  mkdirSync(folder, { recursive: true });
  const base = join(folder, 'base.qcow2');
  writeFileSync(base, 'old base');
  writeFileSync(join(folder, 'image.json'), '{}');
  writeFileSync(join(data, 'images/current.txt'), old);
  const catalog = images();
  await catalog.forNew(() => {});
  expect(catalog.newest()).toBe(edition);
  catalog.tidy(new Set([old]));
  expect(readFileSync(base, 'utf8')).toBe('old base');
  catalog.tidy(new Set());
  expect(existsSync(base)).toBe(false);
  expect(readFileSync(join(data, 'images', edition, 'base.qcow2'), 'utf8')).toBe(disk);
});

test('Restore a missing base disk even when the manifest is cached', async () => {
  feed.version = '0.2.0';
  const folder = join(data, 'images', edition);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'image.json'), readFileSync(join(image, 'image.json')));
  const got = await images().forNew(() => {});
  expect(readFileSync(join(got.dir, 'base.qcow2'), 'utf8')).toBe(disk);
});

test.each(['en', 'zh'] as const)('Keep task names, files, computers, settings and credentials across an upgrade in %s', async language => {
  const rig = await Rig.make(1, { feed }, language);
  const first = language === 'en' ? { request: 'Prepare Draft A', title: 'Draft A' } : labels.beforeUpgrade;
  const second = language === 'en' ? { request: 'Prepare Draft B', title: 'Draft B' } : labels.afterUpgrade;
  try {
    expect(rig.b.state.settings.autoUpdate).toBe(false);
    await rig.b.call('setSettings', { autoUpdate: true });
    const home = join(rig.dir, 'data'), app = join(dir, 'Programs', 'DeskMuster');
    put(app, feed.version);
    const id = rig.b.state.computers[0]!.id;
    await rig.b.call('setSettings', { theme: 'dark' });
    const t = await rig.add(first.request, first.title);
    await rig.until(() => t.state === 'done' && rig.b.state.updateStatus === 'ready');
    const file = join(home, 'tasks', t.id, t.files[0]!.name);
    const original = readFileSync(file);
    expect(rig.w.secrets.size).toBe(1);
    await rig.b.close('quit');
    const old = await backup(app, home);
    expect(await apply(feed, home, app, old, async () => {
      expect(rig.w.machines.get(id)?.state).toBe('off');
      put(app, '0.2.0');
    })).toBe(true);
    rig.more.feed = { ...feed, version: '0.2.0' };
    rig.open();
    await rig.until(() => rig.b.state.computers.some(c => c.id === id && c.state === 'on') && rig.b.state.updateStatus === 'current');
    expect(rig.b.state.settings.theme).toBe('dark');
    expect(rig.b.state.providers[0]?.state).toBe('ok');
    expect(rig.task(first.title)?.id).toBe(t.id);
    expect(readFileSync(file)).toEqual(original);
    const next = await rig.add(second.request, second.title);
    await rig.until(() => next.state === 'done');
    expect(requests.filter(name => name.endsWith('.exe'))).toHaveLength(1);
  } finally { await rig.end(); }
});

test('Never replace a base disk in use even if it fails verification', async () => {
  feed.version = '0.2.0';
  const folder = join(data, 'images', edition), base = join(folder, 'base.qcow2');
  mkdirSync(folder, { recursive: true });
  writeFileSync(base, 'in use');
  const dir = join(data, 'machines'), machine = join(dir, 'pc-1');
  mkdirSync(machine, { recursive: true });
  writeFileSync(join(machine, 'machine.json'), JSON.stringify({ v: 1, id: 'pc-1', image: edition }));
  const catalog = images();
  new Keeper({ dir, images: catalog, net: '', qemu: '', places: null, log() {}, leash() {} });
  await expect(catalog.forNew(() => {})).rejects.toMatchObject({ why: 'image' });
  expect(readFileSync(base, 'utf8')).toBe('in use');
  expect(requests).toEqual(['0.2.0.json']);
});

test('Skip installation when the app reopens after backend shutdown', async () => {
  await updates.set(true);
  const app = join(dir, 'Programs', 'DeskMuster');
  put(app, feed.version);
  const old = await backup(app, data);
  writeFileSync(join(data, 'backend.json'), JSON.stringify({ pid: process.pid }));
  const run = vi.fn(async () => {});
  await expect(apply(feed, data, app, old, run)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  expect(readFileSync(join(app, 'DeskMuster.exe'), 'utf8')).toBe(feed.version);
});

test('Wait for disk creation when the keeper reports progress during backend startup', async () => {
  const rig = await Rig.make();
  const done = Promise.withResolvers<void>();
  try {
    await rig.crash();
    const old = fakeParts(rig.w.url).machines;
    const amount = { done: 1, total: 3 };
    old.create = async ({ id }) => {
      old.onChange({ id, state: 'starting', download: amount, agent: null, pid: null, why: null });
      await done.promise;
    };
    rig.more = { machines: old };
    rig.open();
    await rig.until(() => rig.b.state.memory.total > 0);
    await rig.b.call('createComputers', { name: 'Office', count: 1, spec: { cores: 2, memory: 3, disk: 40, apps: [] }, flag: 'teal', image: null });
    await rig.until(() => rig.b.state.computers[0]?.state === 'downloading');
    const id = rig.b.state.computers[0]!.id;
    await rig.crash();
    const { machines } = fakeParts(rig.w.url), connect = machines.connect.bind(machines);
    machines.connect = async info => {
      await connect(info);
      return [{ id, state: 'starting', download: amount, agent: null, pid: null, why: null }];
    };
    rig.more = { machines };
    rig.open();
    await rig.until(() => rig.b.state.computers[0]?.state === 'on');
    expect(rig.b.state.computers[0]?.download).toBeNull();
  } finally { done.resolve(); await rig.end(); }
});

test('Stream a large chunk to completion despite six interruptions at 20 MiB intervals', async () => {
  const size = 121 * 2 ** 20, path = join(dir, 'large'), block = Buffer.alloc(2 ** 20);
  const hash = createHash('sha256');
  for (let i = 0; i < 121; i++) hash.update(block);
  const source = join(dir, 'zeroes');
  writeFileSync(source, '');
  truncateSync(source, size);
  intercept = (_, res) => {
    const from = Number(res.req.headers.range?.slice(6, -1) ?? 0);
    if (from) res.writeHead(206, { 'Content-Range': `bytes ${from}-${size - 1}/${size}` });
    createReadStream(source, { start: from, end: Math.min(size, from + 20 * 2 ** 20) - 1 }).pipe(res);
    return true;
  };
  await download(feed, 'large', path, { size, sha256: hash.digest('hex') }, 0, new AbortController().signal, () => {});
  expect(statSync(path).size).toBe(size);
  expect(requests).toHaveLength(7);
  expect(requests.at(-1)).toBe('largebytes=125829120-');
}, 20_000);

test('Forward Range across five redirects after a dropped manifest and a 503', async () => {
  let calls = 0;
  intercept = (name, res) => {
    if (name === 'latest.json') {
      if (++calls === 1) { res.destroy(); return true; }
      if (calls === 2) { res.writeHead(503); res.end(); return true; }
      return false;
    }
    const n = name.endsWith('.exe') ? 0 : Number(name);
    if (n < 5) { res.writeHead(302, { Location: '/' + (n + 1) }); res.end(); return true; }
    if (!res.req.headers.range) res.end('inst');
    else { res.writeHead(206, { 'Content-Range': 'bytes 4-8/9' }); res.end('aller'); }
    return true;
  };
  await updates.set(true);
  expect(status.at(-1)).toBe('ready');
  expect(requests.at(-1)).toBe('5bytes=4-');
  expect(calls).toBe(3);
});

test('Stop at the sixth redirect', async () => {
  intercept = (_, res) => { res.writeHead(307, { Location: '/loop' }); res.end(); return true; };
  await updates.set(true);
  expect(requests).toHaveLength(6);
  expect(status.at(-1)).toBe('failed');
});

test('Resume a broken transfer but stop if the server keeps sending the same prefix', async () => {
  feed.version = '0.2.0';
  intercept = (name, res) => {
    if (name !== piece(0)) return false;
    res.end('1234');
    return true;
  };
  await expect(images().forNew(() => {})).rejects.toMatchObject({ why: 'download' });
  expect(requests.filter(x => x.startsWith(piece(0)))).toHaveLength(6);
  let down = true;
  intercept = (name, res) => {
    if (name !== piece(1) || !down) return false;
    down = false;
    res.writeHead(200, { 'Content-Length': 8 }); res.write('90A');
    setTimeout(() => res.destroy(), 20); return true;
  };
  expect((await images().forNew(() => {})).version).toBe(edition);
  expect(requests).toContain(piece(1) + 'bytes=3-');
});

test('Reuse verified disks across keeper restarts and detect same-length changes', async () => {
  feed.version = '0.2.0';
  const got = await images().forNew(() => {});
  const base = join(got.dir, 'base.qcow2');
  expect(readFileSync(join(data, 'seen.json'), 'utf8')).toContain(sha(disk));
  const checks = await import('../../src/updates/download.ts');
  const calls = vi.spyOn(checks, 'valid');
  await images().forNew(() => {});
  expect(calls.mock.calls.filter(([file]) => file === base)).toHaveLength(0);
  writeFileSync(base, 'x'.repeat(disk.length));
  await images().forNew(() => {});
  expect(readFileSync(base, 'utf8')).toBe(disk);
  expect(calls.mock.calls.filter(([file]) => file === base)).toHaveLength(1);
});

test('Allow HTTPS redirects across origins but never downgrade or leave HTTP loopback', () => {
  const from = new URL('https://release.invalid/start');
  expect(redirect(from, 'https://cdn.invalid/file').hostname).toBe('cdn.invalid');
  for (const target of ['http://cdn.invalid/file', 'http://127.0.0.1/file', 'file:///file', 'data:,hello']) {
    expect(() => redirect(from, target)).toThrow();
  }
  expect(() => redirect(new URL(feed.url), 'http://cdn.invalid/file')).toThrow();
});

test.each([1, 2])('Remove one of %i waiting computers and abort only when the last one leaves', async count => {
  feed.version = '0.2.0';
  feed.timeout = 5000;
  const rig = await Rig.make();
  const keeper = new Keeper({ dir: join(data, 'machines'), qemu: dir, net: dir, images: images(),
    places: null, leash() {}, log() {} });
  try {
    await rig.crash();
    const { machines } = fakeParts(rig.w.url);
    keeper.onChange = change => machines.onChange(change);
    writeFileSync(join(dir, 'qemu-img'), '#!/bin/sh\n: > disk.qcow2\n', { mode: 0o755 });
    const create = machines.create.bind(machines);
    machines.create = async want => { await keeper.create(want); await create(want); };
    machines.remove = id => keeper.remove(id);
    rig.more = { machines };
    rig.open();
    await rig.until(() => rig.b.state.memory.total > 0);
    let request: ServerResponse | undefined;
    intercept = (name, res) => {
      if (name !== piece(0) || request) return false;
      request = res;
      res.write('1234');
      return true;
    };
    const make = (n: number) => rig.b.call('createComputers', { name: 'Office', count: n, spec: { cores: 2, memory: 3, disk: 40, apps: [] }, flag: 'teal', image: null });
    await make(count);
    const part = join(data, 'images', '.incoming-' + edition, 'base.qcow2');
    await rig.until(() => existsSync(part) && statSync(part).size === 4);
    const pc = rig.b.state.computers[0]!;
    expect(pc.state).toBe('downloading');
    expect(await rig.b.call('remove', { computer: pc.id })).toEqual({ ok: true });
    await rig.until(() => rig.b.state.computers.length === count - 1);
    if (count === 1) {
      await rig.until(() => !!request?.destroyed);
      expect(statSync(part).size).toBe(4);
      await make(1);
    } else {
      expect(request?.destroyed).toBe(false);
      request!.end('5678');
    }
    await rig.until(() => rig.b.state.computers[0]?.state === 'on');
    expect(keeper.list.map(m => m.id)).toEqual([rig.b.state.computers[0]!.id]);
    expect(existsSync(join(data, 'machines', pc.id))).toBe(false);
    expect(requests.includes(piece(0) + 'bytes=4-')).toBe(count === 1);
  } finally { await keeper.close(); await rig.end(); }
});

test.each(['resume', 'bad manifest', 'interrupted', 'cancel', 'cancel one of two'] as const)('Show Chinese setup progress when the image is missing for %s', async how => {
  feed.version = '0.2.0';
  const rig = await Rig.make(0, {}, 'zh'), catalog = images();
  const keeper = new Keeper({ dir: join(data, 'machines'), qemu: dir, net: dir, images: catalog,
    places: null, leash() {}, log() {} });
  let waiting: ServerResponse | undefined;
  try {
    await rig.crash();
    const { machines } = fakeParts(rig.w.url);
    keeper.onChange = change => machines.onChange(change);
    writeFileSync(join(dir, 'qemu-img'), '#!/bin/sh\n: > disk.qcow2\n', { mode: 0o755 });
    const prepare = vi.spyOn(await import('../../src/keeper/own.ts'), 'prepare').mockImplementation(async (w, _src, _disk, job) => {
      expect(w.image.version).toBe(edition);
      job.report({ stage: 'boot' });
      // Late download progress must not overwrite the current guest step.
      machines.onChange({ id: w.id, state: 'starting', agent: null, why: null, pid: null, download: { done: 1, total: 2 } });
    });
    const create = machines.create.bind(machines);
    machines.create = async want => { await keeper.create(want); await create(want); };
    machines.remove = keeper.remove.bind(keeper);
    rig.more = { machines };
    rig.open();
    await rig.until(() => rig.b.state.memory.total > 0);
    intercept = (name, res) => {
      if (how === 'bad manifest') { res.destroy(); return true; }
      if (name !== piece(1) || requests.at(-1) !== name) return false;
      if (how === 'interrupted') { res.destroy(); return true; }
      res.writeHead(200, { 'Content-Length': 8 });
      res.write('90A');
      if (how === 'resume') setTimeout(() => res.destroy(), 25);
      else waiting = res;
      return true;
    };
    const history: string[] = [];
    rig.b.onUpdate = () => {
      const c = rig.b.state.computers[0], t = rig.b.state.tasks[0];
      if (c && t) history.push([c.state, !!c.download, t.steps.find(s => s.state === 'doing')?.text].join('/'));
    };
    const f = rig.file('imported.img', '1'.repeat(4096));
    const file = { id: f.id, name: f.name, folder: '', size: 4096 };
    await rig.b.call('createComputers', { name: 'imported', count: 1, spec: { cores: 2, memory: 3, disk: 40, apps: [] }, flag: 'teal', image: { file } });
    const pc = rig.b.state.computers[0]!, task = pc.task!;
    await rig.until(() => !!waiting || pc.state === 'on' || !rig.b.state.computers.length);
    expect(history).toContain(`downloading/true/${labels.downloading}`);
    if (how === 'resume') {
      expect(requests).toContain(piece(1) + 'bytes=3-');
      expect(history).toContain(`starting/false/${labels.boot}`);
      expect(history.filter(x => x.startsWith('downloading/') && !x.endsWith(labels.systemFiles))).toEqual([]);
      expect(pc.download).toBeNull();
      expect(JSON.parse(readFileSync(join(data, 'machines', pc.id, 'machine.json'), 'utf8'))).toMatchObject({ own: true, image: edition });
      const checks = vi.spyOn(await import('../../src/updates/download.ts'), 'valid');
      const again = await catalog.forNew(() => {}, new AbortController().signal, true);
      await catalog.ready(again.version);
      expect(checks.mock.calls.some(([file]) => file.endsWith('base.qcow2'))).toBe(false);
      return;
    }
    if (how === 'interrupted' || how === 'bad manifest') {
      expect(rig.b.state.tasks[0]?.question?.text).toMatch(labels.interrupted);
    } else {
      const part = join(data, 'images', '.incoming-' + edition, 'base.qcow2');
      await rig.until(() => statSync(part).size === 11);
      const other = how === 'cancel one of two' ? catalog.forNew(() => {}) : null;
      await rig.b.call('cancel', { task });
      expect(rig.b.state.tasks).toEqual([]);
      if (other) {
        expect(waiting!.destroyed).toBe(false);
        waiting!.end(read(piece(1)).slice(3));
        expect((await other).version).toBe(edition);
        expect(requests.filter(x => x === piece(1))).toHaveLength(1);
      } else {
        await rig.until(() => !!waiting?.destroyed);
        expect((await catalog.forNew(() => {}, new AbortController().signal, true)).version).toBe(edition);
        expect(requests).toContain(piece(1) + 'bytes=3-');
      }
    }
    expect(rig.b.state.computers).toEqual([]);
    expect(prepare).not.toHaveBeenCalled();
    expect(existsSync(join(data, 'machines', pc.id))).toBe(false);
    expect(readFileSync(join(rig.dir, file.name), 'utf8')).toBe('1'.repeat(4096));
  } finally { waiting?.destroy(); await keeper.close(); await rig.end(); }
});

test('Reject a chunked manifest as soon as it exceeds 1 MiB', async () => {
  intercept = (_, res) => { res.write(Buffer.alloc(MAX_JSON)); res.end('!'); return true; };
  await expect(manifest(feed, 'latest.json', new AbortController().signal)).rejects.toThrow('manifest too large');
});

test('Keep the original installer when a signed manifest changes at the same version', async () => {
  await updates.set(true);
  updates.stop();
  const other = join(dir, 'other');
  writeFileSync(installer, 'replacement');
  await publish(key, '0.2.0', installer, image, other, 8);
  intercept = (_, res) => { res.end(readFileSync(join(other, 'latest.json'))); return true; };
  await updates.set(true);
  expect(status.at(-1)).toBe('failed');
  expect(readFileSync(await pending(feed, data), 'utf8')).toBe('installer');
});

test.each([true, false])('Repair an idle disk even when its size and mtime are unchanged, with cache %s', async seen => {
  feed.version = '0.2.0';
  const got = await images().forNew(() => {}), base = join(got.dir, 'base.qcow2');
  const at = new Date(1700000000000);
  utimesSync(base, at, at);
  await images().forNew(() => {});
  if (!seen) rmSync(join(data, 'seen.json'));
  requests.length = 0;
  await new Promise(ok => setTimeout(ok, 10));
  writeFileSync(base, Buffer.alloc(disk.length));
  utimesSync(base, at, at);
  await images().forNew(() => {});
  expect(requests).toEqual([piece(0), piece(1), piece(2)]);
  expect(readFileSync(base, 'utf8')).toBe(disk);
});

test('Require manual confirmation if the installer never reported its outcome', async () => {
  await updates.set(true);
  remember(data, basename(await pending(feed, data)), 1, false);
  updates.stop();
  await updates.set(true);
  expect(status.at(-1)).toBe('interrupted');
  await updates.set(false);
  await updates.set(true, true);
  expect(status.at(-1)).toBe('ready');
});

test('Retry a failed installation once and remember recovery across restarts', async () => {
  const app = join(dir, 'app');
  put(app, feed.version);
  const run = vi.fn(async () => { throw new Error('failed'); });
  for (const state of ['ready', 'retry', 'restored']) {
    updates = new Updates(feed, data, s => status.push(s));
    await updates.set(true);
    expect(status.at(-1)).toBe(state);
    await apply(feed, data, app, await backup(app, data), run);
    updates.stop();
  }
  expect(run).toHaveBeenCalledTimes(2);
  await updates.set(false);
  await updates.set(true, true);
  expect(status.at(-1)).toBe('retry');
  await apply(feed, data, app, await backup(app, data), run);
  expect(run).toHaveBeenCalledTimes(3);
});

test.each([false, true])('Remove extra files during rollback without following symlinks: %s', async link => {
  await updates.set(true);
  const app = join(dir, 'app'), extra = join(app, 'locales'), other = join(dir, 'outside');
  put(app, feed.version);
  mkdirSync(other);
  writeFileSync(join(other, 'safe'), 'safe');
  const old = await backup(app, data);
  const result = apply(feed, data, app, old, async () => {
    put(app, '0.2.0');
    writeFileSync(join(app, 'new.dll'), 'new');
    mkdirSync(extra);
    if (link) symlinkSync(other, join(extra, 'target'), 'dir');
    else writeFileSync(join(extra, 'new.pak'), 'extra');
    throw new Error('installer');
  });
  if (link) {
    await expect(result).rejects.toThrow();
    updates.stop();
    await updates.set(true);
    expect(readFileSync(old + '.state', 'utf8')).toBe('installing');
    expect(readFileSync(join(old, 'resources/app.asar'))).toEqual(archive(feed.version));
  } else {
    expect(await result).toBe(false);
    expect(existsSync(extra)).toBe(false);
    expect(existsSync(join(app, 'new.dll'))).toBe(false);
    expect(readFileSync(join(app, 'DeskMuster.exe'), 'utf8')).toBe(feed.version);
    updates.stop();
    await updates.set(true);
    expect(existsSync(old)).toBe(false);
  }
  expect(readFileSync(join(other, 'safe'), 'utf8')).toBe('safe');
});

test('Do not publish an image or start an installer after a failed flush', async () => {
  const file = await open(installer, 'r');
  const sync = vi.spyOn(Object.getPrototypeOf(file) as typeof file, 'sync').mockRejectedValue(new Error('sync'));
  await file.close();
  feed.version = '0.2.0';
  await expect(images().forNew(() => {})).rejects.toMatchObject({ why: 'download' });
  expect(existsSync(join(data, 'images', edition))).toBe(false);
  expect(existsSync(join(data, 'seen.json'))).toBe(false);
  const app = join(dir, 'app');
  put(app, feed.version);
  await expect(backup(app, data)).rejects.toThrow('sync');
  sync.mockRestore();
  await images().forNew(() => {});
  expect(readFileSync(join(data, 'images', edition, 'base.qcow2'), 'utf8')).toBe(disk);
});

test('Allow parent junctions but reject links at the app and updates roots', async () => {
  await updates.set(true);
  const top = join(dir, 'local'), real = join(dir, 'actual');
  mkdirSync(real);
  symlinkSync(real, top, 'junction');
  const home = join(top, 'data'), app = join(top, 'Programs', 'DeskMuster');
  renameSync(data, home);
  put(app, feed.version);
  const old = await backup(app, home);
  expect(await apply(feed, home, app, old, async () => {
    put(app, '0.2.0');
    writeFileSync(join(app, 'extra'), 'new');
    throw new Error('installer');
  })).toBe(false);
  expect(readFileSync(join(app, 'DeskMuster.exe'), 'utf8')).toBe(feed.version);
  expect(existsSync(join(app, 'extra'))).toBe(false);
  symlinkSync(app, join(real, 'other'), 'junction');
  await expect(backup(join(real, 'other'), home)).rejects.toThrow('linked');
  renameSync(join(home, 'updates'), join(real, 'elsewhere'));
  symlinkSync(join(real, 'elsewhere'), join(home, 'updates'), 'junction');
  await expect(backup(app, home)).rejects.toThrow('linked');
});

test('Detect overlapping real paths in either direction', async () => {
  const app = join(dir, 'app'), alias = join(dir, 'alias');
  put(app, feed.version);
  symlinkSync(app, alias, 'junction');
  await expect(backup(app, alias)).rejects.toThrow('overlapping');
  const nested = join(data, 'updates', 'app');
  put(nested, feed.version);
  await expect(backup(nested, data)).rejects.toThrow('overlapping');
});

test('Reject links below the updates directory even with junctions above it', async () => {
  const app = join(dir, 'app'), latest = join(data, 'updates', 'previous-abc123');
  put(app, feed.version);
  mkdirSync(latest, { recursive: true });
  symlinkSync(app, join(latest, 'outside'), 'junction');
  await expect(backup(app, data)).rejects.toThrow('linked');
});

test.each(['', '\0'.repeat(60), '{"file":', 'null', '{}'])('Allow manual recovery from damaged attempt history (case %#)', async broken => {
  await updates.set(true);
  updates.stop();
  writeFileSync(join(data, 'updates/attempts.json'), broken);
  await updates.set(true);
  expect(status.at(-1)).toBe('interrupted');
  await updates.set(false);
  await updates.set(true, true);
  expect(status.at(-1)).toBe('ready');
  expect(attempts(data, basename(await pending(feed, data)))).toBe(0);
});

test('Explain in both languages how to retry without inspecting folders', () => {
  const zh = textIn('zh').settings.updateNote('0.1.0', 'interrupted');
  const en = textIn('en').settings.updateNote('0.1.0', 'interrupted');
  expect(zh).toMatch(labels.retry);
  expect(en).toMatch(/previous version.*try again.*off.*back on/i);
});

test('Count both backup and launch errors and stop after the second failure', async () => {
  await updates.set(true);
  const app = join(dir, 'app');
  put(app, feed.version);
  const name = basename(await pending(feed, data));
  const launch = vi.fn(async () => { throw new Error('failed to launch'); });
  const file = await open(installer, 'r');
  vi.spyOn(Object.getPrototypeOf(file) as typeof file, 'sync').mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }));
  await file.close();
  await expect(stage(feed, data, app, launch)).rejects.toThrow('disk full');
  expect(launch).not.toHaveBeenCalled();
  expect(attempts(data, name)).toBe(1);
  updates.stop();
  await updates.set(true);
  expect(status.at(-1)).toBe('retry');
  await expect(stage(feed, data, app, launch)).rejects.toThrow('failed to launch');
  updates.stop();
  await updates.set(true);
  expect(status.at(-1)).toBe('restored');
  await stage(feed, data, app, launch);
  expect(launch).toHaveBeenCalledTimes(1);
  expect(attempts(data, name)).toBe(2);
  expect(readFileSync(join(app, 'DeskMuster.exe'), 'utf8')).toBe(feed.version);
});

test('Ignore reopened windows and changed downloads when counting installer failures', async () => {
  await updates.set(true);
  const app = join(dir, 'app'), path = await pending(feed, data);
  put(app, feed.version);
  const launch = vi.fn(async () => {});
  writeFileSync(join(data, 'backend.json'), '{}');
  await expect(stage(feed, data, app, launch)).rejects.toThrow('restarted');
  rmSync(join(data, 'backend.json'));
  writeFileSync(path, 'wrong');
  await expect(stage(feed, data, app, launch)).rejects.toThrow('invalid update');
  expect(attempts(data, basename(path))).toBe(0);
  expect(launch).not.toHaveBeenCalled();
});

test('Read ASAR versions without changing global settings or locking the archive', async () => {
  await updates.set(true);
  const app = join(dir, 'app'), file = join(app, 'resources/app.asar');
  put(app, feed.version);
  const switchAsar = vi.fn();
  const initial = Object.getOwnPropertyDescriptor(process, 'noAsar');
  Object.defineProperty(process, 'noAsar', { set: switchAsar, configurable: true });
  try {
    const old = await backup(app, data);
    expect(await apply(feed, data, app, old, async () => {
      writeFileSync(file, archive('0.3.0'));
    })).toBe(false);
    expect(readFileSync(file)).toEqual(archive(feed.version));
    expect(switchAsar).not.toHaveBeenCalled();
    updates.stop();
    await updates.set(true);
    expect(existsSync(old)).toBe(false);
    for (const bad of [Buffer.alloc(4), Buffer.alloc(16, 255), archive(feed.version).subarray(0, -10)]) {
      writeFileSync(file, bad);
      await expect(backup(app, data)).rejects.toThrow();
    }
    expect(readdirSync(join(data, 'updates')).filter(n => n.startsWith('previous-'))).toEqual([]);
  } finally {
    if (initial) Object.defineProperty(process, 'noAsar', initial);
    else Reflect.deleteProperty(process, 'noAsar');
  }
});

test('Clean completed backups without removing a live copy', async () => {
  await updates.set(true);
  const app = join(dir, 'app'), root = join(data, 'updates');
  put(app, feed.version);
  const live = await backup(app, data);
  const abandoned = await backup(app, data);
  const handed = await backup(app, data);
  const legacy = join(root, 'previous-abc123'), unknown = join(root, 'previous-def456');
  put(legacy, feed.version); put(unknown, feed.version);
  writeFileSync(join(legacy, '.finished'), '');
  expect(readFileSync(live + '.state', 'utf8')).toBe(String(process.pid));
  writeFileSync(abandoned + '.state', '2147483647');
  // Check the marker again if the second process took ownership during cleanup.
  writeFileSync(handed + '.state', '2147483646');
  const kill = process.kill;
  const watch = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    if (pid === 2147483646 && signal === 0) {
      writeFileSync(handed + '.state', String(process.pid));
      throw Object.assign(new Error('exited'), { code: 'ESRCH' });
    }
    return kill.call(process, pid, signal);
  });
  updates.stop();
  await updates.set(true);
  watch.mockRestore();
  expect(readFileSync(handed + '.state', 'utf8')).toBe(String(process.pid));
  expect(existsSync(handed)).toBe(true);
  expect(existsSync(live)).toBe(true);
  expect(existsSync(unknown)).toBe(true);
  for (const path of [abandoned, abandoned + '.state', legacy]) expect(existsSync(path)).toBe(false);
});

test.each(['reopen', 'failed verification'] as const)('Clean the handed-off backup after %s without counting an install attempt', async why => {
  await updates.set(true);
  const app = join(dir, 'app'), file = await pending(feed, data);
  put(app, feed.version);
  let old = '';
  await stage(feed, data, app, async path => { old = path; return 2147483647; });
  if (why === 'reopen') writeFileSync(join(data, 'backend.json'), '{}');
  else writeFileSync(file, 'wrong');
  const run = vi.fn(async () => {});
  await expect(apply(feed, data, app, old, run)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
  expect(attempts(data, basename(file))).toBe(0);
  updates.stop();
  await updates.set(true);
  expect(existsSync(old)).toBe(false);
  expect(existsSync(old + '.state')).toBe(false);
});

test('GitHub checks signed notices without downloading an installer even with periodic checks on', async () => {
  mkdirSync(join(web, 'latest/download'), { recursive: true });
  renameSync(join(web, 'latest.json'), join(web, 'latest/download/latest.json'));
  updates = new Updates({ ...feed, github: true }, data, state => status.push(state));
  await updates.set(false);
  expect(status).toEqual(['checking','available']);
  await updates.set(true, true);
  expect(requests).toEqual(['latest/download/latest.json','latest/download/latest.json']);
  expect(status.at(-1)).toBe('available');
  expect(existsSync(join(data,'updates','DeskMuster-0.2.0-setup.exe'))).toBe(false);
  writeFileSync(join(web, 'latest/download/latest.json'), '{}');
  await updates.set(false, true);
  expect(status.at(-1)).toBe('failed');
});

test('Reuse unchanged chunks from the original GitHub tag and repair only missing files', async () => {
  const before = join(web, 'download/v0.2.0');
  mkdirSync(before, {recursive:true});
  for (const file of readdirSync(web)) if (file !== 'download') renameSync(join(web,file), join(before,file));
  feed = { ...feed, version:'0.2.0', github:true };
  const stop = new AbortController();
  const first = await images().forNew(() => {}, stop.signal);
  expect(requests[0]).toBe('download/v0.2.0/0.2.0.json');
  expect(requests.slice(1).every(x => x.startsWith('download/v0.2.0/0.2.0-'))).toBe(true);
  const newer = join(web, 'download/v0.2.1');
  await publish(key,'0.2.1',installer,image,newer,8,join(before,'0.2.0.json'));
  expect(readdirSync(newer).sort()).toEqual(['0.2.1.json','DeskMuster-0.2.1-setup.exe','latest.json']);
  feed = { ...feed, version:'0.2.1' };
  requests.length = 0;
  expect(await images().forNew(() => {})).toEqual(first);
  expect(requests).toEqual(['download/v0.2.1/0.2.1.json']);
  rmSync(join(first.dir,'base.qcow2'));
  await images().forNew(() => {});
  expect(requests.slice(1)).toEqual([0,1,2].map(n => 'download/v0.2.0/' + piece(n)));
  expect(readFileSync(join(first.dir,'base.qcow2'),'utf8')).toBe(disk);
  writeFileSync(join(image,'vmlinuz'),'wrong');
  await expect(publish(key,'0.2.2',installer,image,join(web,'bad'),8,join(before,'0.2.0.json'))).rejects.toThrow();
});

test('Verify the installed image offline and reject modified disks with the same version', async () => {
  const { cpSync } = await import('node:fs');
  const target = join(data,'images',edition);
  cpSync(image,target,{recursive:true});
  feed = { ...feed, github:true, version:'0.2.0', localImage:{ version:edition, sha256:sha(readFileSync(join(image,'image.json'),'utf8')) } };
  await expect(images().forNew(() => {})).resolves.toMatchObject({version:edition});
  expect(requests).toEqual([]);
  writeFileSync(join(target,'base.qcow2'),'altered');
  await expect(images().forNew(() => {})).rejects.toMatchObject({why:'download'});
  expect(requests).toEqual(['download/v0.2.0/0.2.0.json']);
});

test.each(['en', 'zh'] as const)('Keep the computer and task title after removing trial credentials in %s', async language => {
  const rig = await Rig.make(0, { borrow: async () => KEY }, language);
  const invite = language === 'en' ? { request: 'Prepare Invitation', title: 'Invitation' } : labels.invitation;
  try {
    await rig.until(() => rig.b.state.providers[0]?.state === 'ok' && rig.b.state.memory.total > 0);
    await rig.b.call('createComputers', { name: 'Office', flag: 'teal', count: 1, spec: { cores: 2, memory: 4, disk: 40, apps: [] }, image: null });
    await rig.until(() => rig.b.state.computers[0]?.state === 'on');
    const id = rig.b.state.computers[0]!.id;
    await rig.tell(invite.request, { to: id });
    await rig.until(() => rig.b.state.tasks[0]?.state === 'done');
    const task = rig.b.state.tasks[0]!.id;
    expect(rig.w.secrets.size).toBe(0);
    await rig.b.close('quit');
    rig.more = {};
    rig.open();
    await rig.until(() => rig.b.state.providers[0]?.state === 'none');
    expect(rig.b.state.providers[0]?.key).toBeNull();
    expect(rig.b.state.computers[0]?.id).toBe(id);
    expect(rig.b.state.tasks[0]?.id).toBe(task);
    expect(rig.b.state.tasks[0]?.title).toContain(invite.title);
    await rig.key();
    await rig.until(() => rig.w.secrets.size === 1);
  } finally { await rig.end(); }
});
