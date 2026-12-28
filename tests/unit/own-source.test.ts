import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { conversation, drive, type Import } from '../../src/keeper/own.ts';
import { bootLog } from '../../src/keeper/reason.ts';
import { setupEn } from '../../src/text/setup-en.ts';
import { source } from '../../src/keeper/source.ts';
import type { Setup } from '../../src/backend/machines/index.ts';

vi.mock(import('node:fs/promises'), async (original) => {
  const real = await original();
  return { ...real, open: vi.fn(real.open) };
});
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'own-format-')); });
afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });
const inspect = async (ext: string, data: Buffer) => {
  const path = join(dir, 'disk.' + ext);
  writeFileSync(path, data);
  const src = await source(path, new AbortController().signal, () => {});
  try { await src.verify(); return src.driver; } finally { await src.release(); }
};

test('Reject snapshots, external data, encryption and split images', async () => {
  const q = Buffer.alloc(512);
  q.writeUInt32BE(0x514649fb); q.writeUInt32BE(3, 4);
  expect(await inspect('qcow2', q)).toBe('qcow2');
  expect(await inspect('ImG', q)).toBe('raw');
  q.writeUInt32BE(4, 76);
  await expect(inspect('qcow2', q)).rejects.toMatchObject({ issue: 'chain' });
  q.writeUInt32BE(0, 76); q.writeUInt32BE(5, 16);
  await expect(inspect('qcow2', q)).rejects.toMatchObject({ issue: 'chain' });
  q.writeUInt32BE(1, 32);
  await expect(inspect('qcow2', q)).rejects.toMatchObject({ issue: 'encrypted' });
  const d = Buffer.alloc(512);
  d.writeUInt32LE(0xbeda107f, 64); d.writeUInt32LE(1, 76);
  expect(await inspect('vdi', d)).toBe('vdi');
  d.writeUInt32LE(4, 76);
  await expect(inspect('vdi', d)).rejects.toMatchObject({ issue: 'chain' });
  const v = Buffer.alloc(1024);
  v.write('KDMV'); v.writeUInt32LE(1, 4); v.writeBigUInt64LE(10n, 12); v.writeBigUInt64LE(1n, 28); v.writeBigUInt64LE(1n, 36);
  v.write('parentCID=ffffffff\ncreateType="monolithicSparse"\nRW 10 SPARSE "disk.vmdk"\n', 512);
  expect(await inspect('vmdk', v)).toBe('vmdk');
  v.write('parentFileNameHint="another.vmdk"\n', v.indexOf(0, 512));
  await expect(inspect('vmdk', v)).rejects.toMatchObject({ issue: 'chain' });
  await expect(inspect('iso', q)).rejects.toMatchObject({ issue: 'format' });
});

const make = (capacity: bigint, desc: string, sectors = 1n, after = '') => {
  const b = Buffer.alloc(512 + Number(sectors) * 512 + 1024);
  b.write('KDMV'); b.writeUInt32LE(1, 4); b.writeUInt32LE(3, 8); b.writeBigUInt64LE(capacity, 12); b.writeBigUInt64LE(128n, 20);
  b.writeBigUInt64LE(1n, 28); b.writeBigUInt64LE(sectors, 36);
  b.write(desc, 512); if (after) b.write(after, 512 + Number(sectors) * 512); return b;
};
const good = 'parentCID=ffffffff\ncreateType="monolithicSparse"\nRW 2048 SPARSE "disk.vmdk"\n';
test('Accept a single sparse disk', async () => { expect(await inspect('vmdk', make(2048n, good))).toBe('vmdk'); });
test('Reject zero capacity before QEMU follows a descriptor', async () => { await expect(inspect('vmdk', make(0n, good.replace('disk.vmdk', '..\\\\other\\\\disk.vmdk')))).rejects.toMatchObject({ issue: 'chain' }); });
test('Accept a renamed sparse disk', async () => { expect(await inspect('vmdk', make(2048n, good.replace('disk.vmdk', 'old-name.vmdk')))).toBe('vmdk'); });
test('Reject a misleading createType in a comment', async () => { await expect(inspect('vmdk', make(0n, '# createType="monolithicFlat"\n' + good))).rejects.toMatchObject({ issue: 'chain' }); });
test('Reject extents beyond the declared length', async () => {
  const head = '# createType="monolithicFlat"\n' + good; const full = head + '#'.repeat(511 - head.length) + '\n';
  await expect(inspect('vmdk', make(0n, full, 1n, 'RW 8 FLAT "another.txt" 0\n'))).rejects.toMatchObject({ issue: 'chain' });
});

