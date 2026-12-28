import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { afterEach, expect, test } from 'vitest';
import { remake } from '../../src/backend/real/preview.ts';
import { Rig } from '../fake/start.ts';

const block = (kind: string, data: Buffer) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length); b.write(kind, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
const head = (w: number, h: number, more = 0) => { const b = Buffer.alloc(13); b.writeUInt32BE(w); b.writeUInt32BE(h, 4); b.set([8, 2, 0, 0, more], 8); return block('IHDR', b); };
const SIGN = Buffer.from('89504e470d0a1a0a', 'hex'), END = block('IEND', Buffer.alloc(0));
const red = (w: number, h: number) => block('IDAT', deflateSync(Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, Buffer.from([200, 10, 10]))])))));
const NOTE = block('tEXt', Buffer.from('Comment\0embedded metadata'));
const good = Buffer.concat([SIGN, head(30, 20), NOTE, red(30, 20), END]);
const huge = Buffer.concat([SIGN, head(60_000, 60_000), red(30, 20), END]);

let dir = '', rig: Rig | undefined;
afterEach(async () => { await rig?.end(); rig = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ''; });

test('Preserve colors and remove embedded data when encoding', () => {
  dir = mkdtempSync(join(tmpdir(), 'dm-preview-'));
  const from = join(dir, 'a.png'), to = join(dir, 'b.png');
  writeFileSync(from, good);
  remake(from, to);
  const made = readFileSync(to);
  expect([made.readUInt32BE(16), made.readUInt32BE(20)]).toEqual([30, 20]);
  expect(made.includes('embedded metadata') || made.includes('tEXt')).toBe(false);
  remake(to, from);
  expect(readFileSync(from).equals(made)).toBe(true);
});

test('Crop sheet margins and pad wide previews only', () => {
  dir = mkdtempSync(join(tmpdir(), 'dm-preview-'));
  const from = join(dir, 'a.png'), to = join(dir, 'b.png');
  const page = (ink: boolean) => { const p = new PNG({ width: 1000, height: 1400 }); p.data.fill(255); if (ink) for (let y = 120; y < 220; y++) for (let x = 90; x < 410; x++) p.data.set([20, 20, 20], (y * 1000 + x) * 4); return PNG.sync.write(p); };
  const size = () => { const { width, height, data } = PNG.sync.read(readFileSync(to)); let ink = 0; for (let i = 0; i < data.length; i += 4) if (data[i] === 20) ink += 1; return { width, height, ink }; };
  writeFileSync(from, page(true));
  remake(from, to, true);
  expect(size()).toEqual({ width: 374, height: 224, ink: 32_000 });
  remake(from, to);
  expect(size()).toEqual({ width: 1000, height: 1400, ink: 32_000 });
  writeFileSync(from, page(false));
  remake(from, to, true);
  expect(size()).toEqual({ width: 1000, height: 1400, ink: 0 });
});

test('Reject malformed, oversized and disguised images', () => {
  dir = mkdtempSync(join(tmpdir(), 'dm-preview-'));
  const from = join(dir, 'a.png'), to = join(dir, 'b.png');
  const cases: [string, Buffer][] = [
    ['empty', Buffer.alloc(0)], ['invalid format', Buffer.from('<svg onload=alert(1)>'.repeat(10))], ['truncated', good.subarray(0, 70)], ['huge dimensions', huge],
    ['conflicting sizes', Buffer.concat([SIGN, head(30, 20), head(60_000, 60_000), red(30, 20), END])],
    ['interlaced', Buffer.concat([SIGN, head(30, 20, 1), red(30, 20), END])],
    ['trailing payload', Buffer.concat([good, Buffer.from('trailing data')])],
    ['missing rows', Buffer.concat([SIGN, head(30, 20), red(30, 3), END])], ['extra rows', Buffer.concat([SIGN, head(30, 20), red(30, 900), END])],
    ['invalid compressed data', Buffer.concat([SIGN, head(30, 20), block('IDAT', Buffer.from('uncompressed data')), END])],
    ['oversized file', Buffer.concat([good, Buffer.alloc(13_000_000)])],
  ];
  for (const [name, bytes] of cases) { writeFileSync(from, bytes); expect(() => { remake(from, to); }, name).toThrow(); }
  expect(existsSync(to)).toBe(false);
});

test.each([['corrupt', Buffer.from('not an image')], ['oversized', huge]])('Save completed work despite a %s preview', async (_, picture) => {
  rig = await Rig.make(1);
  rig.w.picture = picture;
  await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(rig.is('Long draft A', 'done'));
  const t = rig.task('Long draft A');
  expect(t?.result?.preview).toBe('');
  const out = join(rig.dir, 'out');
  mkdirSync(out);
  expect(await rig.b.save((t?.files ?? []).map((f) => f.id), out)).toEqual({ ok: true });
  expect(readdirSync(out).length).toBe(t?.files.length);
});

test('Expose only re-encoded files to the window', async () => {
  rig = await Rig.make(1);
  rig.w.picture = good;
  await rig.add('Prepare Long draft A', 'Long draft A');
  await rig.until(rig.is('Long draft A', 'done'));
  const { media } = rig.b, files = readdirSync(media, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
  expect(files).toEqual([join(media, rig.task('Long draft A')?.result?.preview ?? 'missing')]);
  expect(readFileSync(files[0] as string).includes('embedded metadata')).toBe(false);
});
