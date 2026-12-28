// node scripts/parts.mjs <qemu-build-directory>
// Use the output of scripts/qemu/build.sh. Copy only the files listed in native/qemu.json.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { checkParts, list } from './vendor.mjs';

const from = process.argv[2];
if (!from) throw new Error('usage: node scripts/parts.mjs <qemu-build-directory>');
rmSync('vendor/qemu', { recursive: true, force: true });
for (const name of Object.keys(list.files)) {
  mkdirSync(dirname(join('vendor/qemu', name)), { recursive: true });
  copyFileSync(join(from, name), join('vendor/qemu', name));
}
cpSync('native/licenses/qemu-libraries.txt', 'vendor/qemu/LICENSES-libraries.txt');
if (!existsSync('vendor/net')) execFileSync(process.execPath, ['scripts/net.mjs', 'vendor/net'], { stdio: 'inherit' });
checkParts();