test.each(['../other.vmdk', 'other/drive.vmdk', 'C:drive.vmdk', 'disk.bin'])('Require a single local VMDK filename for %s', async name => {
  await expect(inspect('vmdk', make(2048n, good.replace('disk.vmdk', name)))).rejects.toMatchObject({ issue: 'chain' });
});

test.each([good.replace('ffffffff', '12345678'), good + 'parentCID=12345678\n', good + 'RW 10 SPARSE "second.vmdk"\n', good.replace('2048', '1024')])('Reject VMDK parents, conflicting fields and split volumes in case %#', async desc => {
  await expect(inspect('vmdk', make(2048n, desc))).rejects.toMatchObject({ issue: 'chain' });
});

test('Reject qcow2 backing files, external data and dependent VDI disks', async () => {
  const q = Buffer.alloc(512);
  q.writeUInt32BE(0x514649fb); q.writeUInt32BE(3, 4);
  q.writeBigUInt64BE(256n, 8);
  await expect(inspect('qcow2', q)).rejects.toMatchObject({ issue: 'chain' });
  q.writeBigUInt64BE(0n, 8); q.writeBigUInt64BE(5n, 72);
  await expect(inspect('qcow2', q)).rejects.toMatchObject({ issue: 'chain' });
  const d = Buffer.alloc(512);
  d.writeUInt32LE(0xbeda107f, 64);
  for (const type of [3, 4]) {
    d.writeUInt32LE(type, 76);
    await expect(inspect('vdi', d)).rejects.toMatchObject({ issue: 'chain' });
  }
  await expect(inspect('raw', q)).rejects.toMatchObject({ issue: 'format' });
  expect(await inspect('img', q)).toBe('raw');
});

test('Detect VHDX parents from metadata', async () => {
  const b = Buffer.alloc(2048 * 1024);
  b.write('vhdxfile');
  for (const offset of [192, 256]) {
    const at = offset * 1024 + 16;
    b.write('regi', at - 16); b.writeUInt32LE(1, at - 8);
    b.writeUInt32LE(1024 * 1024, at + 24);
    b.write('06a27c8b90479a4bb8fe575f050f886e', at, 'hex');
    b.writeBigUInt64LE(1048576n, at + 16);
  }
  b.write('metadata', 1048576); b.writeUInt16LE(1, 1048576 + 10);
  b.writeUInt32LE(8, 1048576 + 52);
  b.write('3767a1ca36fa434db3b633f0aa44e76b', 1048576 + 32, 'hex');
  b.writeUInt32LE(65536, 1048576 + 48);
  expect(await inspect('vhdx', b)).toBe('vhdx');
  b.writeUInt32LE(2, 1048576 + 65536 + 4);
  await expect(inspect('vhdx', b)).rejects.toMatchObject({ issue: 'chain' });
  b.writeUInt32LE(0, 1048576 + 65536 + 4);
  b.writeUInt16LE(2, 1048576 + 10);
  b.copy(b, 1048576 + 64, 1048576 + 32, 1048576 + 64);
  await expect(inspect('vhdx', b)).rejects.toMatchObject({ issue: 'format' });
});

test.each(['raw', 'qcow2', 'vdi', 'vmdk', 'vhdx'] as const)('Open the source read-only as %s without format detection', (driver) => {
  const filename = 'original,1.img', args = drive('original', driver, filename);
  expect(args[0]).toBe('-blockdev');
  expect(JSON.parse(args[1]!)).toEqual({
    driver, 'node-name': 'original', 'read-only': true, file: { driver: 'file', filename, 'read-only': true },
    ...(['qcow2', 'vmdk'].includes(driver) ? { backing: null } : {}),
  });
});

test('Distinguish unsupported paths from installer launch failures', () => {
  expect(setupEn.failed('PC', 'Start', 'path', '')).toContain('Move the image to a folder with an English name, such as D:\\images, then try again.');
  expect(setupEn.failed('PC', 'Start', 'launch', '')).toContain('couldn’t start');
});

