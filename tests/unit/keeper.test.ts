import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Machine } from '../../src/backend/machines/index.ts';
import { KeeperMachines } from '../../src/backend/machines/keeper.ts';
import { places } from '../../src/keeper/places.ts';
import { rules } from '../../src/keeper/net.ts';
import { bootLog, reason } from '../../src/keeper/reason.ts';
import { Images } from '../../src/keeper/images.ts';
import { Keeper } from '../../src/keeper/keeper.ts';
import { alive } from '../../src/wire/launch.ts';

const out = mkdtempSync(join(tmpdir(), 'dm-keeper-js-')), script = join(out, 'keeper.mjs');
beforeAll(async () => {
  cpSync('guest/own', join(out, 'own'), { recursive: true });
  await build({ entryPoints: ['src/keeper/main.ts'], outfile: script, bundle: true, platform: 'node', format: 'esm', target: 'node24' });
});
afterAll(() => rmSync(out, { recursive: true, force: true }));
const until = async (yes: () => boolean, ms = 6000) => { for (const end = Date.now() + ms; !yes();) { if (Date.now() > end) throw new Error(`Timed out waiting for ${yes}`); await new Promise((ok) => setTimeout(ok, 15)); } };
const spec = { cores: 2, memory: 0.1, disk: 40, apps: [] }, display = { width: 2560, height: 1440, scale: 1.5 };

class Lab {
  readonly dir = mkdtempSync(join(tmpdir(), 'keeper a,b-'));
  readonly qemu = join(this.dir, 'qemu');
  readonly machines = join(this.dir, 'data', 'machines');
  readonly seen: Machine[] = [];
  readonly clips: string[] = [];
  m: KeeperMachines;
  constructor() {
    mkdirSync(this.qemu);
    for (const name of ['qemu-img', 'qemu-system-x86_64', 'quicksand-net']) writeFileSync(join(this.qemu, name), `#!/bin/sh\nexec '${process.execPath}' '${resolve('tests/fake/qemu.ts')}' ${name} '${this.qemu}' "$@"\n`, { mode: 0o755 });
    this.image('0001');
    const pack = join(this.dir, 'guest-pack'), body = 'DESKMUSTER_PACKED 0123456789abcdef';
    mkdirSync(pack);
    const sha = (s: string) => createHash('sha256').update(s).digest('hex');
    writeFileSync(join(pack, 'pack.cpio'), body);
    writeFileSync(join(pack, 'pack.json'), JSON.stringify({ v: 1, version: '0123456789abcdef', sha256: sha(body), initrd: [sha('initrd.img 9999')] }));
    this.m = this.open();
  }
  image(version: string): string {
    const dir = join(this.dir, 'data', 'images', version);
    mkdirSync(dir, { recursive: true });
    const sha256: Record<string, string> = {};
    for (const f of ['base.qcow2', 'vmlinuz', 'initrd.img']) { writeFileSync(join(dir, f), `${f} ${version}`); sha256[f] = createHash('sha256').update(`${f} ${version}`).digest('hex'); }
    writeFileSync(join(dir, 'image.json'), JSON.stringify({ v: 1, version, append: 'mitigations=auto', sha256 }));
    return dir;
  }
  open(): KeeperMachines {
    const m = new KeeperMachines({ dir: this.machines, script, env: { DESKMUSTER_QEMU: this.qemu, DESKMUSTER_NET: this.qemu } });
    m.onChange = (x) => this.seen.push(x);
    m.onClipboard = (_, text) => this.clips.push(text);
    return m;
  }
  mood(what: string): void { writeFileSync(join(this.qemu, 'mood.txt'), what); }
  read(name: string): string { try { return readFileSync(join(this.qemu, name), 'utf8'); } catch { return ''; } }
  get keeper(): number { return (JSON.parse(readFileSync(join(this.machines, 'keeper.json'), 'utf8')) as { pid: number }).pid; }
  get log(): string { return readFileSync(join(this.machines, 'keeper.log'), 'utf8'); }
  last(id: string): Machine | undefined { return this.seen.findLast((x) => x.id === id); }
  async make(id: string): Promise<Machine> { await this.m.create({ id, spec, display, image: null }); await this.m.start(id); return this.last(id) as Machine; }
}
const fresh = (done: (clean: () => Promise<void>) => void) => { const l = new Lab(); done(async () => { await l.m.close(); rmSync(l.dir, { recursive: true, force: true }); }); return l; };
const all = (dir: string): string => readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => `${f.name}\n${readFileSync(join(f.parentPath, f.name), 'latin1')}`).join('\n');

