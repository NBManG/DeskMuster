// Build into release/, then write only the files meant for GitHub to a new directory.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { releases } from '../src/contract/release.ts';
import { check, configure, setup } from '../src/updates/manifest.ts';
import { checkEdition } from './notices.ts';
import { checksums, publish } from './release.ts';

const [image, out, archives, previous] = process.argv.slice(2);
if (!image || !out || !archives || existsSync(out)) throw new Error('npm run release:assets -- <image> <new-directory> <qemu-archives> [previous signed manifest]');
process.env.DESKMUSTER_PUBLIC = '1';
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const pin = JSON.parse(readFileSync('native/release-image.json', 'utf8'));
checkEdition(pin.version);
const feed = configure(releases, readFileSync('native/release-public.pem', 'utf8'), version);
const result = spawnSync(process.execPath, ['scripts/package.mjs', '--defer-isolation'], { stdio: 'inherit' });
if (result.status !== 0) throw new Error('Package build failed');
await publish(join(homedir(), '.config/deskmuster-release/private.pem'), version,
  join('release', setup(version)), image, out, 2 ** 30, previous);
const card = check(feed, readFileSync(join(out, 'latest.json'), 'utf8'));
if (card.image.version !== pin.version || card.image.files.find(f => f.name === 'image.json')?.sha256 !== pin.sha256) {
  throw new Error('Image does not match native/release-image.json');
}
const sources = spawnSync('python3', ['scripts/release-sources.py', archives, out], { stdio: 'inherit' });
if (sources.status !== 0) throw new Error('QEMU source archive failed');
await checksums(out);
console.log('Release files ready in', out);