test('Keep QEMU errors without commands or paths', () => {
  const path = String.raw`C:\Users\sample-name\sample-name,Image.qcow2`;
  const exe = String.raw`C:\Users\sample-name\Tools\qemu-system-x86_64.exe`;
  const log = bootLog(`${exe}: -blockdev ${drive('original', 'qcow2', path)[1]}: Could not open '${path}': The system cannot find the file specified.\r\nWHPX: No accelerator found`);
  expect(log).toBe('Could not open <path>: The system cannot find the file specified.\nWHPX: No accelerator found');
  expect(bootLog(`qemu: could not open kernel file '${path}': No such file or directory`)).not.toContain('sample-name');
  expect(bootLog(`unexpected: ${path}`)).not.toContain('sample-name');
  expect(bootLog('Authorization: Bearer example\nWHPX: No accelerator found')).toBe('[redacted]\nWHPX: No accelerator found');
});

test('Stop on locked or modified sources', async () => {
  const path = join(dir, 'old.img');
  writeFileSync(path, Buffer.alloc(1024));
  const get = () => source(path, new AbortController().signal, () => {});
  vi.mocked(fs.open).mockRejectedValueOnce(Object.assign(new Error(), { code: 'EBUSY' }));
  await expect(get()).rejects.toMatchObject({ issue: 'busy' });
  const src = await get();
  appendFileSync(path, 'x');
  await expect(src.verify()).rejects.toMatchObject({ issue: 'changed' });
  await src.release();
  expect(readFileSync(path).length).toBe(1025);
});

test('Stop at detection on Ubuntu 24.04 compatibility errors', () => {
  const seen: Setup[] = [];
  const job: Import = { report: (s) => seen.push(s), stop: new AbortController(), choose: null, reserve: () => 0 };
  const step = conversation(job, 40, () => {}, () => {});
  step('ready');
  step('system ubuntu 24.04');
  expect(() => step('fail compat')).toThrow(expect.objectContaining({ issue: 'compat' }));
  expect(seen.at(-1)).toEqual({ stage: 'system', os: 'ubuntu 24.04' });
});

test('Check space on both disks in protocol order', () => {
  const seen: Setup[] = [], sent: string[] = [], waits: number[] = [];
  const job: Import = { report: (s) => seen.push(s), stop: new AbortController(), choose: null, reserve: () => 2.1 * 2 ** 30 };
  const run = () => conversation(job, 40, (s) => sent.push(s), (n) => waits.push(n));
  expect(() => run()('done')).toThrow();
  expect(() => run()('fail /tmp/secret')).toThrow('machine: image');
  expect(() => run()('fail runtime')).toThrow(expect.objectContaining({ issue: 'runtime' }));
  const step = run();
  ['ready', 'system debian 13', 'desktop', 'users office'].forEach(step);
  expect(() => step('need 1234567890')).toThrow('no-disk');
  expect(seen.at(-1)).toEqual({ stage: 'copy', host: true, short: 3 });
  expect(sent).toEqual(['office']);
  expect(waits.every((s) => s > 0 && s <= 1800)).toBe(true);
});

test('Accept download progress only during installation and omit image URLs', () => {
  const seen: Setup[] = [], mirrors: string[] = [], waits: number[] = [];
  const job: Import = { report: (s) => seen.push(s), stop: new AbortController(), choose: null, reserve: () => 0, mirror: (m) => mirrors.push(m) };
  const run = () => conversation(job, 40, () => {}, (n) => waits.push(n));
  expect(() => run()('download 1 2')).toThrow();
  const step = run();
  ['ready', 'system debian 13', 'desktop', 'users office', 'need 30000', 'install', 'mirror original', 'download 123 0', 'download 15 0'].forEach(step);
  expect(waits.slice(-2)).toEqual([900, 300]);
  expect(seen.at(-1)).toEqual({ stage: 'install', download: { done: 123, total: 0 } });
  expect(() => step('mirror https://private.example')).toThrow();
  expect(mirrors).toEqual(['original']);
});

