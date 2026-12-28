import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const list = JSON.parse(readFileSync('native/qemu.json', 'utf8'));
const NET = 'f9d530211116dc5ab72491689636dff9d0021e3723b886af725daf29fb723b79';
const sum = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

/** Require an exact match with the list of bundled files. */
export function checkParts() {
  if (!existsSync('vendor/qemu') || !existsSync('vendor/net')) throw new Error('Run node scripts/parts.mjs first. See the README.');
  for (const [name, want] of Object.entries(list.files)) if (sum(join('vendor/qemu', name)) !== want) throw new Error(`Checksum mismatch: ${name}`);
  const extra = readdirSync('vendor/qemu', { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name).slice('vendor/qemu/'.length).replaceAll('\\', '/')).filter((n) => !(n in list.files) && n !== 'LICENSES-libraries.txt');
  if (extra.length) throw new Error(`Unexpected files: ${extra.join(', ')}`);
  if (sum('vendor/net/quicksand-net.exe') !== NET || !existsSync('vendor/net/LICENSE')) throw new Error('Network helper checksum mismatch or missing license');
}
