// Sign one release. Only a matching signed manifest can supply existing image chunks.
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { createReadStream, readdirSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { checkEdition } from './notices.ts';
import { check, compare, files, piece, setup, type Asset, type Digest, type Release } from '../src/updates/manifest.ts';

async function split(file: string, out: ((index: number) => string) | null, block: number) {
  const whole = createHash('sha256'), parts: Digest[] = [];
  let total = 0, size = 0, hash = createHash('sha256'), handle: FileHandle | undefined;
  const finish = async () => {
    if (!size) return;
    await handle?.sync();
    await handle?.close();
    handle = undefined;
    parts.push({ size, sha256: hash.digest('hex') });
    size = 0;
    hash = createHash('sha256');
  };
  try {
    for await (const data of createReadStream(file)) {
      const buf = data as Buffer;
      whole.update(buf);
      total += buf.length;
      for (let at = 0; at < buf.length;) {
        if (out) handle ??= await open(out(parts.length), 'wx');
        const bytes = buf.subarray(at, at + block - size);
        await handle?.writeFile(bytes);
        hash.update(bytes);
        size += bytes.length;
        at += bytes.length;
        if (size === block) await finish();
      }
    }
    await finish();
  } finally { await handle?.close(); }
  return { size: total, sha256: whole.digest('hex'), parts };
}

export async function publish(path: string, version: string, installer: string, image: string, dir: string, block = 2 ** 30, reuse?: string) {
  compare(version, version);
  const privateKey = createPrivateKey(readFileSync(path));
  if (privateKey.asymmetricKeyType !== 'ed25519' || !Number.isSafeInteger(block) || block < 1 || block > 2_000_000_000) throw new Error('key or block size');
  const signer = { url: '', version, key: createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString() };
  const previous = reuse ? check(signer, readFileSync(reuse, 'utf8')) : undefined;
  if (previous && compare(previous.version, version) >= 0) throw new Error('previous release');
  mkdirSync(dir);
  const { size, sha256 } = await split(installer, () => join(dir, setup(version)), 2_000_000_000);
  const card = JSON.parse(readFileSync(join(image, 'image.json'), 'utf8'));
  const assets: Asset[] = [];
  for (const name of files) {
    const asset = await split(join(image, name), previous ? null : n => join(dir, piece(version, name, n)), block);
    if (name !== 'image.json' && asset.sha256 !== card.sha256[name]) throw new Error(name);
    const old = previous?.image.files.find(f => f.name === name);
    if (old && (old.sha256 !== asset.sha256 || old.size !== asset.size)) throw new Error('image changed: ' + name);
    assets.push(old ?? { name, ...asset });
  }
  if (card.v !== 1 || typeof card.append !== 'string' || Object.keys(card.sha256).length !== files.length - 1) throw new Error('image.json');
  if (previous && previous.image.version !== card.version) throw new Error('image version');
  const source = previous?.image.source ?? previous?.version;
  const record: Release = { v: 1, version, installer: { size, sha256 }, image: { version: card.version, files: assets, ...(source ? { source } : {}) } };
  const body = JSON.stringify(record);
  const raw = JSON.stringify({ body, signature: sign(null, Buffer.from(body), privateKey).toString('base64') });
  check(signer, raw);
  writeFileSync(join(dir, version + '.json'), raw, { flush: true });
  writeFileSync(join(dir, 'latest.json'), raw, { flush: true });
}

if (process.argv[1] === import.meta.filename) {
  const [key, version, installer, image, out] = process.argv.slice(2);
  if (!key || !version || !installer || !image || !out) throw new Error('node scripts/release.ts <private.pem> <version> <installer> <image> <new-folder>');
  checkEdition(JSON.parse(readFileSync(join(image, 'image.json'), 'utf8')).version);
  await publish(key, version, installer, image, out);
}

export async function checksums(dir: string) {
  const lines = [];
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name), stat = lstatSync(path);
    if (!stat.isFile() || stat.size >= 2 ** 31) throw new Error('Invalid release asset: ' + name);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    lines.push(hash.digest('hex') + '  ' + name);
  }
  writeFileSync(join(dir, 'SHA256SUMS'), lines.join('\n') + '\n', {flag:'wx', flush:true});
}
