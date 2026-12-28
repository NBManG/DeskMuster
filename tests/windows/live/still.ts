// The guest clock wraps every 65536 ms. Use the shortest round trip to estimate the offset.

export type Echo = [sent: number, seen: number, guest: number];
export interface Clock { at: number; ahead: number; error: number }
export interface Round { first: number; second1: number; second2: number }
const WRAP = 65536, near = (x: number) => ((x % WRAP) + WRAP + WRAP / 2) % WRAP - WRAP / 2;

export function clock(echoes: Echo[]): Clock | null {
  const best = [...echoes].sort((x, y) => (x[1] - x[0]) - (y[1] - y[0]))[0];
  if (!best) return null;
  const at = (best[0] + best[1]) / 2;
  return { at, ahead: near(best[2] - at), error: (best[1] - best[0]) / 2 };
}
export function rounds(rows: number[][], a: Clock, b: Clock, from: number, to: number): Round[] {
  const found: Round[] = [], ahead = (t: number) => a.ahead + near(b.ahead - a.ahead) * (b.at === a.at ? 0 : (t - a.at) / (b.at - a.at));
  for (let k = 1; k < rows.length; k++) {
    const [t = 0, , , , began = -1] = rows[k]!, was = rows[k - 1]![4];
    if (began < 0 || began === was || t < from || t > to - 2500) continue;
    const start = t - near(t + ahead(t) - began), seen: number[] = [];
    let last = rows[k - 1]![1];
    for (const [at = 0, n = -1] of rows.slice(k)) { if (at > start + 2500) break; if (n >= 0 && n !== last) { seen.push(at - start); last = n; } }
    found.push({ first: +(t - start).toFixed(1), second1: seen.filter((x) => x < 1000).length, second2: seen.filter((x) => x >= 1000 && x < 2000).length });
  }
  return found;
}
