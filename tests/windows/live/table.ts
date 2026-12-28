// Keep every run and link each measurement to its source. The worst run determines the result.
import type { Who } from './processes.ts';
interface At { file: string; cpu: number; who: Who }
export interface Seen { id: string; median: number; worst5: number; min: number | undefined; pictures: number; torn: number; unread: number }
interface Input extends At { sent: number; seen: number; median: number; p95: number; max: number }
export interface Full {
  at: string; image: string;
  disk: string; component: string;
  short: boolean;
  cold: { file: string; ms: number[] }[];
  idle: At | null; big: (At & { seen: Seen[] })[]; wall: (At & { seen: Seen[] })[];
  key: Input | null; mouse: Input | null;
  still: (At & { rounds: { view: string; id: string; first: number; second1: number; second2: number }[]; error: number }) | null;
}
const LIMIT = { big: 50, worst5: 30, wall: 25, first: 200, second2: 25, share: .95, rounds: 20, median: 50, p95: 100, idle: 3, memory: 3 * 1024 + 400, cold: 40_000 };
const mid = (l: number[]) => { const s = [...l].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? NaN; };

export function table(f: Full): string {
  const out: string[] = [], files = (l: { file: string }[]) => l.map((x) => x.file).join(', ');
  const row = (name: string, need: string, got: string, ok: boolean | null, file: string) => { if (ok !== null || !f.short) out.push(`| ${name} | ${need} | ${got} | ${ok === null ? 'Missing' : ok ? 'PASS' : 'FAIL'} | ${file} |`); };
  const pcs = (x: At) => Object.entries(x.who.parts).filter(([k]) => /^pc-/.test(k)).map(([, u]) => u);
  row('Full view, distinct frames per second', 'Median ≥50, bottom 5% ≥30', f.big.map((b) => b.seen.map((s) => `${s.median}/${s.worst5}`).join()).join(', '), f.big.length ? f.big.every((b) => b.seen.every((s) => s.median >= LIMIT.big && s.worst5 >= LIMIT.worst5)) : null, files(f.big));
  row('Tiles, per computer', 'Median ≥25', f.wall.map((b) => b.seen.map((s) => s.median).join(' and ')).join(', '), f.wall.length ? f.wall.every((b) => b.seen.every((s) => s.median >= LIMIT.wall)) : null, files(f.wall));
  const all = [...f.big, ...f.wall].flatMap((b) => b.seen), sum = (k: 'torn' | 'unread' | 'pictures') => all.reduce((n, s) => n + s[k], 0);
  row('Tearing, scrolling a page', 'none', `${sum('pictures')} frames with ${sum('torn')} torn, ${sum('unread')} unreadable`, all.length ? sum('torn') === 0 && sum('unread') === 0 && sum('pictures') > 0 : null, files([...f.big, ...f.wall]));
  if (f.still) {
    const r = f.still.rounds, good = r.filter((x) => x.first <= LIMIT.first && x.second2 >= LIMIT.second2).length, first = r.map((x) => x.first);
    row('Idle recovery', '200 ms to first change, 1 s to reach ≥25 fps, at least 20 trials, 95% success', `${good}/${r.length}, median first change ${mid(first).toFixed(0)}, max ${Math.max(...first).toFixed(0)} ms (clock error up to ${f.still.error.toFixed(0)}), minimum during seconds 1–2 ${Math.min(...r.map((x) => x.second2))} frames`,
      r.length >= LIMIT.rounds && good / r.length >= LIMIT.share, f.still.file);
  } else row('Idle recovery', '', '', null, '');
  for (const [name, x] of [['Keyboard', f.key], ['Mouse', f.mouse]] as const) {
    if (x) row(name, 'Median ≤50, 95% ≤100 ms', `${x.median} / ${x.p95}, max ${x.max}, ${x.sent} sent, observed ${x.seen} trials`, x.median <= LIMIT.median && x.p95 <= LIMIT.p95 && x.seen >= x.sent * .95, x.file); else row(name, '', '', null, '');
  }
  if (f.idle) { const u = pcs(f.idle); row('Idle load, per computer', '≤3% system CPU', `${u.map((x) => `${x.cpu}%`).join(', ')} (window adds ${f.idle.who.parts.window?.cpu ?? '?'}%)`, u.length > 0 && u.every((x) => x.cpu <= LIMIT.idle), f.idle.file); } else row('Idle load', '', '', null, '');
  const used = [f.idle, ...f.big, ...f.wall, f.key, f.mouse, f.still].filter((x) => x !== null), most = Math.max(...used.flatMap((x) => pcs(x).map((u) => u.ws)));
  row('Memory, working set per computer', '≤3 GB + 400 MB', `${f.idle ? `idle ${pcs(f.idle).map((u) => u.ws).join(', ')} MB, ` : ''} peak ${most} MB`, used.length ? most <= LIMIT.memory : null, files(used));
  const cold = f.cold.flatMap((c) => c.ms);
  row('Cold start, both computers', '≤40 s', cold.map((m) => (m / 1000).toFixed(1)).join(', ') + ' s', cold.length ? Math.max(...cold) <= LIMIT.cold : null, files(f.cold));
  const names: [string, At | null][] = [['idle', f.idle], ...f.big.map((b, k): [string, At] => [`Full view ${k + 1}`, b]), ...f.wall.map((b, k): [string, At] => [`Tiles ${k + 1}`, b]), ['Keyboard', f.key], ['Mouse', f.mouse], ['Idle recovery', f.still]];
  return `# ${f.short ? 'Frame rate and recovery' : 'Performance report'}\n\n${f.at}, image ${f.image || '?'} (${/-test$/.test(f.image) ? 'test build, includes SSH and test pages' : 'production build'}), using the application window, both computers. The lowest score across all runs determines the result. \n\n- System disk base.qcow2 SHA-256: ${f.disk || '?'}\n- Display component screen.node SHA-256: ${f.component || '?'}\n\n| Metric | Target | Result | Status | Source |\n| --- | --- | --- | --- | --- |\n${out.join('\n')}\n\n## System load\n\nEach row gives mean CPU usage for that run. The load field in the raw data holds one sample per second. \n\n| Run | system | Other processes | Busiest processes | Source |\n| --- | --- | --- | --- | --- |\n${
    names.flatMap(([n, x]) => x ? [`| ${n} | ${x.cpu} | ${x.who.others} | ${x.who.top.slice(0, 3).map((t) => `${t.name} ${t.cpu}`).join(', ')} | ${x.file} |`] : []).join('\n')}\n`;
}
