/** Zoom levels share a grid above the composer. Only the overview fills the last half row. */
const EDGE = 22, GAP = 20, ROW = 8;
export const CAP = 36;
export interface Point { x: number; y: number }
interface Grid { cols: number; rows: number; size: number }
interface Seat { col: number; row: number }
export interface Stop extends Grid, Seat {
  level: number;
  spots: (Point & { on: boolean })[];
  visible: number[];
}

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
export const pitch = (b: Grid) => ({ x: b.size + GAP, y: b.size * 9 / 16 + CAP + ROW });

/** Cap each cell at the native screen width to avoid black margins. */
export function plan(n: number, width: number, height: number, most = Infinity) {
  const fit = (cols: number, rows: number): Grid => ({
    cols, rows, size: Math.min((width - 2 * EDGE - (cols - 1) * GAP) / cols,
      ((height - EDGE - rows * ROW) / rows - CAP) * 16 / 9),
  });
  let all = fit(1, n);
  for (let c = 2; c <= n; c++) {
    const grid = fit(c, Math.ceil(n / c));
    if (grid.size > all.size) all = grid;
  }
  // Choose the grid before capping cell size. Otherwise ties on large windows favor a vertical layout.
  const held = (grid: Grid): Grid => ({ ...grid, size: Math.min(grid.size, most) });
  all = held(all);
  // Reserve a 1.25x step even when two screens fit at full size.
  const single = held(fit(1, 1));
  if (n > 1) all.size = Math.min(all.size, single.size / 1.25);
  const area = (s: Grid) => s.cols * s.rows;
  const grids = [all], rest: Grid[] = [];
  for (let c = 1; c <= all.cols; c++) for (let r = 1; r <= all.rows; r++) {
    const grid = held(fit(c, r));
    if (area(grid) < n && (area(grid) === 1 || grid.size * 1.25 <= single.size)) rest.push(grid);
  }
  rest.sort((a, b) => area(b) - area(a) || b.size - a.size);
  for (;;) {
    const now = grids.at(-1)!;
    const next = rest.find(s => s.size + 1e-6 >= now.size * 1.25 && area(s) < area(now));
    if (!next) break;
    grids.push(next);
  }

  const seats = Array.from({ length: n }, (_, i) => {
    const row = Math.floor(i / all.cols), shift = row === all.rows - 1 ? (area(all) - n) / 2 : 0;
    return { row, col: i % all.cols + Math.floor(shift), half: shift % 1 };
  });
  const steps = grids.map((grid, level) => {
    const { cols, rows } = grid, gap = pitch(grid), stops: Stop[] = [];
    const left = (width - cols * gap.x + GAP) / 2, top = (height - rows * gap.y + ROW) / 2;
    for (let row = 0; row <= all.rows - rows; row++) for (let col = 0; col <= all.cols - cols; col++) {
      const visible: number[] = [];
      const spots = seats.map((at, i) => {
        const x = at.col - col, y = at.row - row, on = x >= 0 && x < cols && y >= 0 && y < rows;
        if (on) visible.push(i);
        return { on, x: left + (x + (level ? 0 : at.half)) * gap.x, y: top + y * gap.y };
      });
      if (visible.length) stops.push({ ...grid, col, row, level, spots, visible });
    }
    return stops;
  });
  return steps;
}

export function aim(b: Stop, p: Point) {
  const distance = (i: number) => {
    const { x, y } = b.spots[i]!;
    return Math.hypot(p.x - clamp(p.x, x, x + b.size), p.y - clamp(p.y, y, y + b.size * 9 / 16 + CAP));
  };
  return b.visible.reduce((a, i) => distance(i) < distance(a) ? i : a);
}

/** Keep the pointed computer visible, then maximize the count and minimize the distance to the pointer. */
export function zoom(stops: Stop[], i: number, p: Point): Stop {
  const distance = (b: Stop) => {
    const { x, y } = b.spots[i]!;
    return Math.hypot(x + b.size / 2 - p.x, y + b.size * 9 / 32 - p.y);
  };
  return stops.filter(b => b.spots[i]?.on).sort((a, b) => b.visible.length - a.visible.length || distance(a) - distance(b))[0]!;
}

export function shift(stops: Stop[], b: Stop, dx: number, dy: number) {
  const cost = (s: Stop) => Math.abs(s.col - b.col) * (dx ? 1 : 3) + Math.abs(s.row - b.row) * (dy ? 1 : 3);
  return stops.filter(s => (s.col - b.col) * dx + (s.row - b.row) * dy > 0).sort((a, b) => cost(a) - cost(b))[0];
}

/** Allow some overscroll and snap to the nearest occupied position, favoring fuller views on ties. */
export function pull(all: Stop, b: Stop, dx: number, dy: number): Point {
  const gap = pitch(b);
  const soft = (v: number, min: number, max: number) => v * .25 + clamp(v, min, max) * .75;
  return {
    x: soft(dx, (b.col + b.cols - all.cols) * gap.x, b.col * gap.x),
    y: soft(dy, (b.row + b.rows - all.rows) * gap.y, b.row * gap.y),
  };
}

export function nearest(stops: Stop[], b: Stop, delta: Point) {
  const gap = pitch(b);
  const cost = (s: Stop) => Math.hypot((s.col - b.col) * gap.x + delta.x, (s.row - b.row) * gap.y + delta.y)
    + (s.cols * s.rows - s.visible.length) * .12 * gap.x;
  return stops.reduce((a, s) => cost(s) < cost(a) ? s : a);
}