describe.concurrent('Keeper', { timeout: 20_000 }, () => {
  test('Keep the desktop language across keeper restarts and use Chinese for legacy cards', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await l.m.connect({ relay: 1 });
    for (const language of ['en', 'zh'] as const) {
      await l.m.create({ id: language, language, spec, display, image: null });
      expect(JSON.parse(readFileSync(join(l.machines, language, 'machine.json'), 'utf8')).language).toBe(language);
    }
    await l.m.create({ id: 'legacy', spec, display, image: null });
    await l.m.close();
    const file = join(l.machines, 'legacy', 'machine.json');
    const old = JSON.parse(readFileSync(file, 'utf8'));
    delete old.language;
    writeFileSync(file, JSON.stringify(old));
    l.m = l.open();
    await l.m.connect({ relay: 1 });
    for (const id of ['en', 'zh', 'legacy']) {
      await l.m.start(id);
      const call = l.read('calls.txt').trim().split('\n').filter(line => line.startsWith('qemu-system-')).at(-1);
      expect(call).toContain('dm.language=' + (id === 'en' ? 'en' : 'zh'));
      expect(call).toContain('dm.timezone=' + Intl.DateTimeFormat().resolvedOptions().timeZone);
      await l.m.shutDown(id);
    }
  });

  test('Require explicit clipboard confirmation', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await l.m.connect({ relay: 1 });
    await l.m.create({ id: 'pc-1', spec, display, image: null });
    for (const mood of ['clipboard', 'old', 'clip-busy']) {
      l.mood(mood);
      await l.m.start('pc-1');
      const sent = l.m.setClipboard('pc-1', 'new text');
      if (mood === 'clip-busy') await expect(sent).rejects.toThrow();
      else expect(await sent).toBe(mood === 'clipboard');
      await l.m.shutDown('pc-1');
    }
  });

  test('Boot with a temporary guest pack and leave the original disk intact', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished), original = join(l.image('9999'), 'initrd.img');
    await l.m.connect({ relay: 1 });
    const { agent } = await l.make('pc-1');
    const hello = await fetch(`${agent!.url}/v1/hello`, { headers: { authorization: `Bearer ${agent!.token}` } });
    expect(await hello.json()).toMatchObject({ protocol: 1, daemon: '0.1.0+abc' });
    expect(l.log).toContain('daemon 0.1.0+abc');
    await l.m.shutDown('pc-1');
    expect(readFileSync(original, 'utf8')).toBe('initrd.img 9999');
    expect(readdirSync(join(l.machines, 'pc-1')).sort()).toEqual(['disk.qcow2', 'machine.json', 'serial.log']);
  });

  test('Log unknown boot disks and use the original guest', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished), dir = l.image('9999');
    const path = join(dir, 'image.json');
    const card = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(join(dir, 'initrd.img'), 'another');
    card.sha256['initrd.img'] = createHash('sha256').update('another').digest('hex');
    writeFileSync(path, JSON.stringify(card));
    await l.m.connect({ relay: 1 });
    await l.make('pc-1');
    expect(l.log).toContain('no pack pc-1 made for other images, not 9999');
    expect(l.read('calls.txt').match(/-initrd \S+/g)).toEqual([expect.stringMatching(/\/initrd.img$/)]);
  });

  test('Retry once with the original guest after the failed process exits', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    l.image('9999');
    await l.m.connect({ relay: 1 });
    l.mood('new-broken');
    await l.make('pc-1');
    expect(l.read('calls.txt').match(/-initrd \S+/g)).toEqual([expect.stringMatching(/^-initrd initrd\.img$/), expect.stringMatching(/\/initrd.img$/)]);
    expect(l.log).toContain('daemon 0.1.0, NOCA');
    expect(l.seen.filter(x => x.state === 'on')).toHaveLength(1);
    const first = l.seen.find(x => x.pid)?.pid;
    expect(first && alive(first)).toBe(false);
    await l.m.shutDown('pc-1');
    l.mood('old-protocol');
    await expect(l.m.start('pc-1')).rejects.toMatchObject({ why: 'guest-version' });
    expect(l.read('calls.txt').match(/-initrd /g)).toHaveLength(4);
  });

  test('Skip fallback after cancellation during guest pack startup', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    l.image('9999');
    await l.m.connect({ relay: 1 });
    l.mood('slow');
    const opening = l.make('pc-1').catch((e: Error) => e);
    await until(() => !!l.last('pc-1')?.pid);
    await l.m.shutDown('pc-1');
    expect(await opening).toBeInstanceOf(Error);
    expect(l.read('calls.txt').match(/-initrd \S+/g)).toEqual([expect.stringMatching(/^-initrd initrd\.img$/)]);
    expect(l.last('pc-1')?.state).toBe('off');
  });

  test('Clean up processes and files without exposing tokens', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    expect(await l.m.connect({ relay: 4321 })).toEqual([]);
    const a = await l.make('pc-1');
    expect(l.log).toMatch(/ ready pc-1 \d+ ms/);
    expect(l.log).toMatch(/ size pc-1 \d+ ms/);
    expect(l.log).toMatch(/ hello pc-1 \d+ ms/);
    expect(l.seen.map((x) => [x.state, x.pid !== null, x.agent !== null])).toEqual([['starting', false, false], ['starting', true, false], ['on', true, true]]);
    const hello = await (await fetch(`${a.agent?.url}/v1/hello`, { headers: { authorization: `Bearer ${a.agent?.token}` } })).json() as { model: string };
    expect(hello.model).toBe('http://10.0.2.101:4321');
    expect(l.read('helped.txt')).toContain('"op":"size","w":2560,"h":1440,"scale":1.5');
    expect(l.read('calls.txt')).toContain('mitigations=auto');
    const net = JSON.parse(l.read('net.txt')) as { policy: object; forwards: object[]; internal_ingress: object[] };
    expect(net.forwards).toEqual([{ id: 'relay', direction: 'guest_to_host', host_port: 4321, guest_address: '10.0.2.101', guest_port: 4321 }]);
    expect(net.internal_ingress).toHaveLength(1);
    await l.m.typeText('pc-1', 'copy');
    await until(() => l.clips.length === 1);
    await l.m.joinScreen('pc-1', 'dGlja2V0');
    expect(l.read('qmp.txt')).toContain('get-win32-socket {"info":"dGlja2V0","fdname":"screen"}');
    await l.m.shutDown('pc-1');
    expect(l.last('pc-1')).toMatchObject({ state: 'off', pid: null, agent: null });
    expect(alive(a.pid as number)).toBe(false);
    await l.m.start('pc-1');
    const b = l.last('pc-1') as Machine;
    expect(b.agent?.token).not.toBe(a.agent?.token);
    expect(b.pid).not.toBe(a.pid);
    for (const { agent } of [a, b]) expect(all(l.dir)).not.toContain(agent?.token);
    expect(readdirSync(join(l.machines, 'pc-1')).sort()).toEqual(['disk.qcow2', 'machine.json', 'serial.log']);
    await l.m.remove('pc-1');
    await l.m.remove('pc-1');
    expect(alive(b.pid as number)).toBe(false);
    expect(existsSync(join(l.machines, 'pc-1'))).toBe(false);
    const { keeper } = l;
    await l.m.close();
    await until(() => !alive(keeper));
    expect(readdirSync(l.machines).sort()).toEqual(['images-seen.json', 'keeper.log']);
  });

  test('Reconnect a new backend to running computers', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await l.m.connect({ relay: 1 });
    const a = await l.make('pc-1');
    l.m.detach();
    l.m = l.open();
    expect(await l.m.connect({ relay: 1 })).toEqual([a]);
  });

  test('Detect keeper loss and restart computers', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await l.m.connect({ relay: 1 });
    const a = await l.make('pc-1'), { keeper } = l;
    writeFileSync(join(l.machines, 'pc-1', 'boot-0a.json'), 'x');
    const leftover = join(l.machines, 'pc-1', 'initrd.img');
    writeFileSync(leftover, 'half');
    mkdirSync(join(l.machines, 'pc-half'));
    process.kill(keeper, 'SIGKILL');
    await until(() => l.last('pc-1')?.state === 'off' && !alive(a.pid as number), 15_000);
    expect(l.keeper).not.toBe(keeper);
    expect(existsSync(leftover)).toBe(false);
    expect(existsSync(join(l.machines, 'pc-1', 'boot-0a.json')) || existsSync(join(l.machines, 'pc-half'))).toBe(false);
    await l.m.start('pc-1');
    expect(l.last('pc-1')?.state).toBe('on');
  }, 20_000);

  test('Recover from missing or incomplete images', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished), at = join(l.dir, 'data/images/0001'), away = join(l.dir, 'away');
    await l.m.connect({ relay: 1 });
    renameSync(at, away);
    await expect(l.m.create({ id: 'pc-1', spec, display, image: null })).rejects.toMatchObject({ why: 'no-image' });
    renameSync(away, at);
    renameSync(join(at, 'vmlinuz'), away);
    await expect(l.m.create({ id: 'pc-1', spec, display, image: null })).rejects.toMatchObject({ why: 'no-image' });
    renameSync(away, join(at, 'vmlinuz'));
    await l.m.create({ id: 'pc-1', spec, display, image: null });
    await l.m.start('pc-1');
    expect(l.last('pc-1')?.state).toBe('on');
  });
  test('Clear failed boot logs and preserve orphaned disks', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished), dir = join(l.machines, 'pc-1');
    await l.m.connect({ relay: 1 });
    await l.make('pc-1');
    await l.m.shutDown('pc-1');
    writeFileSync(join(dir, 'serial.log'), 'dm-check-failed 302');
    l.mood('no-whpx');
    await expect(l.m.start('pc-1')).rejects.toMatchObject({ why: 'no-virtualization' });
    expect(l.log).not.toContain('dm-check-failed');
    const pid = l.keeper;
    await l.m.close();
    await until(() => !alive(pid));
    rmSync(join(dir, 'machine.json'));
    l.m = l.open();
    expect(await l.m.connect({ relay: 1 })).toEqual([]);
    expect(readdirSync(l.machines)).toContain('pc-1');
    expect(readFileSync(join(dir, 'serial.log'), 'utf8')).toBe('');
    expect(readFileSync(join(dir, 'disk.qcow2'), 'utf8')).toBe('QFI');
  });

  test('Explain startup failures', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await l.m.connect({ relay: 1 });
    l.mood('full');
    await expect(l.m.create({ id: 'pc-0', spec, display, image: null })).rejects.toMatchObject({ why: 'no-disk' });
    expect(existsSync(join(l.machines, 'pc-0'))).toBe(false);
    l.mood('');
    await l.m.create({ id: 'pc-1', spec, display, image: null });
    for (const [mood, why] of [['no-whpx', 'no-virtualization'], ['broken', 'image'], ['odd', 'unknown'], ['no-net', 'unknown'], ['old-protocol', 'guest-version']] as const) {
      l.mood(mood);
      await expect(l.m.start('pc-1')).rejects.toMatchObject({ why });
      expect(l.last('pc-1')).toMatchObject({ state: 'failed', why, pid: null, agent: null });
    }
    expect(l.read('qmp.txt')).toContain('system_powerdown');
    expect(l.seen.some(m => m.state === 'on')).toBe(false);
    l.mood('');
    const base = join(l.dir, 'data/images/0001/base.qcow2');
    appendFileSync(base, 'x');
    await expect(l.m.start('pc-1')).rejects.toMatchObject({ why: 'image' });
    writeFileSync(base, 'base.qcow2 0001');
    l.mood('old-noca');
    await l.m.start('pc-1');
    expect(l.last('pc-1')?.state).toBe('on');
    await until(() => l.log.includes('daemon 0.1.0, NOCA 0.0.1'));
  });

  test('Send the desktop color on every boot and support legacy images', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished), asked = () => l.read('helped.txt').split('"op":"desk","flag":"plum"').length - 1;
    await l.m.connect({ relay: 1 });
    await l.m.create({ id: 'pc-1', spec, display, image: null, flag: 'plum' });
    await l.m.start('pc-1');
    expect(asked()).toBe(1);
    await l.m.shutDown('pc-1');
    l.mood('old');
    await l.m.start('pc-1');
    expect(asked()).toBe(2);
    expect(l.last('pc-1')?.state).toBe('on');
    expect(l.log).toContain('ValueError: desk');
  });

  test('Distinguish disk exhaustion from guest shutdown', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await l.m.connect({ relay: 1 });
    l.mood('fills');
    await l.make('pc-1').catch(() => {});
    await until(() => l.last('pc-1')?.state === 'failed');
    expect(l.last('pc-1')?.why).toBe('no-disk');
    l.mood('');
    await l.m.start('pc-1');
    process.kill(l.last('pc-1')?.pid as number, 'SIGKILL');
    await until(() => l.last('pc-1')?.state === 'failed');
    expect(l.last('pc-1')?.why).toBe('unknown');
  });

  test('Ignore invalid usage readings and stop idle sampling', { timeout: 40_000 }, async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await l.m.connect({ relay: 1 });
    const seen: (number | null)[] = [];
    for (const [k, mood] of ['balloon', 'balloon-odd', 'plain'].entries()) {
      l.mood(mood);
      const id = `pc-${k + 1}`;
      await l.make(id);
      const got = await l.m.load(id);
      expect(got.machines.map((m) => m.id)).toEqual([id]);
      expect(got.machines[0]?.disk).toBeGreaterThan(0);
      expect(got.disk.total).toBeGreaterThan(got.disk.free);
      expect(got.cpu).toBeGreaterThanOrEqual(0);
      seen.push(got.machines[0]?.used ?? null);
    }
    expect(seen).toEqual([1.5, null, null]);
    const told = (id: string) => l.read('qmp.txt').split('\n').filter((x) => x.startsWith(id) && x.includes('polling-interval')).map((x) => JSON.parse(x.slice(x.indexOf('{'))) as { value: number }).map((x) => x.value);
    await l.m.load('pc-1');
    expect(told('pc-1')).toEqual([2]);
    await until(() => told('pc-1').length === 2, 12_000);
    expect(told('pc-1')).toEqual([2, 0]);
    await l.m.shutDown('pc-1');
    expect((await l.m.load(null)).machines.map((m) => [m.id, m.used])).toEqual([['pc-1', null], ['pc-2', null], ['pc-3', null]]);
  });

  test('Stop or delete a computer during startup', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await l.m.connect({ relay: 1 });
    l.mood('slow');
    await l.m.create({ id: 'pc-1', spec, display, image: null });
    const opening = l.m.start('pc-1').catch((e: Error) => e);
    await until(() => typeof l.last('pc-1')?.pid === 'number');
    await l.m.shutDown('pc-1');
    expect(await opening).toBeInstanceOf(Error);
    expect(l.last('pc-1')?.state).toBe('off');
    const again = l.m.start('pc-1').catch((e: Error) => e);
    await until(() => typeof l.last('pc-1')?.pid === 'number');
    await l.m.remove('pc-1');
    expect(await again).toBeInstanceOf(Error);
    expect(existsSync(join(l.machines, 'pc-1'))).toBe(false);
  });

  test('Handle boot timeouts and kernel failures', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished), dir = join(l.dir, 'other'), seen: Machine[] = [];
    const k = new Keeper({ dir, qemu: l.qemu, net: l.qemu, places: null, leash: () => {}, log: () => {}, patience: { boot: 700, stop: 200 }, images: new Images({ dir: join(l.dir, 'data/images'), ours: false, seen: join(l.dir, 'seen.json') }) });
    k.onChange = (m) => seen.push(m);
    await k.create({ id: 'pc-1', spec, display, image: null });
    l.mood('panic');
    await expect(k.start('pc-1')).rejects.toMatchObject({ why: 'image' });
    l.mood('slow');
    await expect(k.start('pc-1')).rejects.toMatchObject({ why: 'unknown' });
    l.mood('deaf');
    await k.start('pc-1');
    const { pid } = seen.at(-1) as Machine;
    await k.close();
    expect(seen.at(-1)?.state).toBe('off');
    expect(alive(pid as number)).toBe(false);
  });

  test('Keep images until the last computer releases them', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await l.m.connect({ relay: 1 });
    await l.m.create({ id: 'pc-1', spec, display, image: null });
    const old = join(l.dir, 'data/images/0001');
    l.image('0002');
    await l.m.create({ id: 'pc-2', spec, display, image: null });
    expect((JSON.parse(readFileSync(join(l.machines, 'pc-2/machine.json'), 'utf8')) as { image: string }).image).toBe('0002');
    await l.m.remove('pc-2');
    expect(existsSync(old)).toBe(true);
    await l.m.remove('pc-1');
    expect(existsSync(old)).toBe(false);
    expect(existsSync(join(l.dir, 'data/images/0002'))).toBe(true);
  });
});

