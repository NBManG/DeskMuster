import type { Load, Spent, State, Usage } from '../../contract/index.ts';
import { lastDays, plus, total } from '../relay/spending.ts';
import { week } from '../usage.ts';

const spent = (ins: number, cached: number, out: number, usd: number): Spent => ({ in: ins * 1e4, cached: cached * 1e4, out: out * 1e4, usd, about: false, unpriced: false });
const TASKS: Record<string, Spent> = {
  food: spent(142, 136, 1.4, 0.78), buy: spent(120, 115, 1.2, 0.66), plan: spent(95, 90, 0.9, 0.52), names: spent(38, 36, 0.3, 0.21),
};
const OTHER = spent(44, 41, 0.4, 0.27), BOSS = spent(30, 28, 0.6, 0.47);
const WEEK = [0, 3.1, 5.42, 4.18, 6.75, 3.92];
const SHARE = [6, 9, 12, 5, 7, 4], USED = [0.71, 0.6, 0.83, 0.55, 0.64, 0.58], DISK = [3.1, 2.4, 4.8, 1.9, 2.2, 2.6];

const used = (state: State): Record<string, Spent> => Object.fromEntries(state.tasks.filter((t) => t.kind === 'work' && t.state !== 'queued').map((t) => [t.id, TASKS[t.id] ?? OTHER]));
const isOn = (c: State['computers'][number]): boolean => c.state !== 'off' && c.state !== 'failed';

export function tally(state: State): void {
  const tasks = used(state), all = total(Object.values(tasks));
  const left = state.memory.total - state.memory.others - state.computers.reduce((n, c) => n + (isOn(c) ? c.spec.memory : 0), 0);
  state.spent = tasks;
  state.usage = {
    today: all && plus(all, BOSS), credit: state.demo?.scene === 'low-credit' ? 0.86 : state.providers[0]?.state === 'ok' ? 17.36 : null, memoryLow: left < 2,
  };
}
export function look(state: State, only: string | null, part?: keyof Usage): Usage {
  const dates = lastDays(7), tasks = used(state), any = Object.keys(tasks).length > 0;
  const day = (date: string): Map<string, Spent> => {
    const k = dates.indexOf(date), usd = WEEK[k];
    if (!any) return new Map();
    if (usd === undefined) return new Map([...Object.entries(tasks), ['boss', BOSS]]);
    return new Map(usd ? [['boss', spent(usd * 9, usd * 8, usd * 0.2, usd * 0.2)], ['t-0', spent(usd * 150, usd * 142, usd * 1.5, usd * 0.8)]] : []);
  };
  const days = only === null && part !== 'load' ? week({ day }, (id) => id in tasks) : [];
  if (part === 'days') return { days, load: null };
  const machines: Load['machines'] = state.computers.map((c, k) => ({ id: c.id, cpu: isOn(c) ? SHARE[k] ?? 5 : null, used: c.state === 'on' ? c.spec.memory * (USED[k] ?? 0.6) : null, disk: DISK[k] ?? 2 }));
  const ours = machines.reduce((n, m) => n + (m.cpu ?? 0), 0);
  return {
    days,
    load: { cpu: 7 + ours, disk: { name: 'C', total: 476, free: 211 }, machines: machines.filter((m) => only === null || m.id === only) },
  };
}
