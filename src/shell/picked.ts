/** Show filenames immediately and wait for backend registration only when sending. */
import { randomUUID } from 'node:crypto';
import type { FileId, Reply } from '../contract/index.ts';

export class Picked {
  readonly #grant: (id: FileId, path: string) => Promise<Reply>;
  readonly #all = new Map<FileId, { path: string; over: Promise<boolean> }>();
  constructor(grant: (id: FileId, path: string) => Promise<Reply>) { this.#grant = grant; }

  add(path: string): FileId {
    const id = randomUUID();
    this.#all.set(id, { path, over: this.#ask(id, path) });
    return id;
  }
  /** Retry registration once before blocking the send. */
  async ready(files: FileId[]): Promise<boolean> {
    const all = await Promise.all(files.map(async (id) => {
      const at = this.#all.get(id);
      if (!at || await at.over) return true;
      return at.over = this.#ask(id, at.path);
    }));
    return all.every(Boolean);
  }
  #ask(id: FileId, path: string): Promise<boolean> { return this.#grant(id, path).then((r) => r.ok, () => false); }
}