test('Coalesce concurrent creation requests', async ({ onTestFinished }) => {
  const l = fresh(onTestFinished);
  await l.m.connect({ relay: 1 });
  await Promise.all([l.make('pc-1'), l.make('pc-1')]);
  expect(l.log.match(/created pc-1/g)).toHaveLength(1);
  expect((await l.m.connect({ relay: 1 })).map((m) => m.state)).toEqual(['on']);
});
test('Redact private data from Windows boot diagnostics', () => {
  const exe = String.raw`C:\Users\Alex Lee\AppData\Local\Programs\DeskMuster\resources\qemu\qemu-system-x86_64.exe`;
  const disk = String.raw`C:\Users\Alex Lee\DeskMuster\disk.qcow2`;
  const lines = [
    `${exe}: -accel whpx: failed to initialize whpx: No space left on device`,
    `${exe}: -drive file=${disk},if=none,id=d: Could not open '${disk}': There is not enough space on the disk`,
    `${exe}: -drive file=disk.qcow2,if=none,id=d: Could not open backing file: Image is corrupt`,
    `${exe}: unexpected: ${disk}`,
    `${exe}: Authorization: Bearer example`,
    `${exe}: private-value`,
  ];
  expect(bootLog(lines.join('\r\n'), 'private-value')).toBe([
    'failed to initialize whpx: No space left on device',
    'Could not open <path>: There is not enough space on the disk',
    'Could not open backing file: Image is corrupt',
    '[redacted]', '[redacted]', '[redacted]',
  ].join('\n'));
});

