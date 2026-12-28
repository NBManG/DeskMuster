// Use the real display code with a fixed frame when the Windows display component is unavailable.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { build } from 'esbuild';

const ART = join(import.meta.dirname, '../../src/ui/art/desk-teal.webp');
let code: Promise<string> | undefined;
const bundle = () => code ??= build({
  stdin: {
    resolveDir: join(import.meta.dirname, '../../src/shell'), loader: 'ts',
    contents: `import { LiveScreens } from './live.ts';
      // Expose the canvas only for layout measurements.
      const { attachShadow } = Element.prototype;
      Element.prototype.attachShadow = function () { return attachShadow.call(this, { mode: 'open' }); };
      globalThis.guests = async (width, height, art, mark) => {
        const pen = new OffscreenCanvas(width, height).getContext('2d'), img = await createImageBitmap(new Blob([Uint8Array.from(atob(art), (c) => c.charCodeAt(0))]));
        pen.drawImage(img, 0, 0, width, height);
        // A one-pixel border reveals cropping and scaling.
        if (mark) pen.strokeStyle = '#ff00ff', pen.strokeRect(.5, .5, width - 1, height - 1);
        const { data } = pen.getImageData(0, 0, width, height);
        for (let i = 0; i < data.length; i += 4) { const r = data[i]; data[i] = data[i + 2]; data[i + 2] = r; }
        const fresh = new Set(); let id = 0;
        const screens = new LiveScreens({ join: async () => true, type: async () => true, copied() {}, paste: async () => false, native: {
          open: () => ({ id: ++id, main: new Uint8Array(), listen: new Uint8Array() }), attach: (n, wake) => { fresh.add(n); wake(); },
          take: (n, into) => { if (!fresh.has(n)) return null; if (into.byteLength < data.length) return [0, 0, -1, 0, 0, width, height, 1]; fresh.delete(n); new Uint8Array(into).set(data); return [0, 0, width, height, 1, width, height, 1]; },
          cursor: () => null, key() {}, pointer() {}, button() {}, pace() {}, close() {},
        } });
        globalThis.Buffer ??= { from: () => ({ toString: () => '' }) };
        for (const scr of document.querySelectorAll('.scr[data-pc]')) screens.attach(scr.querySelector('.pix'), scr.dataset.pc, 1, () => {});
      };`,
  },
  bundle: true, write: false, format: 'iife', target: 'chrome140',
}).then((r) => r.outputFiles[0]!.text);

export async function plug(page: Page, width: number, height: number): Promise<void> {
  await page.evaluate(await bundle());
  const art = readFileSync(ART, 'base64');
  await page.evaluate(([w, h, a, m]) => (globalThis as unknown as { guests(w: number, h: number, art: string, mark: boolean): Promise<void> }).guests(w, h, a, m), [width, height, art, !process.env.DM_PICS] as const);
}
export const edges = (page: Page) => page.evaluate(() => [...document.querySelectorAll('.pc:not([inert]) .scr, .solo .scr')].map((scr) => {
  const d = devicePixelRatio, f = scr.getBoundingClientRect(), canvas = scr.querySelector('.pix .pix')!.shadowRoot!.querySelector('canvas')!, c = canvas.getBoundingClientRect();
  return { off: Math.max(...[c.left - f.left, c.top - f.top, f.right - c.right, f.bottom - c.bottom].map((x) => Math.abs(x) * d)), width: canvas.width, wide: f.width * d, kept: Math.abs(canvas.width - c.width * d) < .01 };
}));
