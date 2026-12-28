import { useSyncExternalStore } from 'react';

export interface Store<T> {
  get(): T;
  set(patch: Partial<T>): void;
  use<R>(pick: (now: T) => R): R;
  watch(got: () => void): () => void;
}

/** Selectors must return a stable reference when their input has not changed. */
export function store<T extends object>(first: T): Store<T> {
  let now = first;
  const watching = new Set<() => void>();
  const watch = (got: () => void) => { watching.add(got); return () => { watching.delete(got); }; };
  return {
    get: () => now,
    set(patch) {
      const keys = Object.keys(patch) as (keyof T)[];
      if (keys.every((k) => Object.is(now[k], patch[k]))) return;
      now = { ...now, ...patch };
      for (const got of [...watching]) got();
    },
    use: (pick) => useSyncExternalStore(watch, () => pick(now)),
    watch,
  };
}

/** Reuse unchanged records so only affected rows render. */
export function keep<T>(old: T, now: T): T {
  if (Object.is(old, now)) return old;
  if (typeof old !== 'object' || typeof now !== 'object' || old === null || now === null) return now;
  if (Array.isArray(old) !== Array.isArray(now)) return now;
  if (Array.isArray(old) && Array.isArray(now)) {
    const byId = new Map<unknown, unknown>();
    for (const x of old) if (hasId(x)) byId.set(x.id, x);
    let same = old.length === now.length;
    const next = now.map((x: unknown, i) => {
      const kept = keep(hasId(x) ? byId.get(x.id) : (old[i] as unknown), x);
      if (kept !== old[i]) same = false;
      return kept;
    });
    return same ? old : (next as T);
  }
  const a = old as Record<string, unknown>, b = now as Record<string, unknown>;
  const keys = Object.keys(b);
  let same = keys.length === Object.keys(a).length;
  const next: Record<string, unknown> = {};
  for (const k of keys) { next[k] = keep(a[k], b[k]); if (next[k] !== a[k]) same = false; }
  return same ? old : (next as T);
}
const hasId = (x: unknown): x is { id: unknown } => typeof x === 'object' && x !== null && 'id' in x;
