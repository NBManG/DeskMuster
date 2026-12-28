import { join } from 'node:path';
import type { UpdateStatus } from '../contract/index.ts';
import { writeWhole } from '../wire/whole.ts';
import { clean, disk } from './folders.ts';
import { available, download, length, manifest, valid } from './download.ts';
import { asset, check, compare, setup, type Feed } from './manifest.ts';

const { existsSync, mkdirSync, readFileSync } = disk;
const { rename, rm, truncate } = disk.promises;
const latest = (data: string) => join(data, 'updates', 'latest.json');

// Persist attempts by version across launches. Never assume a lost installer rolled back.
const record = (data: string) => join(data, 'updates', 'attempts.json');
export function attempts(data: string, file: string) {
  const path = record(data);
  try {
    const last = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof last?.file !== 'string' || !last.file || typeof last.restored !== 'boolean'
      || !Number.isSafeInteger(last.count) || last.count < 0) return -1;
    if (last.file !== file) return 0;
    return last.restored ? last.count as number : -1;
  } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 0 : -1; }
}
export function remember(data: string, file: string, count: number, restored: boolean) {
  writeWhole(record(data), JSON.stringify({ file, count, restored }), true);
}

/** Recheck the installer just before use. */
export async function pending(feed: Feed, data: string): Promise<string> {
  const card = check(feed, readFileSync(latest(data), 'utf8'));
  const path = join(data, 'updates', setup(card.version));
  if (compare(card.version, feed.version) <= 0 || !await valid(path, card.installer)) throw new Error('invalid update');
  return path;
}

export class Updates {
  readonly #feed: Feed | null;
  readonly #data: string;
  readonly #report: (state: UpdateStatus) => void;
  #run: AbortController | undefined;
  #timer?: NodeJS.Timeout;
  #last = Promise.resolve();
  constructor(from: Feed | null, data: string, report: (state: UpdateStatus) => void) {
    this.#feed = from; this.#data = data; this.#report = report;
  }
  stop() { clearTimeout(this.#timer); this.#run?.abort(); this.#run = undefined; }
  set(enabled: boolean, manual = false) {
    const from = this.#feed;
    if (!from) return;
    // Public builds check once at startup. The switch enables six-hour checks.
    if (from.github && manual) this.stop();
    if (!enabled && !from.github) { this.stop(); this.#report('off'); return; }
    if (this.#run) return this.#last;
    const run = this.#run = new AbortController();
    // Serialize downloads even if the user toggles twice.
    this.#last = this.#last.then(async () => {
      if (run.signal.aborted) return;
      try { await this.#check(from, run.signal, manual); }
      catch { if (!run.signal.aborted) this.#report('failed'); }
      if (!run.signal.aborted && enabled) this.#timer = setTimeout(() => {
        this.#run = undefined;
        void this.set(true);
      }, 6 * 3600_000).unref();
    });
    return this.#last;
  }

  async #check(from: Feed, stop: AbortSignal, manual: boolean) {
    this.#report('checking');
    const dir = join(this.#data, 'updates'), saved = latest(this.#data);
    if (existsSync(dir)) await clean(dir);
    stop.throwIfAborted();
    const { raw, card } = await manifest(from, 'latest.json', stop);
    stop.throwIfAborted();
    let previous;
    if (existsSync(saved)) {
      const cached = readFileSync(saved, 'utf8');
      // A different signing key can make an old cache unusable. Only verified records set a version floor.
      try { previous = check(from, cached); } catch { /* Ignore this cache entry. */ }
    }
    if (previous) {
      const n = compare(card.version, previous.version);
      if (n < 0 || (!n && JSON.stringify(previous) !== JSON.stringify(card))) throw new Error('rollback');
    }
    const order = compare(card.version, from.version);
    if (order < 0) throw new Error('old manifest');
    if (!order) {
      await rm(join(dir, setup(from.version)), { force: true }).catch(() => {});
      if (!stop.aborted) this.#report('current');
      return;
    }
    mkdirSync(dir, { recursive: true });
    writeWhole(saved, raw, true);
    if (from.github) { this.#report('available'); return; }
    const name = setup(card.version), file = join(dir, name), part = file + '.part';
    if (!await valid(file, card.installer, stop)) {
      stop.throwIfAborted();
      this.#report('downloading');
      if (await length(part) > card.installer.size) await truncate(part);
      if (available(dir) < card.installer.size - await length(part)) throw new Error('full');
      await download(from, asset(from, name, card.version), part, card.installer, 0, stop, () => {});
      stop.throwIfAborted();
      await rename(part, file);
    }
    stop.throwIfAborted();
    let count = attempts(this.#data, name);
    if (manual && (count < 0 || count >= 2)) {
      count = count < 0 ? 0 : 1;
      remember(this.#data, name, count, true);
    }
    this.#report(count < 0 ? 'interrupted' : count >= 2 ? 'restored' : count ? 'retry' : 'ready');
  }
}
