import { basename, dirname, join, relative } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { contains, discard, disk, mark, plain, tree } from './folders.ts';
import { writeWhole } from '../wire/whole.ts';
import { alive } from '../wire/launch.ts';
import { setup, type Feed } from './manifest.ts';
import { attempts, pending, remember } from './updates.ts';

const { existsSync, readFileSync } = disk;
const { cp, mkdir, mkdtemp, open, realpath, rm, rmdir, unlink } = disk.promises;
export const runner = 'DeskMusterUpdate.exe';
const exe = 'DeskMuster.exe', uninstaller = 'Uninstall DeskMuster.exe';
const places = ['backend.json', 'machines/keeper.json'];
export function owners(data: string) {
  const pids = [process.pid];
  for (const file of places) {
    try { const { pid } = JSON.parse(readFileSync(join(data, file), 'utf8')); if (Number.isSafeInteger(pid) && pid > 0) pids.push(pid); }
    catch { /* No process to wait for. */ }
  }
  return pids;
}

/** The window can close before the keeper and backend. Skip installation if either is still active. */
export async function stopped(data: string, pids: number[], limit = 180_000) {
  const end = Date.now() + limit;
  while (pids.some(alive) || places.some(path => existsSync(join(data, path)))) {
    if (Date.now() >= end) return false;
    await wait(Math.min(250, limit));
  }
  return true;
}

export function installing(data: string) {
  try {
    const { pid, at } = JSON.parse(readFileSync(join(data, 'updates/active.json'), 'utf8'));
    return Number.isSafeInteger(pid) && pid > 0 && Date.now() - at < 3600_000 && alive(pid);
  } catch { return false; }
}

// Copy the complete archive in the updater process.
async function copy(from: string, to: string, restore = false) {
  const files = await tree(from);
  files.delete(runner);
  await mkdir(to).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'EEXIST') throw e; });
  for (const [file, folder] of await tree(to, true)) {
    if (!restore) throw new Error('unexpected backup file');
    if (files.get(file) === folder) continue;
    const path = join(to, file);
    await plain(to, path);
    if (folder) await rmdir(path); else await unlink(path);
  }
  await cp(from, to, { recursive: true, filter: path => relative(from, path) !== runner });
  for (const [file, folder] of files) if (!folder) {
    const handle = await open(join(to, file), 'r+');
    try { await handle.sync(); } finally { await handle.close(); }
  }
}

// Reading app.asar through Electron would lock it on Windows.
// Read just the two Pickle headers, the JSON index and package.json.
function version(app: string) {
  if (!existsSync(join(app, exe)) || !existsSync(join(app, uninstaller))) throw new Error('incomplete application');
  const fd = disk.openSync(join(app, 'resources/app.asar'), 'r');
  try {
    const read = (start: number, size: number) => {
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(size) || size < 1 || size > 8 << 20) throw new Error('invalid asar');
      const bytes = Buffer.alloc(size);
      if (disk.readSync(fd, bytes, 0, size, start) !== size) throw new Error('short asar');
      return bytes;
    };
    const head = read(0, 16), length = head.readUInt32LE(4), json = head.readUInt32LE(12);
    if (head.readUInt32LE(0) !== 4 || head.readUInt32LE(8) !== length - 4 || length !== 8 + Math.ceil(json / 4) * 4) throw new Error('invalid asar');
    const { offset, size, unpacked } = JSON.parse(read(16, json).toString()).files['package.json'];
    if (unpacked || typeof offset !== 'string' || !/^\d+$/.test(offset)) throw new Error('invalid package');
    const { version } = JSON.parse(read(8 + length + Number(offset), size).toString());
    if (typeof version !== 'string') throw new Error('missing version');
    return version;
  } finally { disk.closeSync(fd); }
}

async function folders(app: string, data: string) {
  await plain(app);
  const program = await realpath(app), dir = join(await realpath(data), 'updates');
  if (contains(program, dir) || contains(dir, program)) throw new Error('overlapping folders');
  await mkdir(dir, { recursive: true });
  await tree(dir);
  return { program, dir };
}

export async function backup(app: string, data: string) {
  const { program, dir } = await folders(app, data);
  const old = await mkdtemp(join(dir, 'previous-'));
  try {
    mark(old, process.pid);
    await copy(program, old);
    if (version(program) !== version(old)) throw new Error('incomplete backup');
    return old;
  } catch (e) { await discard(old); throw e; }
}

// Both updater processes verify the file. A reopened window or bad download does not count as an install attempt.
async function attempt(feed: Feed, data: string, prepare: () => Promise<void>) {
  await plain(join(data, 'updates'));
  const file = await pending(feed, data);
  const name = basename(file), count = attempts(data, name);
  if (count < 0 || count >= 2) return;
  if (!await stopped(data, [], 0)) throw new Error('application restarted');
  try {
    await prepare();
  } catch (e) {
    // A failed backup still counts against the retry limit.
    if (await stopped(data, [], 0)) remember(data, name, count + 1, true);
    throw e;
  }
  return { file, name, count: count + 1 };
}

export async function stage(feed: Feed, data: string, app: string, launch: (old: string) => Promise<number | void>) {
  await attempt(feed, data, async () => {
    const old = await backup(app, data);
    try {
      const pid = await launch(old);
      if (pid) mark(old, pid);
    } catch (e) { await discard(old); throw e; }
  });
}

/** NSIS uninstalls first. Running from the backup lets us restore an empty installation directory. */
export async function apply(feed: Feed, data: string, app: string, old: string, run: (file: string) => Promise<void>) {
  const active = join(data, 'updates/active.json');
  const next = await attempt(feed, data, async () => {
    const { program, dir } = await folders(app, data);
    app = program;
    old = await realpath(old);
    if (relative(dirname(old), dir) || version(old) !== feed.version) throw new Error('wrong backup');
    writeWhole(active, JSON.stringify({ pid: process.pid, at: Date.now() }));
  });
  if (!next) return false;
  const { file, name, count } = next;
  try {
    if (!await stopped(data, [], 0)) throw new Error('application restarted');
    try {
      remember(data, name, count, false);
      mark(old, 'installing');
    } catch (e) {
      remember(data, name, count, true);
      throw e;
    }
    let installed = false;
    try {
      await run(file);
      if (setup(version(app)) !== name) throw new Error('wrong installed version');
      installed = true;
    } catch {
      await copy(old, app, true);
      if (version(app) !== feed.version) throw new Error('restore failed');
      remember(data, name, count, true);
    }
    mark(old, 'done');
    return installed;
  } finally { await rm(active, { force: true }); }
}
