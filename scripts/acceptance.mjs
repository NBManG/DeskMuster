// Embed the current commit in a separate acceptance backend. Require a clean source tree.
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
if (git('status', '--porcelain', '--', 'src', 'tests/acceptance', 'native')) throw new Error('Commit changes in src, tests/acceptance and native before building');
const commit = git('rev-parse', '--short', 'HEAD');
await build({ entryPoints: ['tests/acceptance/main.ts'], outfile: 'out/acceptance.mjs', bundle: true, platform: 'node', format: 'esm', banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" }, target: 'node24', logLevel: 'warning', define: { COMMIT: JSON.stringify(commit) } });
console.log(`out/acceptance.mjs ${commit}`);