test('Identify causes from QEMU output', () => {
  expect(reason('qemu-system-x86_64.exe: -accel whpx: failed to initialize whpx: No space left on device')).toBe('no-virtualization');
  expect(reason("Could not open 'disk.qcow2': There is not enough space on the disk")).toBe('no-disk');
  expect(reason("qemu: could not open kernel file '../../images/1/vmlinuz': Permission denied")).toBe('image');
  expect(reason('whatever')).toBe('unknown');
  expect(reason('some words\nnet ended')).toBe('network');
});

test('Block IPv6 and local addresses before allowing public traffic', () => {
  expect(rules(['127.0.0.1', '::1', '8.9.10.11'])).toEqual([{ action: 'deny', cidrs: ['::/0', '127.0.0.1/32', '8.9.10.11/32'] }, { action: 'allow', cidrs: ['public'] }]);
});

test('Wait for slots, reclaim abandoned ones and yield to benchmarks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dm-places-')), note = join(dir, '.measuring'), stop = new AbortController();
  try {
    const p = places(dir, note, 10, () => 16);
    const [a] = [await p.claim('a', stop.signal), await p.claim('b', stop.signal)];
    expect(readFileSync(join(dir, 'slots/1/owner.txt'), 'utf8')).toBe(`a\n${process.pid}\n`);
    let got = false;
    const third = p.claim('c', stop.signal).then((x) => { got = true; return x; });
    await new Promise((ok) => setTimeout(ok, 60));
    expect(got).toBe(false);
    writeFileSync(note, '');
    a.free();
    await new Promise((ok) => setTimeout(ok, 60));
    expect(got).toBe(false);
    rmSync(note);
    writeFileSync(join(dir, 'trial.pid'), String(process.pid));
    await new Promise((ok) => setTimeout(ok, 60));
    expect(got).toBe(false);
    const dead = spawnSync('true').pid;
    writeFileSync(join(dir, 'trial.pid'), String(dead));
    (await third).hold(dead);
    await p.claim('d', stop.signal);
    expect(statSync(join(dir, 'slots/1')).isDirectory()).toBe(true);
    const waiting = p.claim('e', stop.signal).catch(() => 'stopped');
    stop.abort();
    expect(await waiting).toBe('stopped');
  } finally { stop.abort(); rmSync(dir, { recursive: true, force: true }); }
});

