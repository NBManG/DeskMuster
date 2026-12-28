// Ignore the clock in the lower right corner of the 2560 × 1440 desktop.
import { PNG } from 'pngjs';

const CLOCK = { width: 2560, height: 1440, x: 2430, y: 1386 };

export function differs(before: Buffer, after: Buffer): string {
  const a = PNG.sync.read(before), b = PNG.sync.read(after);
  if (a.width !== b.width || a.height !== b.height) return `Size changed from ${a.width}×${a.height} to ${b.width}×${b.height}`;
  const clock = a.width === CLOCK.width && a.height === CLOCK.height;
  let n = 0, left = a.width, top = a.height, right = -1, bottom = -1;
  for (let y = 0, at = 0; y < a.height; y++) for (let x = 0; x < a.width; x++, at += 4) {
    if (clock && x >= CLOCK.x && y >= CLOCK.y || a.data.readUInt32LE(at) === b.data.readUInt32LE(at)) continue;
    n++; left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  return n ? `${n} pixels from (${left},${top}) to (${right},${bottom})` : '';
}
