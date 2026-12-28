import { contextBridge } from 'electron';
import { screens } from '../../../src/shell/preload.ts';

function mark(px: Uint8Array, stride: number, cell: number, row: number): number {
  const at = (i: number) => (px[row * stride + Math.floor((i + .5) * cell) * 4 + 1] as number) > 127 ? 1 : 0;
  if (at(0) !== 1 || at(1) !== 0) return -1;
  let v = 0;
  for (let i = 0; i < 16; i++) { const b = at(2 + i); if (at(18 + i) === b) return -1; v = v * 2 + b; }
  return v;
}
let rows: Record<string, number[][]> = {}, keys: Record<string, number[][]> = {};
const contexts: WebGL2RenderingContext[] = [], plain = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: Parameters<typeof plain>) { const g = plain.apply(this, args); if (args[0] === 'webgl2' && g) contexts.push(g as WebGL2RenderingContext); return g; } as typeof plain;
let cut: WEBGL_lose_context | null = null;
let sent = 0, was = -1, delays: number[] = [];
for (const kind of ['keydown', 'mousedown']) window.addEventListener(kind, () => { sent = performance.now(); }, true);

contextBridge.exposeInMainWorld('measure', {
  count(ids: string[], cell: number) {
    rows = Object.fromEntries(ids.map((id) => [id, []]));
    for (const id of ids) {
      const screen = screens?.get(id);
      if (screen) screen.watch = (px, w, h) => { rows[id]?.push([performance.now(), ...[Math.floor(cell), h >> 1, h - Math.floor(cell)].map((y) => mark(px, w * 4, cell, y))]); };
    }
  },
  counted: () => rows,
  echo(id: string) {
    delays = []; was = -1; sent = 0;
    const screen = screens?.get(id);
    if (screen) screen.watch = (px, w) => {
      const v = (px[(100 * w + 100) * 4 + 1] as number) > 127 ? 1 : 0;
      if (was >= 0 && v !== was && sent) { const t = sent; sent = 0; requestAnimationFrame(() => delays.push(performance.now() - t)); }
      was = v;
    };
  },
  echoed: () => delays,
  still(ids: string[], cell: number) {
    rows = Object.fromEntries(ids.map((id) => [id, []])); keys = Object.fromEntries(ids.map((id) => [id, []])); sent = 0;
    for (const id of ids) {
      const screen = screens?.get(id);
      let clock = -1;
      if (screen) screen.watch = (px, w, h) => {
        const t = performance.now(), then = mark(px, w * 4, cell, Math.floor(4 * cell));
        rows[id]?.push([t, ...[Math.floor(cell), h >> 1, h - Math.floor(cell)].map((y) => mark(px, w * 4, cell, y)), then]);
        if (then >= 0 && then !== clock) { if (clock >= 0 && sent) { keys[id]?.push([sent, t, then]); sent = 0; } clock = then; }
      };
    }
  },
  lose() { cut = contexts.at(-1)!.getExtension('WEBGL_lose_context'); cut?.loseContext(); },
  restore() { cut?.restoreContext(); },
  contexts: () => ({ made: contexts.length, lost: contexts.at(-1)?.isContextLost() }),
  stilled: () => ({ rows, keys }),
  off(id: string) { const screen = screens?.get(id); if (screen) screen.watch = null; },
});
