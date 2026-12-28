import type { Spent, TaskId, UsageDay } from '../contract/index.ts';
import type { Relay } from './relay/index.ts';
import { lastDays, plus, total } from './relay/spending.ts';

const byBoss = (holder: string): boolean => holder === 'boss' || holder.startsWith('boss/');

export function week(relay: Pick<Relay, 'day'>, has: (task: TaskId) => boolean, now = new Date()): UsageDay[] {
  return lastDays(7, now).map((date) => {
    const day = relay.day(date), rows = new Map<string, Spent>();
    for (const [holder, one] of day) { const who = byBoss(holder) ? 'boss' : has(holder) ? `task ${holder}` : 'gone'; rows.set(who, plus(rows.get(who), one)); }
    return {
      date, all: total(day.values()),
      rows: [...rows].map(([who, spent]): UsageDay['rows'][number] => ({ who: who === 'boss' || who === 'gone' ? who : { task: who.slice(5) }, spent }))
        .sort((a, b) => (b.spent.usd ?? -1) - (a.spent.usd ?? -1) || b.spent.in + b.spent.out - a.spent.in - a.spent.out),
    };
  });
}
export const today = (relay: Pick<Relay, 'day'>, now = new Date()): Spent | null => total(relay.day(lastDays(1, now)[0] as string).values());
/** Round down to avoid overstating spend. */
export const cents = (usd: number | null): number | null => usd === null ? null : Math.max(0, Math.floor(usd * 100 + 1e-6) / 100);
