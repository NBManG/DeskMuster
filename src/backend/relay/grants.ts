import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ModelId } from '../../contract/index.ts';

export interface Kept { holder: string; model: ModelId; calls: number; usd: number; hash: string }

/** A running guest may still hold its token when the backend restarts. */
export class Grants {
  readonly #file: string | undefined;
  readonly #all = new Map<string, Kept>();
  constructor(file?: string) {
    this.#file = file;
    if (!file) return;
    try {
      for (const g of JSON.parse(readFileSync(file, 'utf8')) as Kept[]) {
        if (typeof g.holder === 'string' && typeof g.model === 'string' && g.calls > 0 && g.usd > 0 && /^[\da-f]{64}$/.test(g.hash)) this.#all.set(g.holder, { holder: g.holder, model: g.model, calls: g.calls, usd: g.usd, hash: g.hash });
      }
    } catch { this.#all.clear(); }
  }
  list(): Kept[] { return [...this.#all.values()]; }
  add(grant: Kept): void { this.#all.set(grant.holder, grant); this.#save(); }
  drop(holder: string): void { if (this.#all.delete(holder)) this.#save(); }
  clear(): void { this.#all.clear(); if (this.#file) this.#try(() => rmSync(this.#file as string, { force: true })); }
  #save(): void {
    if (!this.#file) return;
    const file = this.#file;
    this.#try(() => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(`${file}.new`, JSON.stringify(this.list()), { mode: 0o600 });
      renameSync(`${file}.new`, file);
    });
  }
  /** Retry persistence on the next save. A crash in between may require a new token. */
  #try(does: () => void): void {
    try { does(); } catch (e) { console.error(`${new Date().toISOString()} grants: ${(e as NodeJS.ErrnoException).code ?? 'error'}`); }
  }
}
