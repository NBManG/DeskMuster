// After npm run build, run node tests/windows/live/build.ts <empty output directory>.
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { build, type BuildOptions } from 'esbuild';

const to = process.argv[2];
if (!to) throw new Error('usage: node build.ts <folder>');
cpSync('dist', join(to, 'dist'), { recursive: true });
cpSync('media', join(to, 'media'), { recursive: true });
writeFileSync(join(to, 'package.json'), JSON.stringify({ name: 'deskmuster-measure', version: '0.0.0', type: 'module', main: 'dist/shell/main.mjs' }));
const node: BuildOptions = { bundle: true, platform: 'node', target: 'node24', external: ['electron'], logLevel: 'warning' };
await Promise.all([
  build({ ...node, entryPoints: ['tests/windows/live/backend.ts'], outfile: join(to, 'dist/backend/main.mjs'), format: 'esm', banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" } }),
  build({ ...node, entryPoints: ['tests/windows/live/preload.ts'], outfile: join(to, 'dist/shell/preload.cjs'), format: 'cjs' }),
  build({ ...node, entryPoints: ['tests/windows/live/run.ts'], outfile: join(to, 'run.mjs'), format: 'esm' }),
  build({ ...node, entryPoints: ['tests/windows/live/soak.ts'], outfile: join(to, 'soak.mjs'), format: 'esm' }),
]);
cpSync('scripts/idle.ps1', join(to, 'idle.ps1'));
cpSync('tests/windows/live/processes.ps1', join(to, 'processes.ps1'));
const shell = join(to, 'dist/shell/main.mjs');
let code = readFileSync(shell, 'utf8');
const swap = (from: RegExp, by: string) => { if (!from.test(code)) throw new Error(`not found: ${from}`); code = code.replaceAll(new RegExp(from, 'g'), by); };
swap(/win\?\.isFocused\(\) === true/, 'true');
swap(/clipboard\.readText\(\)/, '"\\u7F16\\u9020\\u7684\\u7C98\\u8D34\\u5185\\u5BB9 abc"');
swap(/clipboard\.writeText\(words\)/, 'void words');
swap(/win\.show\(\)/, 'win.showInactive()');
swap(/win\.focus\(\)/, 'void 0');
swap(/openWindow\(\);\n/, 'openWindow();\n  (await import("electron")).powerSaveBlocker.start("prevent-display-sleep");\n');
code = code.replace(/void app(\d*)\.whenReady\(\)\.then\(\(\) => \{/, 'void app$1.whenReady().then(async () => {');
writeFileSync(shell, code);
