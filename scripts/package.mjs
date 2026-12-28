// Build the installer and unpacked app on Windows or WSL.
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';

import { apart } from './apart.mjs';
import { checkParts } from './vendor.mjs';

import { checkGaps } from './notices.ts';

checkGaps();
checkParts();
const made = spawnSync(process.execPath, ['scripts/guest-pack.mjs', 'vendor/guest-pack'], { stdio: 'inherit' });
if (made.status !== 0) process.exit(1);

const require = createRequire(import.meta.url);
if (process.platform === 'linux') {
  // Extract the uninstaller directly, as on macOS. This avoids running Windows binaries under Wine.
  const { createRequire: from } = require('node:module');
  const inside = from(require.resolve('app-builder-lib'));
  inside('./util/macosVersion').isMacOsCatalina = () => true;
}
await import('./build.mjs');
const { build, Platform, Arch } = require('electron-builder');
const local = !!process.env.DESKMUSTER_LOCAL_TEST_KEY;
const preview = process.env.DESKMUSTER_RELEASE_PREVIEW === '1';
const output = local ? 'out/local-test' : preview ? 'out/preview' : 'release';
rmSync(output, { recursive: true, force: true });
const config = { directories: { output } };
if (local || preview || process.env.DESKMUSTER_PUBLIC === '1') {
  config.beforePack = ({ packager }) => {
    packager.config.extraResources = packager.config.extraResources.filter(entry => entry.from !== 'media/demo');
  };
}
if (local || preview) config.nsis = { artifactName: 'DeskMuster-${version}-' + (local ? 'local-test' : 'preview') + '.${ext}' };
await build({ targets: Platform.WINDOWS.createTarget(['nsis', 'dir'], Arch.x64), config, publish: 'never' });
if (local || preview || process.argv.includes('--defer-isolation')) {
  console.log('Windows isolation check pending. Run node scripts/apart.mjs on the release build before distribution.');
} else if (!await apart()) {
  console.error('Windows isolation check incomplete. See release/isolation.txt');
  process.exitCode = 2;
}
