// Download and verify the Microsoft Quicksand helper with node scripts/net.mjs <directory>.
// The quicksand-net/v0.1.1 release on GitHub and the PyPI wheel have matching checksums.
// Include the MIT, Apache-2.0 and BSD-3-Clause license texts.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { inflateRawSync } from 'node:zlib';

const FROM = 'https://github.com/microsoft/quicksand/releases/download/quicksand-net/v0.1.1/quicksand_net-0.1.1-py3-none-win_amd64.whl';
const SHA256 = 'af82b4103b82d67678a5fc834333b28094c79547207d0cf97824fdd795d50f6a';
const to = process.argv[2];
if (!to) throw new Error('usage: node scripts/net.mjs <new folder>');
const file = Buffer.from(await (await fetch(FROM)).arrayBuffer());
if (createHash('sha256').update(file).digest('hex') !== SHA256) throw new Error('checksum differs');
mkdirSync(to);
// Wheels are ZIP archives. Start with the central directory at the end.
let at = file.readUInt32LE(file.lastIndexOf(Buffer.from('PK\x05\x06')) + 16);
while (file.readUInt32LE(at) === 0x02014b50) {
  const [method, packed, name, extra, note, head] = [file.readUInt16LE(at + 10), file.readUInt32LE(at + 20), file.readUInt16LE(at + 28), file.readUInt16LE(at + 30), file.readUInt16LE(at + 32), file.readUInt32LE(at + 42)];
  const path = file.toString('utf8', at + 46, at + 46 + name);
  const inside = /^quicksand_net\/(?:bin\/)?(quicksand-net\.exe|licenses\/[\w./-]+)$/.exec(path)?.[1] ?? (/dist-info\/licenses\/LICENSE$/.test(path) ? 'LICENSE' : null);
  if (inside && !inside.includes('..')) {
    const from = head + 30 + file.readUInt16LE(head + 26) + file.readUInt16LE(head + 28), raw = file.subarray(from, from + packed);
    mkdirSync(dirname(join(to, inside)), { recursive: true });
    writeFileSync(join(to, inside), method === 8 ? inflateRawSync(raw) : raw);
  }
  at += 46 + name + extra + note;
}
