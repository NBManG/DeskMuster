/** Validate and re-encode guest images before passing them to the window. */
import { readFileSync, statSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { PNG } from 'pngjs';
import { writeWhole } from '../../wire/whole.ts';

const LONGEST = 2000, HEAVIEST = 12_000_000;
export const SCREEN = 2560;
const PARTS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const SIGN = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function look(png: Buffer, longest = LONGEST): { width: number; height: number } {
  if (png.length < 45 || !png.subarray(0, 8).equals(SIGN)) throw new Error('not a png');
  const packed: Buffer[] = [];
  // Reject repeated dimensions so a later header cannot override the size check.
  for (let at = 8, first = true; at < png.length; first = false) {
    if (at + 12 > png.length) throw new Error('cut short');
    const long = png.readUInt32BE(at), kind = png.toString('latin1', at + 4, at + 8);
    if ((kind === 'IHDR') !== first || (first && long !== 13)) throw new Error('bad header');
    if (at + 12 + long > png.length) throw new Error('cut short');
    if (kind === 'IDAT') packed.push(png.subarray(at + 8, at + 8 + long));
    at += 12 + long;
    if (kind === 'IEND') break;
  }
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  if (!width || !height || width > longest || height > longest) throw new Error(`too big: ${width}x${height}`);
  // The decoder does not bound inflation for interlaced images.
  if (png[28] !== 0) throw new Error('interlaced');
  // Check the exact inflated size first. The decoder tolerates corrupt data.
  const parts = PARTS[png[25] as number], need = (Math.ceil(width * (parts ?? NaN) * (png[24] as number) / 8) + 1) * height;
  if (!parts || inflateSync(Buffer.concat(packed), { maxOutputLength: need }).length !== need) throw new Error('bad data');
  return { width, height };
}

function trim(page: PNG): PNG {
  const { width, height, data } = page;
  let left = width, right = -1, top = height, bottom = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const at = (y * width + x) * 4;
    if (data[at + 3] === 0 || Math.min(data[at] as number, data[at + 1] as number, data[at + 2] as number) >= 245) continue;
    left = Math.min(left, x); right = Math.max(right, x); top = Math.min(top, y); bottom = y;
  }
  if (right < 0) return page;
  const w = right - left + 1, h = bottom - top + 1, edge = Math.round(Math.max(w, h) * 0.06) + 8;
  if (w + 2 * edge >= width) return page;
  const out = new PNG({ width: w + 2 * edge, height: Math.max(h + 2 * edge, Math.round((w + 2 * edge) * 0.6)) });
  out.data.fill(255);
  PNG.bitblt(page, out, left, top, w, h, edge, edge);
  return out;
}

export function remake(from: string, to: string, sheet = false): void {
  const { size } = statSync(from);
  if (size > HEAVIEST) throw new Error(`too heavy: ${size}`);
  const raw = readFileSync(from), { width, height } = look(raw);
  const { data } = PNG.sync.read(raw);
  if (data.length !== width * height * 4) throw new Error('wrong size');
  const clean = new PNG({ width, height });
  clean.data = Buffer.from(data);
  writeWhole(to, PNG.sync.write(sheet ? trim(clean) : clean, { colorType: 2, inputHasAlpha: true, deflateLevel: 3, filterType: 1 }));
}

export function remakeScreen(raw: Buffer, to: string): void {
  if (raw.length > HEAVIEST) throw new Error(`too heavy: ${raw.length}`);
  look(raw, SCREEN);
  writeWhole(to, PNG.sync.write(PNG.sync.read(raw), { colorType: 2, inputHasAlpha: true, deflateLevel: 3, filterType: 1 }));
}

export function thumb(raw: Buffer): Uint8Array | null {
  try {
    if (raw.length > HEAVIEST) return null;
    const { width, height } = look(raw, SCREEN), { data } = PNG.sync.read(raw), out = new Uint8Array(ACROSS * DOWN);
    for (let y = 0; y < DOWN; y++) for (let x = 0; x < ACROSS; x++) {
      const x0 = Math.floor(x * width / ACROSS), x1 = Math.max(x0 + 1, Math.floor((x + 1) * width / ACROSS)), y0 = Math.floor(y * height / DOWN), y1 = Math.max(y0 + 1, Math.floor((y + 1) * height / DOWN));
      let sum = 0;
      for (let v = y0; v < y1; v++) for (let u = x0; u < x1; u++) sum += data[(v * width + u) * 4 + 1] as number;
      out[y * ACROSS + x] = sum / ((x1 - x0) * (y1 - y0));
    }
    return out;
  } catch { return null; }
}
const ACROSS = 128, DOWN = 72;
/** Ignore small changes like a blinking cursor or clock. */
export const alike = (a: Uint8Array | null, b: Uint8Array | null): boolean => {
  if (!a || !b) return false;
  let far = 0;
  for (let k = 0; k < a.length; k++) if (Math.abs((a[k] as number) - (b[k] as number)) > 6) far += 1;
  return far < 6;
};
