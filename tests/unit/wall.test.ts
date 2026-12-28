import { strict as assert } from 'node:assert';
import { test } from 'vitest';
import { CAP, aim, nearest, plan, zoom } from '../../src/ui/wall-layout.ts';

for (const [w, h] of [[1000, 680], [1000, 1080], [1280, 720], [1440, 900], [1536, 864], [1920, 680], [1920, 1080]] as const) {
  test(`Fit whole tiles at every zoom and position at ${w}×${h}`, () => {
    for (const side of [272, 56]) for (const foot of [114, 148, 386]) for (let n = 1; n <= 16; n++) {
      const width = w - side, height = h - foot - 44;
      const levels = plan(n, width, height);
      const first = levels[0]![0]!;
      assert.equal(first.visible.length, n);
      assert.equal(levels.at(-1)!.length, n);
      assert.equal(levels.at(-1)![0]!.visible.length, 1);
      const last = first.spots.at(-1)!, start = first.spots.find(s => s.y === last.y)!;
      assert(Math.abs(start.x + last.x + first.size - width) < .001);
      for (const stops of levels) for (const b of stops) {
        assert(b.visible.length > 0 && b.visible.length <= b.cols * b.rows && b.size > 0);
        assert.equal(nearest(stops, b, { x: 0, y: 0 }), b);
        if (b.level) assert(b.size + 1e-6 >= levels[b.level - 1]![0]!.size * 1.25);
        const heightOf = b.size * 9 / 16 + CAP;
        for (const i of b.visible) {
          const { x, y } = b.spots[i]!;
          assert(x >= 0 && y >= 0 && x + b.size <= width && y + heightOf <= height);
          for (const j of b.visible) if (j !== i) {
            const other = b.spots[j]!;
            assert(Math.abs(x - other.x) >= b.size || Math.abs(y - other.y) >= heightOf);
          }
          const mouse = { x: x + b.size - 1, y: y + 1 };
          assert.equal(aim(b, mouse), i);
          for (const dir of [-1, 1]) {
            const next = levels[b.level + dir];
            if (next) assert(zoom(next, i, mouse).visible.includes(i));
          }
        }
      }
    }
  });
}

test('Zoom through ten, six, four and one without empty targets', () => {
  const levels = plan(10, 1168, 708);
  assert.deepEqual(levels.map(stops => Math.max(...stops.map(s => s.visible.length))), [10, 6, 4, 1]);
  const single = levels.at(-1)!;
  assert.equal(nearest(single, single[0]!, { x: 0, y: -2000 }).visible[0], 8);
});

test('Cap tile size at native resolution on 4K at 150%', () => {
  const [width, height] = [2288, 1200], most = 2560 / 1.5;
  for (let n = 1; n <= 16; n++) {
    const levels = plan(n, width, height, most), free = plan(n, width, height);
    for (const b of levels.flat()) assert(b.size <= most);
    assert.deepEqual([levels[0]![0]!.cols, levels[0]![0]!.rows], [free[0]![0]!.cols, free[0]![0]!.rows]);
    assert.equal(levels.at(-1)![0]!.visible.length, 1);
    for (let k = 1; k < levels.length; k++) assert(levels[k]![0]!.size + 1e-6 >= levels[k - 1]![0]!.size * 1.25);
  }
  const [one] = plan(1, width, height, most)[0]!;
  assert.equal(one!.size, most);
  assert(Math.abs(one!.spots[0]!.x * 2 + one!.size - width) < .001);
  assert(Math.abs(one!.spots[0]!.y * 2 + one!.size * 9 / 16 + CAP - height) < .001);
  assert.deepEqual([2, 1], [plan(2, 4000, 2000, 900)[0]![0]!.cols, plan(2, 4000, 2000, 900)[0]![0]!.rows]);
});