describe('Custom images', { timeout: 15000 }, () => {
  const id = 'pc-own';
  const importDisk = async (l: Lab, mood = '') => {
    await l.m.connect({ relay: 4321 });
    l.mood(mood);
    const image = join(l.dir, 'my,disk.img');
    if (mood !== 'missing') writeFileSync(image, Buffer.alloc(4096, 1));
    return l.m.create({ id, spec, display, image, ...(mood === 'hold-desk' && { flag: 'teal' as const }) });
  };
  const step = (l: Lab) => l.last(id)?.setup?.stage;

  test('Prioritize permission checks and retain only safe serial output', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await importDisk(l);
    l.mood('denied-race');
    await expect(l.m.start(id)).rejects.toMatchObject({ issue: 'secure' });
    expect(l.log).toContain('dm-check-failed 302');
    expect(l.log).toContain('reboot: Power down');
    expect(l.log).not.toMatch(/old line|sample-name|other-user|not-a-real-token|[\w-]{43}/);
  });

  test('Ignore network exit after guest shutdown', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await importDisk(l);
    l.mood('guest-off');
    await expect(l.m.start(id)).rejects.toMatchObject({ issue: 'check' });
    expect(l.log).not.toMatch(/net ended|sample-name|[\w-]{43}/);
  });

  test('Report network loss when networking exits first', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await importDisk(l);
    l.mood('net-first');
    await expect(l.m.start(id)).rejects.toMatchObject({ why: 'network' });
  });

  test('Report early installer exit as a startup failure', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await expect(importDisk(l, 'install-exit')).rejects.toMatchObject({ issue: 'launch' });
  });

  test('Keep the source read-only and preserve account and kernel choices', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    const created = importDisk(l, 'users');
    await until(() => !!l.last(id)?.setup?.users);
    expect(l.last(id)?.setup?.users).toEqual(['alice', 'bob']);
    await expect(l.m.chooseUser(id, 'root')).rejects.toMatchObject({ issue: 'account' });
    await l.m.chooseUser(id, 'bob');
    await created;
    expect(step(l)).toBe('check');
    expect(l.log).toContain('mirror pc-own tuna');
    expect(l.seen.flatMap((x) => x.setup?.download ?? [])).toEqual([{ done: 300000, total: 0 }, { done: 120000000, total: 324000000 }]);
    expect(l.seen.some((x) => x.setup?.unpack)).toBe(true);
    expect(l.seen.every((x) => x.agent === null && x.pid === null)).toBe(true);
    expect(JSON.parse(l.read('net.txt'))).toMatchObject({ internal_ingress: [], forwards: [], policy: { egress: rules([]).map((x) => ({ ...x, cidrs: expect.arrayContaining(x.cidrs) })) } });
    expect(readdirSync(join(l.machines, id)).sort()).toEqual(['disk.qcow2', 'machine.json', 'removing']);
    expect(readFileSync(join(l.dir, 'my,disk.img'))).toEqual(Buffer.alloc(4096, 1));
    renameSync(join(l.dir, 'my,disk.img'), join(l.dir, 'moved'));
    await l.m.start(id);
    expect(existsSync(join(l.machines, id, 'removing'))).toBe(false);
    expect(JSON.parse(readFileSync(join(l.machines, id, 'machine.json'), 'utf8'))).toMatchObject({ own: true, imported: true });
    expect(await l.m.remove(id, true)).toMatchObject({ state: 'on', spec, own: true, imported: true });
    expect((await l.m.connect({ relay: 4321 }))[0]).toMatchObject({ state: 'on', imported: true });
    await l.m.shutDown(id);
    const pid = l.keeper;
    await l.m.close();
    await until(() => !alive(pid));
    l.m = l.open();
    expect(await l.m.connect({ relay: 4321 })).toMatchObject([{ id, state: 'off', imported: true }]);
    l.image('0002');
    await l.m.start(id);
    expect(l.last(id)?.state).toBe('on');
    expect(l.read('calls.txt')).not.toContain('0002/vmlinuz');
    await l.m.remove(id);
    expect(existsSync(join(l.machines, id))).toBe(false);
  });

  test('Report source access errors without exposing paths', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await expect(importDisk(l, 'path')).rejects.toMatchObject({ issue: 'launch' });
    expect(l.log).toContain('Could not open');
    expect(l.log).toContain('The system cannot find the file specified.');
    expect(l.log).not.toMatch(/keeper a,b|my,disk|filename/);
    expect(existsSync(join(l.machines, id))).toBe(false);
  });

  for (const [mood, why] of [
    ['halt', 'launch'], ['missing', 'missing'], ['noble-missing', 'compat'], ['unsupported', 'system'], ['desktop-failed', 'desktop'], ['sudo', 'secure'],
    ['power', 'stopped'], ['offline', 'network'], ['small', 'no-disk'], ['full', 'no-disk'], ['no-net', 'network'],
  ] as const) test(`Remove incomplete installations after ${mood}`, async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await expect(importDisk(l, mood)).rejects.toMatchObject(['network', 'no-disk'].includes(why) ? { why } : { issue: why });
    expect(existsSync(join(l.machines, id))).toBe(false);
    expect(await l.m.connect({ relay: 4321 })).toEqual([]);
    if (mood === 'small') expect(l.last(id)?.setup).toMatchObject({ short: 3, host: false });
    if (mood === 'unsupported') expect(l.last(id)?.setup?.os).toBe('ubuntu 22.04');
  });

  for (const mood of ['noble', 'gnome', 'headless']) test(`Verify both boots without Xfce in ${mood}`, async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await importDisk(l, mood);
    expect(l.seen.some((m) => m.setup?.os === (mood === 'noble' ? 'ubuntu 24.04' : 'debian 13'))).toBe(true);
    expect(l.seen.some((m) => m.setup?.stage === 'desktop' && m.setup.addDesktop)).toBe(true);
    expect(l.read('calls.txt')).toContain('name=opt/dm/linuxmint.asc,file=linuxmint.asc');
    expect(l.log).toContain('mirror pc-own ' + (mood === 'noble' ? 'ubuntu' : 'tuna'));
    expect(l.seen.some((m) => m.setup?.download?.total === 324000000)).toBe(true);
    await l.m.start(id);
    expect(l.last(id)?.state).toBe('on');
    await l.m.shutDown(id);
    await l.m.start(id);
    expect(l.read('helped.txt').match(/"op":"verify"/g)).toHaveLength(2);
    await l.m.remove(id);
    expect(existsSync(join(l.machines, id))).toBe(false);
  });

  for (const how of ['offline', 'denied', 'unchecked']) test(`Withhold unverified computers and clean disks on restart for ${how}`, async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await importDisk(l);
    if (how !== 'offline') {
      l.mood(how);
      await expect(l.m.start(id)).rejects.toMatchObject({ issue: 'secure' });
      expect(l.last(id)).toMatchObject({ state: 'failed', pid: null, agent: null });
    }
    expect(l.seen.every((m) => m.state !== 'on' && !m.agent)).toBe(true);
    expect(existsSync(join(l.machines, id, 'removing'))).toBe(true);
    const pid = l.keeper;
    await l.m.close();
    await until(() => !alive(pid));
    l.m = l.open();
    expect(await l.m.connect({ relay: 4321 })).toEqual([]);
    expect(existsSync(join(l.machines, id))).toBe(false);
    expect(readFileSync(join(l.dir, 'my,disk.img'))).toEqual(Buffer.alloc(4096, 1));
  });

  test('Recheck the source after installation', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await expect(importDisk(l, 'changed-end')).rejects.toMatchObject({ issue: 'changed' });
    expect(existsSync(join(l.machines, id))).toBe(false);
  });

  test('Separate removable settings from unsupported settings before copying', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await expect(importDisk(l, 'old-hook')).rejects.toMatchObject({ issue: 'secure' });
    expect(l.seen.map(m => m.setup)).toEqual(expect.arrayContaining([
      { stage: 'copy', removed: { count: 1, paths: ['/etc/udev/rules.d/local.rules'] } },
      { stage: 'copy', unsafe: { path: '/etc/pam.d/common-session', reason: 'path' } },
    ]));
    expect(existsSync(join(l.machines, id))).toBe(false);
  });

  test('Cancel during wallpaper setup before marking delivery', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await importDisk(l, 'hold-desk');
    const start = expect(l.m.start(id)).rejects.toMatchObject({ why: 'unknown' });
    await until(() => l.read('helped.txt').includes('"op":"desk"'));
    expect(l.read('helped.txt')).toContain('"op":"verify"');
    expect(await l.m.remove(id, true)).toBe('removed');
    await start;
    expect(l.seen.some(m => m.imported)).toBe(false);
    expect(existsSync(join(l.machines, id))).toBe(false);
  });

  test('Retain cleanup markers if computer records cannot be saved', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    await importDisk(l);
    const dir = join(l.machines, id), path = join(dir, 'machine.json');
    const before = readFileSync(path, 'utf8');
    mkdirSync(path + '.' + l.keeper + '.tmp');
    await expect(l.m.start(id)).rejects.toMatchObject({ issue: 'record' });
    expect(l.read('helped.txt')).toContain('"op":"verify"');
    expect(l.seen.every((m) => !m.imported && m.state !== 'on' && !m.agent)).toBe(true);
    expect(l.last(id)).toMatchObject({ state: 'failed', pid: null });
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(existsSync(join(dir, 'removing'))).toBe(true);
    expect(await l.m.remove(id, true)).toBe('removed');
    expect(existsSync(dir)).toBe(false);
  });

  test('Recheck permissions on the second boot', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    l.image('9999');
    await importDisk(l);
    await l.m.start(id);
    await l.m.shutDown(id);
    l.mood('unchecked');
    await expect(l.m.start(id)).rejects.toMatchObject({ issue: 'secure' });
    expect(l.last(id)).toMatchObject({ state: 'failed', pid: null, agent: null });
    expect(l.read('helped.txt').match(/"op":"verify"/g)).toHaveLength(2);
    l.mood('denied');
    await expect(l.m.start(id)).rejects.toMatchObject({ issue: 'secure' });
    expect(l.last(id)).toMatchObject({ state: 'failed', pid: null, agent: null });
    expect(l.read('calls.txt').match(/-initrd \S+/g)?.map(arg => arg === '-initrd initrd.img')).toEqual([false, false, true, true]);
    await l.m.remove(id);
  });

  test('Release disk and network on installer timeout', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished), image = join(l.dir, 'raw.img');
    const k = new Keeper({ dir: l.machines, qemu: l.qemu, net: l.qemu, places: null, leash: () => {}, log: () => {},
      patience: { boot: 300, stop: 200 }, images: new Images({ dir: join(l.dir, 'data/images'), ours: false, seen: join(l.dir, 'seen.json') }) });
    writeFileSync(image, Buffer.alloc(1024));
    l.mood('hang');
    await expect(k.create({ id, spec, display, image })).rejects.toMatchObject({ issue: 'timeout' });
    expect(k.busy).toBe(false);
    expect(existsSync(join(l.machines, id))).toBe(false);
    await k.close();
  });

  test('Clean up installation resources after backend disconnect', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    const making = importDisk(l, 'installing');
    const rejected = expect(making).rejects.toMatchObject({ why: 'unknown' });
    await until(() => step(l) === 'install');
    const net = JSON.parse(l.read('net.txt')) as { qemu_expected_parent_pid: number };
    expect(net.qemu_expected_parent_pid).toBe(l.keeper);
    l.m.detach();
    await rejected;
    await until(() => !existsSync(join(l.machines, id)));
    l.m = l.open();
    expect(await l.m.connect({ relay: 4321 })).toEqual([]);
    expect(l.read('calls.txt')).not.toContain('opt/deskmuster/boot');
  });

  test('Wait for installer and network shutdown before deleting a cancelled copy', async ({ onTestFinished }) => {
    const l = fresh(onTestFinished);
    const making = importDisk(l, 'installing');
    const rejected = expect(making).rejects.toMatchObject({ issue: 'cancelled' });
    await until(() => step(l) === 'install');
    await l.m.remove(id);
    await rejected;
    expect(existsSync(join(l.machines, id))).toBe(false);
    expect(l.read('calls.txt')).not.toContain('opt/deskmuster/boot');
  });
});
