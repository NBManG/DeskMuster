// Changing these thresholds makes results from different runs harder to compare.
export interface Usage { ws: number; private: number; cpu: number }
export type Group = 'window' | 'backend' | 'keeper' | 'net' | 'qemu-a' | 'qemu-b';
export interface Minute {
  minute: number;
  view: 'solo' | 'wall';
  per: number[];
  pictures: number;
  torn: number;
  unread: number;
  use: Partial<Record<Group, Usage>>;
  disk: { a: number; b: number };
}
export interface Job { n: number; kind: string; minute: number; done: boolean; saved: number; right: boolean | null; state: string; seconds: number }
export interface Soak {
  planned: number;
  minutes: Minute[];
  jobs: Job[];
  broken: string[];
  joins: number;
  failedJoins: number;
  takeovers: { done: number; failed: number };
  usd: number;
}

export const RULES = {
  median: 50, worst5: 30, wall: 25, last: 10,
  grow: { mb: 60, share: .15 },
  qemu: 3 * 1024 + 400,
  usd: .5,
};
const at = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? NaN;
export const middle = (list: number[]) => at([...list].sort((x, y) => x - y), .5);
const worst = (list: number[]) => at([...list].sort((x, y) => x - y), .05);

export interface Line { name: string; ok: boolean; more: string }
export function verdict(s: Soak): Line[] {
  const lines: Line[] = [], add = (name: string, ok: boolean, more = '') => { lines.push({ name, ok, more }); };
  const sum = (f: (m: Minute) => number) => s.minutes.reduce((n, m) => n + f(m), 0);
  add('Full duration', s.minutes.length >= s.planned, `${s.minutes.length} / ${s.planned} minutes`);
  add('No crashes', s.broken.length === 0, s.broken.join(', '));
  add('No display disconnects', s.joins === 1 && s.failedJoins === 0, `connections ${s.joins} , failures ${s.failedJoins} `);
  add('No corrupted frames', sum((m) => m.pictures) > 0 && sum((m) => m.unread) === 0, `${sum((m) => m.unread)} / ${sum((m) => m.pictures)} unreadable frames`);
  add('No tearing', sum((m) => m.torn) === 0, `${sum((m) => m.torn)} frames`);
  const still = s.minutes.flatMap((m) => m.per).filter((n) => n === 0).length;
  add('No freezes', still === 0, `${still} seconds without a frame`);
  const last = s.minutes.slice(-RULES.last), of = (view: Minute['view']) => last.filter((m) => m.view === view).flatMap((m) => m.per);
  const solo = of('solo'), wall = of('wall');
  add('Full view frame rate over the last ten minutes', middle(solo) >= RULES.median && worst(solo) >= RULES.worst5, `median ${middle(solo)}, bottom 5% ${worst(solo)}`);
  add('Tile frame rate over the last ten minutes', middle(wall) >= RULES.wall, `median ${middle(wall)}`);
  const slice = (from: number, to: number, g: Group) => s.minutes.slice(from, to).flatMap((m) => m.use[g] ? [m.use[g].private] : []);
  for (const g of ['window', 'backend', 'keeper', 'net'] as const) {
    const early = middle(slice(20, 40, g)), late = middle(slice(-20, s.minutes.length, g)), more = late - early;
    add(`Stable memory: ${g}`, s.minutes.length >= 60 && !(more > RULES.grow.mb && more > early * RULES.grow.share) && !Number.isNaN(more), `${early.toFixed(0)} → ${late.toFixed(0)} MB`);
  }
  for (const g of ['qemu-a', 'qemu-b'] as const) {
    const top = Math.max(...s.minutes.map((m) => m.use[g]?.ws ?? NaN));
    add(`Guest memory within limit: ${g}`, top <= RULES.qemu, `peak ${top.toFixed(0)} MB`);
  }
  add('All takeovers and handbacks succeeded', s.takeovers.done > 0 && s.takeovers.failed === 0, `${s.takeovers.done} passed, ${s.takeovers.failed} failed`);
  add('All tasks delivered', s.jobs.length > 0 && s.jobs.every((j) => j.done && j.saved > 0), `${s.jobs.filter((j) => j.done && j.saved > 0).length} / ${s.jobs.length} tasks`);
  add('Within budget', s.usd <= RULES.usd, `${s.usd.toFixed(3)} USD`);
  return lines;
}
