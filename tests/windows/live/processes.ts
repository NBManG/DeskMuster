export interface Proc { pid: number; up: number; ws: number; private: number; cpu: number; name: string }
export interface Used { cpu: number; ws: number; private: number }
export interface Who { parts: Record<string, Used>; others: number; top: { name: string; cpu: number }[] }
const MB = 2 ** 20, two = (n: number) => +n.toFixed(2);

export const listing = (text: string): Proc[] => text.trim().split('\n').flatMap((l) => {
  const [pid, up, ws, priv, cpu, ...name] = l.trim().split(' ');
  return name.length ? [{ pid: Number(pid), up: Number(up), ws: Number(ws), private: Number(priv), cpu: Number(cpu), name: name.join(' ') }] : [];
});
export function spent(before: Proc[], after: Proc[], ms: number, cores: number, roots: Map<number, string>, me: number): Who {
  const was = new Map(before.map((p) => [p.pid, p])), all = new Map(after.map((p) => [p.pid, p])), parts: Record<string, Used> = {}, rest = new Map<string, number>();
  const part = (p: Proc): string | null => { let q: Proc | undefined = p; for (let k = 0; q && k < 12; k++) { const r = roots.get(q.pid); if (r) return r; if (q.pid === me) return 'measuring'; q = all.get(q.up); } return null; };
  for (const p of after) {
    const old = was.get(p.pid), cpu = Math.max(0, p.cpu - (old?.name === p.name ? old.cpu : 0)) / 1e4 / ms / cores * 100, to = part(p);
    if (to) { const u = parts[to] ??= { cpu: 0, ws: 0, private: 0 }; u.cpu += cpu; u.ws += p.ws / MB; u.private += p.private / MB; } else if (p.pid !== 0) rest.set(p.name, (rest.get(p.name) ?? 0) + cpu);
  }
  for (const u of Object.values(parts)) { u.cpu = two(u.cpu); u.ws = Math.round(u.ws); u.private = Math.round(u.private); }
  return { parts, others: two([...rest.values()].reduce((n, x) => n + x, 0)), top: [...rest].sort((x, y) => y[1] - x[1]).slice(0, 5).map(([name, cpu]) => ({ name, cpu: two(cpu) })) };
}
