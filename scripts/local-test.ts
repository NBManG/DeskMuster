// Use a fresh signing key for this test build. It cannot sign public releases.
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkEdition } from './notices.ts';
import { checksums, publish } from './release.ts';

const [image, out] = process.argv.slice(2);
if (!image || !out || existsSync(out)) throw new Error('node scripts/local-test.ts <image> <new-directory>');
if (process.env.DESKMUSTER_PUBLIC === '1') throw new Error('Use a separate build for local tests');
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
checkEdition(JSON.parse(readFileSync(join(image, 'image.json'), 'utf8')).version);
const dir = mkdtempSync(join(tmpdir(), 'dm-local-'));
try {
  const pair = generateKeyPairSync('ed25519');
  const pub = join(dir, 'public.pem'), key = join(dir, 'test.pem');
  writeFileSync(pub, pair.publicKey.export({format:'pem',type:'spki'}));
  const result = spawnSync(process.execPath, ['scripts/package.mjs'], {
    stdio: 'inherit', env: { ...process.env, DESKMUSTER_LOCAL_TEST_KEY: pub },
  });
  if (result.status !== 0) throw new Error('Test build failed');
  writeFileSync(key, pair.privateKey.export({format:'pem',type:'pkcs8'}), {mode:0o600});
  await publish(key, version, join('out/local-test', 'DeskMuster-' + version + '-local-test.exe'), image, out);
  // The installer is already in out/local-test. Only serve the signed metadata and image chunks.
  rmSync(join(out, 'DeskMuster-' + version + '-setup.exe'));
  await checksums(out);
} finally { rmSync(dir, {recursive:true, force:true}); }
