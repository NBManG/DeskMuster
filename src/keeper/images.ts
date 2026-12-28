/** Computers pin their image version. Keep each version in its own directory until the last user releases it. */
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { MachineError } from '../backend/machines/index.ts';
import { writeWhole } from '../wire/whole.ts';
import { valid } from '../updates/download.ts';
import { feed, type Feed } from '../updates/manifest.ts';
import { fetchImage, type Progress } from './fetch-image.ts';

interface Card { v: 1; version: string; append: string; sha256: Record<string, string> }
/** The guest pack identifies compatible images by the initrd checksum. */
export interface Image { version: string; dir: string; append: string; initrd?: string }
const NEEDED = ['base.qcow2', 'vmlinuz', 'initrd.img'];
const NAME = /^[\w][\w.-]{0,63}$/;

export class Images {
  readonly #dir: string;
  readonly #ours: boolean;
  readonly #seen: string;

  /** Only prune versions in a private image directory. Cache verified files in seen. */
  constructor({ dir, ours, seen, feed: from = feed }: { dir: string; ours: boolean; seen: string; feed?: Feed | null }) {
    this.#dir = dir; this.#ours = ours; this.#seen = seen; this.#feed = ours ? from : null;
  }
  readonly #feed: Feed | null;
  readonly #listeners = new Set<Progress>();
  #stop = new AbortController();
  inUse: (version: string) => boolean = () => false;
  #running: Promise<Image> | undefined;
  #last: Parameters<Progress>[0] | undefined;

  /** Share downloads across concurrent requests. Shared directories and builds without a release URL use local images. */
  async forNew(report: Progress, stop?: AbortSignal, own = false): Promise<Image> {
    if (!this.#feed) {
      const version = this.newest();
      // Exclude lab images with SSH and test pages from temporary machines.
      return this.ready(own ? version.replace(/-test$/, '') : version, false, stop);
    }
    // After cancellation, wait for the previous writer to close before resuming.
    if (this.#stop.signal.aborted) await this.#running?.catch(() => {});
    stop?.throwIfAborted();
    const cancelled = Promise.withResolvers<never>();
    const cancel = () => cancelled.reject(new MachineError('download'));
    stop?.addEventListener('abort', cancel, { once: true });
    this.#listeners.add(report);
    if (this.#last) report(this.#last);
    this.#running ??= fetchImage(this.#feed, this.#dir, this.#stop.signal, this.inUse,
      (version, dir, file, fresh) => this.#verify(version, dir, file.name, file.sha256, fresh, file.size, this.#stop.signal),
      amount => {
        this.#last = amount;
        for (const listener of this.#listeners) listener(amount);
      }).finally(() => { this.#last = this.#running = undefined; this.#stop = new AbortController(); });
    try { return await Promise.race([this.#running, cancelled.promise]); }
    catch (e) {
      if (e instanceof MachineError) throw e;
      throw new MachineError((e as NodeJS.ErrnoException).code === 'ENOSPC' ? 'no-disk' : 'download');
    } finally {
      stop?.removeEventListener('abort', cancel);
      this.#listeners.delete(report);
      if (!this.#listeners.size) this.stop();
    }
  }
  stop() { if (this.#running) this.#stop.abort(); }

  newest(): string {
    let named = '';
    try { named = readFileSync(join(this.#dir, 'current.txt'), 'utf8').trim(); } catch { /* Default to the latest version. */ }
    if (named) return named;
    // Prefer the production image unless a test image was explicitly requested.
    const versions = this.#all();
    const found = versions.findLast(n => !n.endsWith('-test')) ?? versions.at(-1);
    if (!found) throw new MachineError('no-image', this.#dir);
    return found;
  }

  /** Hashing a 2.5 GB file takes seconds. Reuse results for unchanged files unless the caller requests verification again. */
  async ready(version: string, again = false, stop?: AbortSignal): Promise<Image> {
    const dir = join(this.#dir, version);
    let card: Card, text: string;
    if (!NAME.test(version)) throw new MachineError('image', 'name');
    try { text = readFileSync(join(dir, 'image.json'), 'utf8'); } catch { throw new MachineError('no-image', version); }
    try {
      card = JSON.parse(text) as Card;
      if (card.v !== 1 || typeof card.append !== 'string') throw new Error('card');
    } catch { throw new MachineError('image', `no ${version}`); }
    for (const name of NEEDED) await this.#verify(version, dir, name, card.sha256?.[name], again, undefined, stop);
    return { version, dir, append: card.append, initrd: card.sha256['initrd.img'] ?? '' };
  }

  async #verify(version: string, dir: string, name: string, want: string | undefined, again: boolean, size?: number, signal?: AbortSignal) {
    const path = join(dir, name), key = `${version}/${name}`;
    let info;
    try { info = statSync(path); } catch { throw new MachineError('no-image', key); }
    if (!want || (size !== undefined && size !== info.size)) throw new MachineError('image', key);
    const mark = `${info.ino} ${info.size} ${info.ctimeMs} ${info.mtimeMs} ${want}`;
    if (!again && this.#read()[key] === mark) return;
    try {
      if (!await valid(path, { size: info.size, sha256: want }, signal)) throw new Error('digest');
    } catch { throw new MachineError('image', key); }
    writeWhole(this.#seen, JSON.stringify({ ...this.#read(), [key]: mark }), true);
  }

  tidy(used: Set<string>): void {
    if (!this.#ours || this.#running) return;
    let keep: string;
    try { keep = this.newest(); } catch { return; }
    for (const version of this.#all()) if (version !== keep && !used.has(version)) rmSync(join(this.#dir, version), { recursive: true, force: true, maxRetries: 5 });
  }

  #all(): string[] {
    try {
      return readdirSync(this.#dir).filter((n) => {
        try { return NAME.test(n) && statSync(join(this.#dir, n, 'image.json')).isFile(); } catch { return false; }
      }).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
    } catch { return []; }
  }
  #read(): Record<string, string> { try { return JSON.parse(readFileSync(this.#seen, 'utf8')) as Record<string, string>; } catch { return {}; } }
}
