import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { link, lstat, rename, rmdir, truncate, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { MachineError } from '../backend/machines/index.ts';
import { available, download, length, manifest } from '../updates/download.ts';
import { asset, check, piece, type Digest, type Feed } from '../updates/manifest.ts';
import { writeWhole } from '../wire/whole.ts';

type Verify = (version: string, dir: string, file: Digest & { name: string }, fresh: boolean) => Promise<void>;
export type Progress = (amount: { done: number; total: number }) => void;

/** Never fetch a newer kernel for an older app. */
export async function fetchImage(feed: Feed, dir: string, stop: AbortSignal, inUse: (version: string) => boolean, verify: Verify, progress: Progress) {
  mkdirSync(dir, { recursive: true });
  // Older installations have no signed manifest. Pin the image metadata before trusting its hashes.
  const localImage = feed.localImage;
  if (localImage) {
    const { version, sha256 } = localImage, target = join(dir, version);
    try {
      const info = await lstat(join(target, 'image.json'));
      if (!(await lstat(target)).isDirectory() || !info.isFile() || info.size > (1 << 20)) throw new Error('image');
      const raw = readFileSync(join(target, 'image.json'));
      if (createHash('sha256').update(raw).digest('hex') !== sha256) throw new Error('image');
      const card = JSON.parse(raw.toString('utf8'));
      if (card.version !== version || card.v !== 1 || typeof card.append !== 'string') throw new Error('image');
      for (const name of ['base.qcow2', 'vmlinuz', 'initrd.img']) {
        const stat = await lstat(join(target, name));
        if (!stat.isFile()) throw new Error('image');
        await verify(version, target, { name, size: stat.size, sha256: card.sha256[name] }, false);
      }
      stop.throwIfAborted();
      writeWhole(join(dir, 'current.txt'), version, true);
      return { dir: target, version, append: card.append as string, initrd: card.sha256['initrd.img'] as string };
    } catch { stop.throwIfAborted(); } // Repair missing or damaged files below.
  }
  const name = feed.version + '.json', local = join(dir, '.release-' + name);
  let cached;
  try { cached = check(feed, readFileSync(local, 'utf8')); } catch { /* No usable cache yet. */ }
  if (!cached || cached.version !== feed.version) {
    progress({ done: 0, total: 0 }); // Size unknown until the manifest arrives.
    const { raw, card } = await manifest(feed, name, stop);
    if (card.version !== feed.version) throw new Error('wrong image release');
    writeWhole(local, raw, true);
    cached = card;
  }
  const { files, version, source = feed.version } = cached.image;
  const target = join(dir, version), stage = join(dir, '.incoming-' + version);
  const installed = existsSync(target);
  // Repair regular files only. Recheck ownership before replacing a file.
  const replace = new Set<string>(), missing = [];
  if (installed && !(await lstat(target)).isDirectory()) throw new MachineError('image');
  for (const f of files) {
    const path = join(target, f.name);
    if (!existsSync(path)) { missing.push(f); continue; }
    if (!(await lstat(path)).isFile()) throw new MachineError('image');
    try { await verify(version, target, f, false); }
    catch (e) {
      if (!(e instanceof MachineError) || e.why !== 'image' || stop.aborted || inUse(version)) throw e;
      replace.add(f.name);
      missing.push(f);
    }
  }
  const total = missing.reduce((n, f) => n + f.size, 0);
  if (missing.length) {
    mkdirSync(stage, { recursive: true });
    let needed = total;
    for (const f of missing) {
      const path = join(stage, f.name), saved = await length(path);
      if (saved > f.size) await truncate(path); else needed -= saved;
    }
    if (needed + 2 * 2 ** 30 > available(dir)) throw new MachineError('no-disk');
    let last = 0, offset = 0;
    function report(done: number) {
      if (done !== total && Date.now() - last < 250) return;
      last = Date.now();
      progress({ done: done / 1e9, total: total / 1e9 });
    }
    report(0);
    for (const f of missing) {
      let start = 0;
      for (const [n, part] of f.parts.entries()) {
        await download(feed, asset(feed, piece(source, f.name, n), source), join(stage, f.name), part, start, stop, done => report(offset + start + done));
        start += part.size;
      }
      offset += f.size;
    }
  }
  for (const f of missing) await verify(version, stage, f, true);
  const folder = missing.some(f => f.name === 'image.json') ? stage : target;
  const card = JSON.parse(readFileSync(join(folder, 'image.json'), 'utf8'));
  if (card.v !== 1 || card.version !== version || typeof card.append !== 'string'
    || files.some(f => f.name !== 'image.json' && card.sha256?.[f.name] !== f.sha256)) throw new MachineError('image');
  stop.throwIfAborted();
  if (!installed) await rename(stage, target);
  else if (missing.length) {
    // A hard link publishes a complete file without overwriting a concurrent download.
    for (const f of missing) {
      const from = join(stage, f.name), to = join(target, f.name);
      if (replace.has(f.name)) {
        if (!(await lstat(target)).isDirectory() || !(await lstat(to)).isFile() || inUse(version)) throw new MachineError('image');
        await rename(from, to);
      } else {
        await link(from, to);
        await unlink(from);
      }
    }
    await rmdir(stage).catch(() => {});
  }
  writeWhole(join(dir, 'current.txt'), version, true);
  return { dir: target, version, append: card.append as string, initrd: card.sha256['initrd.img'] as string };
}
