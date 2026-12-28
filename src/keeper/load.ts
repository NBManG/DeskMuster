/** Compute CPU usage from consecutive samples on demand. */
import { cpus } from 'node:os';

export interface Watch {
  /** Idle and total milliseconds since boot, summed over all cores. */
  whole(): { idle: number; all: number };
  /** Cumulative process time across cores in milliseconds, or null if unavailable. */
  of(pid: number): number | null;
  now(): number;
}
export interface Shares { whole: number | null; of: Map<number, number | null> }

/** Discard stale samples after this interval. */
const OLD = 10_000, SHORT = 300;
interface Mark { at: number; idle: number; all: number; of: Map<number, number | null> }

export class Meter {
  readonly #watch: Watch;
  readonly #rest: (ms: number) => Promise<void>;
  #last: Mark | null = null;
  constructor(watch: Watch, rest = (ms: number) => new Promise<void>((ok) => { setTimeout(ok, ms); })) { this.#watch = watch; this.#rest = rest; }

  /** Percentages use total host capacity. The first request needs two samples. */
  async read(pids: number[]): Promise<Shares> {
    const before = this.#last;
    if (!before || this.#watch.now() - before.at > OLD || pids.some((p) => !before.of.has(p))) {
      this.#last = this.#mark(pids);
      await this.#rest(SHORT + 100);
    }
    const from = this.#last as Mark, now = this.#mark(pids);
    // Keep the baseline for closely spaced requests to avoid noisy readings.
    if (now.at - from.at >= SHORT) this.#last = now;
    return this.#shares(from, now);
  }
  #shares(from: Mark, now: Mark): Shares {
    const all = now.all - from.all;
    return {
      whole: all > 0 ? percent(1 - (now.idle - from.idle) / all) : null,
      of: new Map([...now.of].map(([pid, ms]) => { const was = from.of.get(pid); return [pid, ms == null || was == null || all <= 0 ? null : percent((ms - was) / all)]; })),
    };
  }
  #mark(pids: number[]): Mark { return { at: this.#watch.now(), ...this.#watch.whole(), of: new Map(pids.map((p) => [p, this.#watch.of(p)])) }; }
}
const percent = (share: number): number => Math.round(Math.min(1, Math.max(0, share)) * 1000) / 10;

export const system = (of: (pid: number) => number | null): Watch => ({
  whole: () => cpus().reduce((sum, { times: t }) => ({ idle: sum.idle + t.idle, all: sum.all + t.idle + t.user + t.nice + t.sys + t.irq }), { idle: 0, all: 0 }),
  of, now: () => performance.now(),
});
