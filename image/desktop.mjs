// Linux expects each uncompressed archive in the initramfs to start on a four-byte boundary.
import { appendFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { makePack } from '../scripts/guest-pack.mjs';

const image = process.argv[2];
const { body } = makePack(join(import.meta.dirname, '../guest'), true);
const padding = Buffer.alloc((4 - statSync(image).size % 4) % 4);
appendFileSync(image, Buffer.concat([padding, body]));
