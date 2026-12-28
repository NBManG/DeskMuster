import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { Images } from '../../src/keeper/images.ts';
import { lay } from '../../src/keeper/pack.ts';
import { Keeper } from '../../src/keeper/keeper.ts';

const sum = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const top = mkdtempSync(join(tmpdir(), 'dm-pack-')), made = join(top, 'made');
beforeAll(() => { expect(spawnSync(process.execPath, ['scripts/guest-pack.mjs', made]).status).toBe(0); });
afterAll(() => rmSync(top, { recursive: true, force: true }));
const card = () => JSON.parse(readFileSync(join(made, 'pack.json'), 'utf8')) as { v: number; version: string; sha256: string; initrd: string[]; files: Record<string, string> };

let n = 0;
async function boot({ known = true, damaged = false, mood = '', none = false } = {}) {
  const dir = join(top, `lab ${n += 1}`), qemu = join(dir, 'qemu'), image = join(dir, 'images', '0001'), pack = join(dir, 'pack'), logs: string[] = [];
  for (const d of [qemu, image, pack]) mkdirSync(d, { recursive: true });
  for (const name of ['qemu-img', 'qemu-system-x86_64', 'quicksand-net']) writeFileSync(join(qemu, name), `#!/bin/sh\nexec '${process.execPath}' '${resolve('tests/fake/qemu.ts')}' ${name} '${qemu}' "$@"\n`, { mode: 0o755 });
  writeFileSync(join(qemu, 'mood.txt'), mood);
  const files: Record<string, string> = { 'base.qcow2': 'base', vmlinuz: 'kernel', 'initrd.img': 'initrd' };
  for (const [f, text] of Object.entries(files)) writeFileSync(join(image, f), text);
  writeFileSync(join(image, 'image.json'), JSON.stringify({ v: 1, version: '0001', append: '', sha256: Object.fromEntries(Object.entries(files).map(([f, t]) => [f, sum(t)])) }));
  const body = 'DESKMUSTER_PACKED 0123456789abcdef';
  if (!none) { writeFileSync(join(pack, 'pack.cpio'), damaged ? `${body}x` : body); writeFileSync(join(pack, 'pack.json'), JSON.stringify({ v: 1, version: '0123456789abcdef', sha256: sum(body), initrd: [known ? sum('initrd') : sum('other')], files: {} })); }
  const k = new Keeper({ dir: join(dir, 'machines'), qemu, net: qemu, pack, places: null, leash: () => {}, log: (what, id = '', more = '') => { logs.push(`${what} ${id} ${more}`); }, images: new Images({ dir: join(dir, 'images'), ours: false, seen: join(dir, 'seen.json') }) });
  await k.create({ id: 'pc-1', spec: { cores: 2, memory: 0.1, disk: 40, apps: [] }, display: { width: 1280, height: 800, scale: 1 }, image: null });
  await k.start('pc-1');
  const state = k.list[0]?.state;
  const path = join(dir, 'machines/pc-1/initrd.img');
  const combined = existsSync(path) ? readFileSync(path, 'latin1') : '';
  await k.close();
  expect(existsSync(path)).toBe(false);
  let packed = ''; try { packed = readFileSync(join(qemu, 'packed.txt'), 'utf8').trim(); } catch { /* Unpacked builds have no marker. */ }
  return { state, packed, combined, log: logs.filter((l) => /^(pack|no pack|old guest) /.test(l)), own: readFileSync(join(image, 'initrd.img'), 'utf8'), dir };
}

