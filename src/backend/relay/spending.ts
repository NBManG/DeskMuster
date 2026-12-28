import type { Spent } from '../../contract/index.ts';

export interface Facts { in?: unknown; cached?: unknown; out?: unknown; house?: unknown; estimated?: unknown; rated?: unknown; refused?: unknown }

export class Spending {
  readonly #days = new Map<string, Map<string, Spent>>();
  readonly #whole = new Map<string, Spent>();

  add(holder: string, at: string | undefined, usd: number | null, facts: Facts): void {
    const one = read(usd, facts);
    if (!one) return;
    this.#whole.set(holder, plus(this.#whole.get(holder), one));
    const day = at === undefined ? null : dayOf(new Date(at));
    if (!day) return;
    let of = this.#days.get(day);
    if (!of) this.#days.set(day, of = new Map());
    of.set(holder, plus(of.get(holder), one));
  }
  of(holder: string): Spent | null { return this.#whole.get(holder) ?? null; }
  day(day: string): ReadonlyMap<string, Spent> { return this.#days.get(day) ?? new Map<string, Spent>(); }
}

export function dayOf(d: Date): string | null {
  return Number.isNaN(d.getTime()) ? null : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function lastDays(n: number, now = new Date()): string[] {
  return Array.from({ length: n }, (_, k) => dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (n - 1 - k))) as string);
}

export function plus(a: Spent | null | undefined, b: Spent): Spent {
  if (!a) return b;
  return { in: a.in + b.in, cached: a.cached + b.cached, out: a.out + b.out, usd: a.usd === null ? b.usd : b.usd === null ? a.usd : a.usd + b.usd, about: a.about || b.about, unpriced: a.unpriced || b.unpriced, ...(a.unpricedCalls || b.unpricedCalls ? { unpricedCalls: (a.unpricedCalls ?? 0) + (b.unpricedCalls ?? 0) } : {}) };
}
export const total = (all: Iterable<Spent>): Spent | null => { let sum: Spent | null = null; for (const one of all) sum = plus(sum, one); return sum; };

const count = (n: unknown): number => typeof n === 'number' && n > 0 ? n : 0;
function read(usd: number | null, f: Facts): Spent | null {
  const known = typeof f.in === 'number' || typeof f.out === 'number';
  if (f.refused === true || !known && usd === 0) return null;
  const rated = f.rated === true || f.house === null && known && !!usd;
  return { in: count(f.in), cached: count(f.cached), out: count(f.out), usd, about: f.estimated === true || rated, unpriced: usd === null, ...(usd === null ? { unpricedCalls: 1 } : {}) };
}
