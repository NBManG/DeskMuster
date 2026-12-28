import { timingSafeEqual } from 'node:crypto';
import { renameSync, writeFileSync } from 'node:fs';

/** Rename a sibling file into place so readers always see a complete write. */
export function writeWhole(path: string, text: string | Uint8Array, flush = false): void {
  const beside = `${path}.${process.pid}.tmp`;
  writeFileSync(beside, text, { mode: 0o600, flush });
  renameSync(beside, path);
}

/** Compare tokens in constant time. */
export function same(a: unknown, b: string): boolean {
  if (typeof a !== 'string') return false;
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
