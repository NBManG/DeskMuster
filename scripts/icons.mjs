// Generate the application and tray icons with node scripts/icons.mjs.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const mark = (color) => `<g transform="translate(-9.5 -7.5)"><rect x=".8" y=".8" width="17.4" height="13.4" rx="2.6" fill="none" stroke="${color}" stroke-width="1.6"/><path d="M1.6 2.6V12a1.4 1.4 0 0 0 1.4 1.4h13z" fill="${color}"/></g>`;
const app = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="100%" height="100%"><rect x="1" y="1" width="30" height="30" rx="7" fill="#fff" stroke="#d9d9d9" stroke-width=".5"/><g transform="translate(16 16) scale(1.05)">${mark('#1a1a1a')}</g></svg>`;
const tray = (color) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" width="100%" height="100%"><g transform="translate(10 10)">${mark(color)}</g></svg>`;

const out = 'src/shell/icons';
mkdirSync(out, { recursive: true });
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page = await browser.newPage();
const draw = async (svg, size) => {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>*{margin:0}svg{display:block}</style>${svg}`);
  return page.screenshot({ omitBackground: true });
};
writeFileSync(`${out}/app.png`, await draw(app, 512));
for (const [name, color] of [['dark', '#1a1a1a'], ['light', '#ffffff']]) {
  writeFileSync(`${out}/tray-${name}.png`, await draw(tray(color), 16));
  for (const [suffix, size] of [['1.25x', 20], ['1.5x', 24], ['2x', 32], ['3x', 48]]) writeFileSync(`${out}/tray-${name}@${suffix}.png`, await draw(tray(color), size));
}
// Windows accepts PNG images inside ICO files.
const sizes = [16, 20, 24, 32, 40, 48, 64, 256];
const pngs = [];
for (const size of sizes) pngs.push(await draw(app, size));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4);
let at = head.length;
sizes.forEach((size, i) => {
  const e = 6 + i * 16;
  head.writeUInt8(size % 256, e); head.writeUInt8(size % 256, e + 1);
  head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
  head.writeUInt32LE(pngs[i].length, e + 8); head.writeUInt32LE(at, e + 12);
  at += pngs[i].length;
});
mkdirSync('build', { recursive: true });
writeFileSync('build/icon.ico', Buffer.concat([head, ...pngs]));
await browser.close();
