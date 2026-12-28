import type { ComputerId, TaskId } from '../../contract/index.ts';

export interface Waiting { id: TaskId; computer: ComputerId | null; after: TaskId[] }

export function dispatch(waiting: Waiting[], free: ComputerId[]): { task: TaskId; computer: ComputerId }[] {
  const left = new Set(free);
  const ready = waiting.filter((t) => t.after.length === 0);
  const out: { task: TaskId; computer: ComputerId }[] = [];
  for (const [i, t] of ready.entries()) {
    if (!left.size) break;
    let computer = t.computer;
    if (computer === null) {
      // Leave a requested computer free for a later task when there is another choice.
      const named = new Set(ready.slice(i + 1).map((x) => x.computer));
      computer = [...left].find((c) => !named.has(c)) ?? [...left][0] as ComputerId;
    }
    if (!left.delete(computer)) continue;
    out.push({ task: t.id, computer });
  }
  return out;
}

export function circular(all: { id: string; after: string[] }[]): boolean {
  const left = new Map(all.map((t) => [t.id, t.after.filter((a) => all.some((x) => x.id === a))]));
  for (let moved = true; moved;) {
    moved = false;
    for (const [id, after] of left) if (after.every((a) => !left.has(a))) { left.delete(id); moved = true; }
  }
  return left.size > 0;
}

/** Count memory promised to computers still starting up. */
export const fits = (memory: number, free: number, booting: number): boolean => memory <= free - booting;
