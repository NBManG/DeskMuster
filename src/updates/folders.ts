import fs from 'node:fs';
import Module from 'node:module';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { alive } from '../wire/launch.ts';
import { writeWhole } from '../wire/whole.ts';

// Electron mounts ASAR archives. Do not change process.noAsar under concurrent readers.
export const disk: typeof fs = process.versions.electron ? Module.createRequire(import.meta.url)('original-fs') : fs;
const { lstat, readdir, rm } = disk.promises;

export function contains(root: string, path: string) {
  const file = relative(root, path);
  return !isAbsolute(file) && file.split(/[\\/]/)[0] !== '..';
}

// AppData may be a junction. Check from the app or updates directory down, including before removal.
export async function plain(root: string, path = root) {
  if (!contains(root, path)) throw new Error('outside application');
  for (let dir = resolve(path); ; dir = dirname(dir)) {
    if ((await lstat(dir)).isSymbolicLink()) throw new Error('linked application path');
    if (!relative(root, dir)) return;
  }
}

export async function tree(root: string, destination = false) {
  const paths = new Map<string, boolean>();
  await plain(root);
  async function walk(dir: string) {
    for (const name of await readdir(dir)) {
      const path = join(dir, name), file = relative(root, path);
      if (!file || !contains(root, path)) throw new Error('outside application');
      const info = await lstat(path);
      if (info.isDirectory()) await walk(path);
      else if (!info.isFile() || (destination && info.nlink !== 1)) throw new Error('linked application file');
      paths.set(file, info.isDirectory());
    }
  }
  await walk(root);
  return paths;
}

// Keep markers outside backups so they survive partial deletion and never get restored.
export function mark(old: string, state: number | 'installing' | 'done') {
  writeWhole(old + '.state', String(state), true);
}

export function stateOf(old: string) {
  try { return disk.readFileSync(old + '.state', 'utf8'); }
  catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'unknown'; }
}

export async function discard(old: string) {
  try {
    await rm(old, { recursive: true, force: true });
    await rm(old + '.state', { force: true });
  } catch (e) {
    // Do not hide the original error if Windows still holds the executable open.
    console.warn('backup cleanup', (e as NodeJS.ErrnoException).code);
  }
}

export async function clean(dir: string) {
  for (const [name, folder] of await tree(dir)) {
    if (!folder || !/^previous-[A-Za-z0-9]{6}$/.test(name)) continue;
    const old = join(dir, name), state = stateOf(old);
    if (state === null) {
      // Old backups have no PID. Keep them unless installation or recovery succeeded.
      if (!disk.existsSync(join(old, '.finished'))) continue;
    } else if (state !== 'done') {
      // Read the marker again after exit in case the parent handed off the backup.
      if (!/^[1-9]\d{0,9}$/.test(state) || alive(Number(state)) || stateOf(old) !== state) continue;
    }
    await discard(old);
  }
}
