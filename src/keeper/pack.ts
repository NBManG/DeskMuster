/** Append the guest pack to the initrd so boot scripts can update guest files without changing the image. */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { writeWhole } from '../wire/whole.ts';
import type { Image } from './images.ts';

interface Card { v: 1; version: string; sha256: string; initrd: string[] }
export interface Laid { initrd: string; version: string }
export const INITRD = 'initrd.img';

/** Use a separate copy per computer because QEMU locks it while running. Fall back to the original initrd if necessary. */
export function lay(folder: string, dir: string, image: Image): Laid | string {
  try {
    const card = JSON.parse(readFileSync(join(folder, 'pack.json'), 'utf8')) as Card;
    if (card.v !== 1 || !/^[0-9a-f]{16}$/.test(card.version) || !Array.isArray(card.initrd)) return 'pack.json is not one this version knows';
    if (!card.initrd.includes(image.initrd ?? '')) return `made for other images, not ${image.version}`;
    const archive = join(folder, 'pack.cpio');
    if (statSync(archive).size > 2 << 20) return 'pack.cpio is too large';
    const body = readFileSync(archive);
    if (createHash('sha256').update(body).digest('hex') !== card.sha256) return 'pack.cpio is damaged';
    const own = readFileSync(join(image.dir, INITRD));
    // The kernel expects each archive to start on a four-byte boundary.
    writeWhole(join(dir, INITRD), Buffer.concat([own, Buffer.alloc((4 - own.length % 4) % 4), body]));
    return { initrd: join(dir, INITRD), version: card.version };
  } catch (e) { return (e as NodeJS.ErrnoException).code ?? (e as Error).name; }
}

/** The guest reports the version and file count on success or a reason for keeping the old files. */
export const told = (serial: string): string => /deskmuster-pack: ([^\r\n]*)/.exec(serial)?.[1]?.slice(0, 200) ?? '';