describe.concurrent('Guest pack', { timeout: 20_000 }, () => {
  test('Build deterministic guest packs from listed paths outside /home', () => {
    const again = join(top, 'again'); spawnSync(process.execPath, ['scripts/guest-pack.mjs', again]);
    expect(readFileSync(join(again, 'pack.cpio')).equals(readFileSync(join(made, 'pack.cpio')))).toBe(true);
    const c = card(), list = JSON.parse(readFileSync('image/guest-pack/list.json', 'utf8')) as { home: string; also: Record<string, string[]>; flags: { to: string }; files: Record<string, string>; english: Record<string, string> };
    expect(sum(readFileSync(join(made, 'pack.cpio')))).toBe(c.sha256);
    expect(c.files[`${list.home}/daemon.py`]).toBe(sum(readFileSync('guest/daemon.py')));
    for (const name of ['dm_machine.py', 'rules.txt', 'open-chromium', 'guard.py']) {
      expect(c.files[`${list.home}/${name}`]).toBe(sum(readFileSync(`guest/${name}`)));
    }
    expect(Object.keys(c.files).filter(path => /\/(?:tests|own|build)\/|^\/etc\/deskmuster\/desktop$/.test(path))).toEqual([]);
    const outside = Object.keys(c.files).filter((f) => !f.startsWith(`${list.home}/`)).sort();
    expect(outside).toEqual([...Object.values(list.also).flat(), list.flags.to, ...Object.keys(list.files), ...Object.keys(list.english)].sort());
  });
  test('Use the installer browser flags and require sandboxing', () => {
    const line = readFileSync('guest/install-vm.sh', 'utf8').split('\n').find((l) => l.endsWith('> /etc/chromium.d/deskmuster')) as string;
    const installed = spawnSync('bash', ['-c', line.replace('/opt/noca-kit/guest', 'guest').replace(/ > \S+$/, '')], { env: { PATH: process.env.PATH, home: '/home/user' } }).stdout;
    expect(card().files['/etc/chromium.d/deskmuster']).toBe(sum(installed));
    expect(installed.toString()).toContain('--user-data-dir=/home/user/'); expect(installed.toString()).not.toContain('--no-sandbox');
    const other = join(top, 'guest'), to = join(top, 'never'); cpSync('guest', other, { recursive: true });
    const make = (flags: string) => { writeFileSync(join(other, 'chromium-flags'), flags); return spawnSync(process.execPath, ['scripts/guest-pack.mjs', to, other], { encoding: 'utf8' }); };
    const twice = make('export CHROMIUM_FLAGS="$CHROMIUM_FLAGS --no-sandbox --no-first-run --no-sandbox"\n');
    expect(twice.status).not.toBe(0); expect(twice.stderr).toContain('Cannot build guest pack'); expect(existsSync(to)).toBe(false);
    expect(make('export CHROMIUM_FLAGS="$CHROMIUM_FLAGS --no-sandbox --enable-webgl"\n').status).toBe(0);
    expect(JSON.parse(readFileSync(join(to, 'pack.json'), 'utf8')).version).not.toBe(card().version);
    expect(readFileSync(join(to, 'pack.cpio'), 'utf8')).toContain('$CHROMIUM_FLAGS --enable-webgl"');
  });
  test('Reject oversized guest packs before reading or creating disks', () => {
    const folder = join(top, 'oversized'), image = { dir: folder, version: '0001', initrd: sum('initrd'), append: '' };
    mkdirSync(folder);
    writeFileSync(join(folder, 'pack.json'), JSON.stringify({ ...card(), initrd: [image.initrd] }));
    writeFileSync(join(folder, 'pack.cpio'), Buffer.alloc((2 << 20) + 1));
    expect(lay(folder, folder, image)).toBe('pack.cpio is too large');
    expect(existsSync(join(folder, 'initrd.img'))).toBe(false);
  });
  test('Attach guest packs without changing supported images', async () => {
    const r = await boot();
    expect(r).toMatchObject({ state: 'on', packed: '0123456789abcdef', own: 'initrd', log: ['pack pc-1 ok 0123456789abcdef, 9 written'] });
    expect(r.combined).toBe('initrd\0\0DESKMUSTER_PACKED 0123456789abcdef');
  });
  test('Log fallback for missing or invalid packs and unknown images', async () => {
    const [other, bad, none] = await Promise.all([boot({ known: false }), boot({ damaged: true }), boot({ none: true })]);
    expect(other).toMatchObject({ state: 'on', packed: '', log: ['no pack pc-1 made for other images, not 0001'] });
    expect(bad).toMatchObject({ state: 'on', packed: '', log: ['no pack pc-1 pack.cpio is damaged'] });
    expect(none).toMatchObject({ state: 'on', packed: '', log: ['no pack pc-1 ENOENT'] });
  });
  test('Report version mismatches after fallback', async () => {
    expect(await boot({ mood: 'stale' })).toMatchObject({ state: 'on', log: ['old guest pc-1 wants 0123456789abcdef, runs unknown: old: damaged: daemon.py'] });
  });
  test('Resume updates after power loss and skip invalid or installed packs', () => {
    // guest_pack.sh needs unprivileged user and mount namespaces (unshare -rm).
    for (const f of ['guest_pack.sh', 'folders.sh', 'compile.sh']) {
      const r = spawnSync('bash', [`image/tests/${f}`], { encoding: 'utf8' });
      if (r.error) throw r.error;
      const diagnostic = [`image/tests/${f}`, r.stderr, r.stdout].filter(Boolean).join('\n');
      expect(r.status, diagnostic).toBe(0);
      expect(r.stdout + r.stderr, diagnostic).not.toContain('wrong');
    }
  });
});

test.each([
  ['20261227-8', 'a15c70eb736254016875549ad62bdb925e50bdbc5db5452a833aec5fc44ad007'],
  ['20261228-1', 'cb97ee21954d41e02824b6f6f3ba177c134130e3c4b7596c5e99e13ec1d0bc24'],
  ['20261228-2', 'a2a6a5fa2eee073e06d81c0d78f1993e04d66e4e32f1d6eee353321dd5f7c8c1'],
])('Attach the current guest pack to %s without changing the base', (version, initrd) => {
  const dir = join(top, version), machine = join(dir, 'pc');
  mkdirSync(machine, { recursive: true });
  writeFileSync(join(dir, 'initrd.img'), 'base');
  const actual = lay(made, machine, { version, dir, initrd, append: '' });
  expect(actual).toMatchObject({ version: card().version });
  expect(readFileSync(join(machine, 'initrd.img')).equals(Buffer.concat([Buffer.from('base'), readFileSync(join(made, 'pack.cpio'))]))).toBe(true);
  expect(readFileSync(join(dir, 'initrd.img'), 'utf8')).toBe('base');
});

test('The English menu and desktop use distinct short labels and an English date', () => {
  const pack = readFileSync(join(made, 'pack.cpio'), 'utf8');
  for (const label of ['Writer', 'Calc', 'Files', 'Terminal', 'Text Editor', 'Chromium']) {
    expect(pack).toContain('\nName=' + label + '\n');
  }
  expect(pack).toContain('name="button-title" type="string" value="Applications"');
  expect(pack).toContain('name="digital-date-format" type="string" value="%a, %b %d"');
});

test('The built-in desktop defaults work without adding an older daemon to the initrd', () => {
  const image = join(top, 'desktop-initrd');
  writeFileSync(image, 'base..');
  expect(spawnSync(process.execPath, ['image/desktop.mjs', image]).status).toBe(0);
  const content = readFileSync(image, 'utf8');
  expect(content.startsWith('base..\0\0' + '070701')).toBe(true);
  expect(content).toContain('guest-pack/files/en-etc-locale.conf');
  expect(content).toContain('guest-pack/files/s-browser-flags');
  expect(content).toContain('name="button-title" type="string" value="Applications"');
  expect(content).not.toContain('guest-pack/files/daemon.py');
  expect(content).not.toContain('/opt/noca-kit/guest/pack.txt\n');
});
