import { existsSync, mkdirSync, readdirSync, renameSync, statfsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const VERSION = 1;
export type Items = Map<string, unknown>;

export class StoreError extends Error {
  readonly why: 'full' | 'newer' | 'busy' | 'other';
  constructor(why: StoreError['why'], detail = '') { super(`store: ${why} ${detail}`.trim()); this.why = why; }
}

export class Store {
  readonly #db: DatabaseSync;
  readonly #saved = new Map<string, string>();
  readonly broken: string | null = null;

  constructor(folder: string) {
    const path = join(folder, 'deskmuster.db');
    try {
      mkdirSync(folder, { recursive: true });
      try { this.#db = open(path); } catch (e) {
        if (!damaged(e)) throw e;
        const aside = `${path}.broken-${Date.now()}`;
        // Leave the sidecars in place if the main database cannot move.
        renameSync(path, aside);
        for (const end of ['-wal', '-shm']) if (existsSync(path + end)) renameSync(path + end, aside + end);
        this.broken = aside;
        this.#db = open(path);
      }
      const { n } = this.#db.prepare('SELECT count(*) AS n FROM item').get() as { n: number };
      if (!this.broken && !n) { const old = readdirSync(folder).filter((f) => /^deskmuster\.db\.broken-\d+$/.test(f)).sort().at(-1); if (old) this.broken = join(folder, old); }
    } catch (e) { throw storeError(e, folder); }
  }

  read(): Items {
    const all: Items = new Map();
    for (const { key, json } of this.#db.prepare('SELECT key, json FROM item').all() as { key: string; json: string }[]) {
      this.#saved.set(key, json);
      all.set(key, JSON.parse(json));
    }
    return all;
  }

  save(all: Items): number {
    const put: [string, string][] = [];
    for (const [key, value] of all) { const json = JSON.stringify(value); if (this.#saved.get(key) !== json) put.push([key, json]); }
    const drop = [...this.#saved.keys()].filter((k) => !all.has(k));
    if (!put.length && !drop.length) return 0;
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const write = this.#db.prepare('INSERT INTO item (key, json) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET json = excluded.json');
      const remove = this.#db.prepare('DELETE FROM item WHERE key = ?');
      for (const [key, json] of put) write.run(key, json);
      for (const key of drop) remove.run(key);
      this.#db.exec('COMMIT');
    } catch (e) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK');
      throw e;
    }
    for (const [key, json] of put) this.#saved.set(key, json);
    for (const key of drop) this.#saved.delete(key);
    return put.length + drop.length;
  }

  close(): void { this.#db.close(); }
}

class Damaged extends Error {}
const code = (e: unknown) => ((e as { errcode?: number } | null)?.errcode ?? 0) & 0xff;
const damaged = (e: unknown) => e instanceof Damaged || [11, 26].includes(code(e));

export function storeError(e: unknown, folder: string): StoreError {
  if (e instanceof StoreError) return e;
  const { code: system = '', message = '' } = e as NodeJS.ErrnoException, detail = `${code(e) || system} ${message}`;
  if (code(e) === 13 || system === 'ENOSPC') return new StoreError('full', detail);
  if ([5, 6].includes(code(e)) || system === 'EBUSY') return new StoreError('busy', detail);
  if ([10, 14].includes(code(e))) try { const { bavail, bsize } = statfsSync(folder); if (bavail * bsize < 1 << 20) return new StoreError('full', detail); } catch { /* Keep the original error if the folder is inaccessible. */ }
  return new StoreError('other', detail);
}

function open(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  try {
    // Check the schema version before writing anything. A newer app may own this database.
    db.exec('PRAGMA busy_timeout = 300;');
    const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
    if (version > VERSION) throw new StoreError('newer', String(version));
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    const [first] = db.prepare('PRAGMA quick_check(1)').all() as { quick_check: string }[];
    if (first?.quick_check !== 'ok') throw new Damaged('quick_check');
    db.exec('CREATE TABLE IF NOT EXISTS item (key TEXT PRIMARY KEY, json TEXT NOT NULL) WITHOUT ROWID');
    // SQLite quick_check can miss zeroed records in structurally valid pages.
    if (db.prepare('SELECT 1 FROM item WHERE NOT json_valid(json) OR instr(json, char(0)) > 0 LIMIT 1').get()) throw new Damaged('json');
    if (version !== VERSION) db.exec(`PRAGMA user_version = ${VERSION}`);
    db.exec('PRAGMA busy_timeout = 3000;');
    return db;
  } catch (e) { db.close(); throw e; }
}