describe('Installer download timers', () => {
  const minute = 60_000;
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }); });
  afterEach(() => { vi.useRealTimers(); });

  function start() {
    const job: Import = { report: () => {}, stop: new AbortController(), choose: null, reserve: () => 0 };
    let timer: NodeJS.Timeout;
    const expired = vi.fn();
    const step = conversation(job, 40, () => {}, (seconds, why = 'timeout') => {
      clearTimeout(timer);
      timer = setTimeout(() => expired(why), seconds * 1000);
    });
    ['ready', 'system debian 13', 'desktop', 'users office', 'need 30000', 'install'].forEach(step);
    return { step, expired };
  }

  test('Allow 14 minutes for repository setup', () => {
    const { step, expired } = start();
    vi.advanceTimersByTime(8 * minute);
    step('mirror debian');
    vi.advanceTimersByTime(6 * minute);
    step('download 1 2');
    vi.advanceTimersByTime(4 * minute);
    step('download 2 2');
    step('unpack');
    step('secure');
    expect(step('done')).toBe(true);
    expect(expired).not.toHaveBeenCalled();
  });

  test('Allow slow downloads with steady progress', () => {
    const { step, expired } = start();
    for (let i = 1; i <= 10; i++) {
      vi.advanceTimersByTime(4 * minute);
      step(`download ${i} 10`);
    }
    step('unpack');
    vi.advanceTimersByTime(14 * minute);
    step('secure');
    expect(step('done')).toBe(true);
    expect(expired).not.toHaveBeenCalled();
  });

  test.each([0, 120])('Ignore mirror changes and stale progress at %i bytes', done => {
    const { step, expired } = start();
    vi.advanceTimersByTime(minute);
    step(`download ${done} 0`);
    vi.advanceTimersByTime((done ? 4 : 13) * minute);
    step('mirror debian');
    step('download 0 1000');
    step(`download ${done} 1000`);
    vi.advanceTimersByTime(minute - 1);
    expect(expired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(expired).toHaveBeenCalledWith('timeout');
  });

  test('Enforce a three-hour download limit', () => {
    const { step, expired } = start();
    for (let i = 1; i < 180; i++) {
      vi.advanceTimersByTime(minute);
      step(`download ${i} 500`);
    }
    vi.advanceTimersByTime(minute - 1);
    expect(expired).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(expired).toHaveBeenCalledWith('download-limit');
    expect(setupEn.failed('Office', setupEn.installing, 'download-limit', '')).toContain('3 hours');
  });

  test('Give unpacking a separate 15 minutes and reject repeats', () => {
    const { step, expired } = start();
    for (let i = 1; i <= 44; i++) {
      vi.advanceTimersByTime(4 * minute);
      step(`download ${i} 44`);
    }
    step('unpack');
    vi.advanceTimersByTime(15 * minute - 1);
    expect(expired).not.toHaveBeenCalled();
    expect(() => step('unpack')).toThrow(expect.objectContaining({ issue: 'stopped' }));
    vi.advanceTimersByTime(1);
    expect(expired).toHaveBeenCalledWith('timeout');
  });
});

test('Exclude home paths, traversal and control characters from records', () => {
  const seen: Setup[] = [];
  for (const bad of ['/home/office/name', '/etc/../private', '/usr/lib/name\nline', '/etc/\u202Ehidden']) {
    const step = conversation({ report: s => seen.push(s), stop: new AbortController(), choose: null, reserve: () => 0 }, 40, () => {}, () => {});
    ['ready', 'system debian 13', 'desktop', 'users office', 'need 30000'].forEach(step);
    expect(() => step('removed ' + Buffer.from(bad).toString('hex'))).toThrow(expect.objectContaining({ issue: 'secure' }));
  }
  expect(seen.some(s => s.removed || s.unsafe)).toBe(false);
});

test.each(['install', 'unsafe'] as const)('Report the first three removals once and preserve later %s', next => {
  const seen: Setup[] = [];
  const step = conversation({ report: s => seen.push(s), stop: new AbortController(), choose: null, reserve: () => 0 }, 40, () => {}, () => {});
  ['ready', 'system debian 13', 'desktop', 'users office', 'need 30000'].forEach(step);
  const paths = Array.from({ length: 14 }, (_, i) => '/etc/udev/rules.d/' + i + '.rules');
  for (const path of paths) step('removed ' + Buffer.from(path).toString('hex'));
  if (next === 'install') step(next);
  else expect(() => step('unsafe path ' + Buffer.from('/etc/pam.d/login').toString('hex'))).toThrow(expect.objectContaining({ issue: 'secure' }));
  expect(seen.flatMap(s => s.removed ?? [])).toEqual([{ count: 14, paths: paths.slice(0, 3) }]);
  if (next === 'install') expect(seen.at(-1)?.stage).toBe('install');
  else expect(seen.at(-1)?.unsafe?.path).toBe('/etc/pam.d/login');
});
