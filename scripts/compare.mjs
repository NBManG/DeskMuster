// node scripts/compare.mjs <old.exe> <old-commit> <new.exe> [new-commit]
// Extract both installers and their app.asar archives with the copy of 7-Zip from electron-builder.
// Exit with status 1 if a difference cannot be traced to a source change.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { extractAll } from '@electron/asar';
import { build } from 'esbuild';

const [oldExe, oldCommit, newExe, newCommit = 'HEAD'] = process.argv.slice(2);
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const cache = join(homedir(), '.cache/electron-builder/7zip@1.0.0');
const zip = readdirSync(cache).map((d) => join(cache, d, 'bin/7zz')).find((p) => existsSync(p));
if (!zip) throw new Error('7-Zip is missing. Build the installer first.');

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
const sha = (path) => new Promise((ok, no) => { const h = createHash('sha256'); createReadStream(path).on('data', (d) => h.update(d)).on('end', () => ok(h.digest('hex'))).on('error', no); });
async function inside(exe) {
  const dir = mkdtempSync(join(tmpdir(), 'dm-compare-'));
  try {
    execFileSync(zip, ['x', '-y', `-o${dir}`, exe], { stdio: 'ignore' });
    for (const p of walk(dir).filter((x) => x.endsWith('.7z'))) { execFileSync(zip, ['x', '-y', `-o${join(dir, 'app')}`, p], { stdio: 'ignore' }); rmSync(p); }
    for (const p of walk(dir).filter((x) => x.endsWith('app.asar'))) { extractAll(p, `${p}.contents`); rmSync(p); }
    const found = new Map();
    for (const p of walk(dir)) found.set(relative(dir, p), `${await sha(p)} ${statSync(p).size}`);
    if (![...found.keys()].some((p) => p.endsWith('dist/backend/main.mjs'))) throw new Error(`Could not find the contents of app.asar in ${exe}`);
    return found;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
async function sources() {
  const of = async (entry) => ['scripts/build.mjs', ...Object.keys((await build({ entryPoints: [entry], bundle: true, write: false, metafile: true, platform: 'node', format: 'esm', external: ['electron', '*?raw', '*.woff2', '*.png', '*.webp'], outdir: 'x', logLevel: 'silent', jsx: 'automatic' })).metafile.inputs).filter((p) => !p.startsWith('node_modules') && !p.startsWith('../'))];
  const [shell, preload, backend, keeper, ui, install] = await Promise.all(['src/shell/main.ts', 'src/shell/preload.ts', 'src/backend/main.ts', 'src/keeper/main.ts', 'src/ui/main.tsx', 'src/updates/worker.ts'].map(of));
  return [[/dist\/shell\/install\.mjs$/, install], [/dist\/keeper\/own\//, ['guest/own/', 'scripts/build.mjs']],
    [/^app\/(LICENSE|NOTICE)$/, ['LICENSE', 'NOTICE', 'scripts/notices.ts']],
    [/\/THIRD-PARTY-NOTICES$/, ['native/licenses/', 'scripts/notices.ts', 'package-lock.json']],
    [/dist\/shell\/main/, shell], [/dist\/shell\/preload/, preload], [/dist\/backend\//, backend], [/dist\/keeper\//, keeper], [/dist\/ui\//, [...ui, 'src/ui/', 'vite.config.ts']], [/dist\/icons\//, ['src/shell/icons/']], [/dist\/native\/screen\.node$/, ['native/screen.node']], [/dist\/native\/load\.node$/, ['native/load.node']],
    [/asar\.contents\/package\.json/, ['package.json']], [/media\/demo/, ['media/demo/']], [/resources\/(qemu|net)\//, ['native/qemu.json', 'scripts/vendor.mjs', 'scripts/parts.mjs']],
    [/resources\/guest-pack\//, ['guest/', 'image/guest-pack/', 'scripts/guest-pack.mjs']]];
}

const [a, b] = [await inside(oldExe), await inside(newExe)], map = await sources();
const [from, to] = [git('rev-parse', '--short', oldCommit), git('rev-parse', '--short', newCommit)], changed = git('diff', '--name-only', from, to).split('\n');
console.log(`Old ${from} ${(await sha(oldExe)).slice(0, 16)}, new ${to} ${(await sha(newExe)).slice(0, 16)}`);
const names = [...new Set([...a.keys(), ...b.keys()])].sort(), differ = names.filter((n) => a.get(n) !== b.get(n));
console.log(`${names.length} files, ${differ.length} differences`);
let odd = 0;
for (const n of differ) {
  const [x, y] = [a, b].map((m) => m.get(n)?.split(' ')[1]);
  const why = map.find(([re]) => re.test(n))?.[1], by = why && changed.filter((c) => why.some((w) => w.endsWith('/') ? c.startsWith(w) : c === w));
  // Installers embed file sizes and the main executable embeds the app.asar digest.
  const follows = !why && differ.length > 1 && /DeskMuster\.exe$|Uninstall|\$PLUGINSDIR|\.nsi$/.test(n);
  if (!by?.length && !follows) odd += 1;
  console.log(`${x === undefined ? 'added' : y === undefined ? 'removed' : 'changed'}  ${n}  ${x ?? ''}${x && y ? ' → ' : ''}${y ?? ''} bytes  ${by?.length ? `sources: ${by.join(', ')}` : follows ? 'derived from other changes' : 'unexplained change'}`);
}
console.log(odd ? `${odd} unexplained differences` : 'All changes accounted for');
process.exit(odd ? 1 : 0);
