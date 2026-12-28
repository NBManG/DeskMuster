/** Treat all files from the guest as untrusted. */
import { constants, copyFileSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, extname, join, win32 } from 'node:path';

const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i;
// eslint-disable-next-line no-control-regex
const NEVER = /[<>:"/\\|?*\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/;

export function safeName(name: string): boolean {
  return name.length > 0 && Buffer.byteLength(name) <= 200 && !NEVER.test(name) && !/^\.|[. ]$/.test(name) && !RESERVED.test(name)
    && name === basename(name) && name === win32.basename(name);
}

export function saveCopy(from: string, folder: string, name: string): string {
  if (!safeName(name)) throw new Error('unsafe name');
  if (!lstatSync(from).isFile()) throw new Error('not a plain file');
  const real = realpathSync(folder);
  const end = extname(name), stem = name.slice(0, name.length - end.length);
  for (let k = 1; k < 1000; k++) {
    const as = k === 1 ? name : `${stem} (${k})${end}`;
    const to = join(real, as);
    // Exclusive creation avoids overwrites and following existing links.
    try { copyFileSync(from, to, constants.COPYFILE_EXCL); } catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue; throw e; }
    try { markFromWeb(to); } catch (e) { rmSync(to, { force: true }); throw e; }
    return as;
  }
  throw new Error('too many with the same name');
}

/** Mark downloads so Office can use Protected View. */
export function markFromWeb(path: string): void {
  if (process.platform !== 'win32') return;
  try { writeFileSync(`${path}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n'); } catch (e) {
    // FAT volumes cannot store this marker.
    if (!['EINVAL', 'ENOENT', 'ENOTSUP', 'EPERM'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
  }
}

/** Never open a file directly if double-clicking it can execute code. */
export const opens = (name: string): boolean => /\.(docx?|xlsx?|pptx?|odt|ods|odp|pdf|txt|md|csv|png|jpe?g|webp|gif)$/i.test(name);

export function folder(...parts: string[]): string { const path = join(...parts); mkdirSync(path, { recursive: true }); return path; }
export const files = {
  keepCopy(from: string, to: string): void { copyFileSync(from, to); markFromWeb(to); },
  wipe(path: string): void { rmSync(path, { recursive: true, force: true }); },
};
