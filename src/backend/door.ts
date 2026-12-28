import { join } from 'node:path';
import type { CallName, Calls, ComputerId, FileId, Reply, State, Update, Usage } from '../contract/index.ts';
import type { Backend } from './backend.ts';
import { blank } from './real/book.ts';
import { RealBackend, type Parts } from './real/real.ts';
import { StoreError } from './real/store.ts';
import { words } from './real/words.ts';

export class Door implements Backend {
  onUpdate: (update: Update) => void = () => {};
  onClipboard: (computer: ComputerId, text: string) => void = () => {};
  readonly media: string;
  readonly #parts: () => Parts;
  readonly #every: number;
  #made: Parts | null = null;
  #real: RealBackend | null = null;
  #waiting: State = blank();
  #why: StoreError['why'] = 'other';
  #tries = 0;
  #size: { width: number; height: number } | null = null;
  readonly #grants = new Map<FileId, string>();
  #timer: NodeJS.Timeout | null = null;

  constructor(data: string, parts: () => Parts, every = 3000) { this.media = join(data, 'media'); this.#parts = parts; this.#every = every; }

  get state(): State { return this.#real?.state ?? this.#waiting; }

  run(): void { this.#try(); }

  #try(): void {
    this.#timer = null;
    let real: RealBackend;
    try {
      // Reuse one relay and keeper connection across retries.
      this.#made ??= this.#parts();
      real = new RealBackend(this.#made);
    } catch (e) {
      this.#tries += 1;
      this.#why = e instanceof StoreError ? e.why : 'other';
      if (this.#tries === 1 || this.#tries % 100 === 0) console.error('cannot open:', e instanceof Error ? e.message : 'unknown');
      this.#waiting = { ...this.#waiting, headline: { text: words(this.#waiting.settings.language).cannotOpen(this.#why, this.#tries), about: null } };
      this.onUpdate({ headline: this.#waiting.headline });
      this.#timer = setTimeout(() => this.#try(), this.#every);
      return;
    }
    real.onUpdate = (update) => this.onUpdate(update);
    real.onClipboard = (computer, text) => this.onClipboard(computer, text);
    for (const [id, path] of this.#grants) real.grant(id, path);
    if (this.#size) real.display(this.#size);
    this.#real = real;
    if (this.#tries) this.onUpdate(real.state);
    real.run();
  }

  call<K extends CallName>(name: K, args: Calls[K]): Reply | Promise<Reply> { return this.#real?.call(name, args) ?? this.#no(); }
  grant(id: FileId, path: string): void { if (this.#real) this.#real.grant(id, path); else this.#grants.set(id, path); }
  save(files: FileId[], folder: string): Reply | Promise<Reply> { return this.#real?.save(files, folder) ?? this.#no(); }
  async open(file: FileId): Promise<Reply> { return this.#real?.open(file) ?? this.#no(); }
  async joinScreen(id: ComputerId, ticket: string): Promise<Reply> { return this.#real?.joinScreen(id, ticket) ?? this.#no(); }
  async setClipboard(id: ComputerId, text: string): Promise<Reply> { return this.#real?.setClipboard(id, text) ?? this.#no(); }
  async typeText(id: ComputerId, text: string): Promise<Reply> { return this.#real?.typeText(id, text) ?? this.#no(); }
  async usage(id: ComputerId | null, part?: keyof Usage): Promise<Usage> { return this.#real?.usage(id, part) ?? { days: [], load: null }; }
  display(size: { width: number; height: number }): void { this.#size = size; this.#real?.display(size); }

  async close(how: 'quit' | 'signal'): Promise<void> {
    if (this.#timer) clearTimeout(this.#timer);
    if (this.#real) { await this.#real.close(how); return; }
    // Computers can survive a crash. Shut them down on an explicit exit.
    const machines = this.#made?.machines;
    if (how === 'quit' && machines) await Promise.race([machines.connect({ relay: 1 }).then(() => machines.close()), new Promise((ok) => setTimeout(ok, 30_000))]).catch(() => {});
    else machines?.detach();
  }
  #no(): Reply { return { ok: false, why: this.#why === 'full' ? 'no-room' : 'not-now' }; }
}
