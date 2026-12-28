import type { Step } from '../../contract/index.ts';

const same = (a: string, b: string): boolean => a.replace(/\s/g, '') === b.replace(/\s/g, '');
const without = (list: Step[], marks: Step[], only: (s: Step) => boolean = () => true): Step[] => {
  const left = [...marks];
  return list.filter((s) => { const k = only(s) ? left.findIndex((m) => same(m.text, s.text)) : -1; if (k >= 0) left.splice(k, 1); return k < 0; });
};
export function onward(held: Step[], was: Step[], now: Step[]): { held: Step[]; now: Step[] } {
  const rest = without(now, held, (s) => s.state !== 'doing');
  const lost = without(was.filter((s) => s.state === 'done'), rest.filter((s) => s.state === 'done'));
  return { held: [...held, ...lost], now: without(rest, lost, (s) => s.state === 'todo') };
}
