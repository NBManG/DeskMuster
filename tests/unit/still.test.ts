import { expect, test } from 'vitest';
import { clock, rounds, type Echo } from '../windows/live/still.ts';

const guest = (t: number, ahead: number) => Math.round(t + ahead + 65536 * 9) % 65536;
function machine(ahead: number, late: number, starts: number[]) {
  const rows: number[][] = [[0, 0, 0, 0, 0]]; let n = 0;
  for (const s of starts) for (let t = 0; t <= 2500; t += 20) { n++; rows.push([s + t + late, n, n, n, guest(s, ahead)]); }
  return rows;
}
const echo = (sent: number, there: number, back: number, ahead: number): Echo => [sent, sent + there + back, guest(sent + there, ahead)];

test('Use the fastest round trip and half its duration as clock uncertainty', () => {
  const c = clock([echo(100, 30, 30, 50_000), echo(400, 6, 8, 50_000), echo(700, 20, 9, 50_000)])!;
  expect(c.error).toBe(7); expect(Math.abs(c.ahead - (50_000 - 65_536))).toBeLessThanOrEqual(7);
  expect(clock([])).toBeNull();
});
test('Measure first changes across clock wrap and drift', () => {
  const starts = [30_000, 62_500, 95_000, 127_500], a = { at: 0, ahead: 40_000 - 65_536, error: 0 }, b = { at: 160_000, ahead: 40_000 - 65_536, error: 0 };
  expect(rounds(machine(40_000, 33, starts), a, b, 1000, 160_000).map((r) => Math.round(r.first))).toEqual([33, 33, 33, 33]);
  const slow = rounds(machine(40_000, 240, starts), a, b, 1000, 160_000);
  expect(slow.map((r) => Math.round(r.first))).toEqual([240, 240, 240, 240]); expect(slow[0]!.second2).toBe(50);
  expect(rounds(machine(40_000, 33, starts), a, { ...b, ahead: a.ahead + 16 }, 1000, 160_000).at(-1)!.first).toBeCloseTo(33 + 127_533 / 160_000 * 16, 0);
});
test('Count missing frames and exclude incomplete samples', () => {
  const a = { at: 0, ahead: 0, error: 0 };
  expect(rounds(machine(0, 30, [5000, 40_000]), a, a, 10_000, 41_000)).toHaveLength(0);
  const rows = machine(0, 30, [40_000]).filter((_, k) => k < 20 || k % 4 === 0);
  expect(rounds(rows, a, a, 10_000, 60_000)[0]!.second2).toBeLessThan(25);
});
