// Vite builds the UI. Each process gets a separate Node bundle.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { build as bundle } from 'esbuild';
import { build as buildUi } from 'vite';
import { releases } from '../src/contract/release.ts';
import { configure } from '../src/updates/manifest.ts';
import { bundled } from './notices.ts';

const { DESKMUSTER_RELEASE_URL: url, DESKMUSTER_RELEASE_PUBLIC_KEY: key } = process.env;
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const publicBuild = process.env.DESKMUSTER_PUBLIC === '1';
const local = process.env.DESKMUSTER_LOCAL_TEST_KEY;
if (publicBuild && (local || process.env.DESKMUSTER_RELEASE_PREVIEW === '1')) throw new Error('A public build cannot use a local feed');
const preview = process.env.DESKMUSTER_RELEASE_PREVIEW === '1';
// Never inherit a development URL or signing key in a public build.
const feed = publicBuild || preview || local ? {
  ...configure(local ? 'http://127.0.0.1:18200/releases/' : releases,
    readFileSync(local || 'native/release-public.pem', 'utf8'), version),
  github: true, ...(local ? { localTest: true } : {}), localImage: JSON.parse(readFileSync('native/release-image.json', 'utf8')),
} : url && key ? configure(url, readFileSync(key, 'utf8'), version) : null;

rmSync('dist', { recursive: true, force: true });
// pngjs still needs require in an ESM bundle.
const REQUIRE = { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" };
const production = publicBuild || (preview && !local);
// The shell passes its own paths to the backend and keeper. Never take these overrides from the caller.
const development = [
  'BACKEND', 'MEDIA', 'FAKE', 'SCENE', 'SPEED', 'PACE', 'CLIPBOARD', 'CLIPBOARD_TEXT',
  'KEY_FROM', 'TESTING', 'SUPERVISE', 'QEMU', 'NET', 'PACK', 'IMAGES', 'PLACES', 'MEASURING', 'IMPORT_TEST',
];
const define = {
  __DM_LIVE__: JSON.stringify(!!feed?.github), __DM_PUBLIC__: JSON.stringify(production), __DM_RELEASE__: JSON.stringify(feed),
  ...(production && Object.fromEntries(development.map(name => ['process.env.DESKMUSTER_' + name, 'undefined']))),
};
const node = { bundle: true, metafile: true, platform: 'node', target: 'node24', external: ['electron'], logLevel: 'warning', legalComments: 'none', define };
const [ui, ...services] = await Promise.all([
  buildUi({ logLevel: 'warn' }),
  bundle({ ...node, entryPoints: ['src/shell/main.ts'], outfile: 'dist/shell/main.mjs', format: 'esm' }),
  bundle({ ...node, entryPoints: ['src/updates/worker.ts'], outfile: 'dist/shell/install.mjs', format: 'esm' }),
  bundle({ ...node, entryPoints: ['src/shell/preload.ts'], outfile: 'dist/shell/preload.cjs', format: 'cjs' }),
  bundle({ ...node, entryPoints: ['src/backend/main.ts'], outfile: 'dist/backend/main.mjs', format: 'esm', banner: REQUIRE }),
  bundle({ ...node, entryPoints: ['src/keeper/main.ts'], outfile: 'dist/keeper/main.mjs', format: 'esm' }),
]);
for (const name of ['screen.node', 'load.node']) cpSync(`native/${name}`, `dist/native/${name}`);
cpSync('guest/own', 'dist/keeper/own', { recursive: true });
cpSync('src/shell/icons', 'dist/icons', { recursive: true });
mkdirSync('out', { recursive: true });
writeFileSync('out/bundled.json', JSON.stringify(bundled([ui].flat(), services.map(b => b.metafile.outputs))));
cpSync('native/licenses/pi.txt', 'dist/backend/pi-LICENSE.txt');
for (const name of ['marked', '@tanstack/react-virtual', '@tanstack/virtual-core']) {
  cpSync(`node_modules/${name}/LICENSE`, `dist/ui/${name.split('/').at(-1)}-LICENSE.txt`);
}
